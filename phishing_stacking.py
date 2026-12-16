# -*- coding: utf-8 -*-
"""
phishing_stacking.py
Stacking XGBoost + Random Forest + SVM tuyến tính (meta learner = Logistic Regression)
trên PhiUSIIL Phishing URL. Chạy được trên Google Colab hoặc máy cá nhân.

Quy trình (khớp báo cáo/kế hoạch):
  - Bỏ URL trùng, đảo nhãn để phishing = 1, nhóm theo Domain.
  - Hai bộ đặc trưng: A_all (cột số có sẵn) và B_own (33 đặc trưng tự tính từ chuỗi URL).
  - GroupShuffleSplit theo domain: train ~68% / validation ~12% / test ~20%.
  - Dự đoán out-of-fold (GroupKFold theo domain) -> huấn luyện Logistic Regression (meta learner).
    Các mô hình nền sau đó được huấn luyện lại trên toàn bộ train.
  - Ngưỡng: nhỏ nhất sao cho FPR trên validation <= 0.1%.
  - Sáu cấu hình: XGBoost, RandomForest, SVM(linear), Voting, Stack XGB+RF, Stack XGB+RF+SVM.
  - Thước đo: ROC-AUC, PR-AUC, F1, MCC (ngưỡng 0.5), TPR@FPR 1% và 0.1%,
    PR-AUC khi lấy mẫu lại test theo base rate 5% / 1% / 0.1% (lặp 20 lần).

Ví dụ:
  python phishing_stacking.py --sample-frac 0.3 --out outputs_trial          # chạy thử
  python phishing_stacking.py --out outputs --seeds 42 7 123 --a-seeds 42    # bản đầy đủ
Lưu ý: phần xuất ONNX chưa nằm trong script này.
"""
import argparse
import json
import math
import os
import re
import time
import warnings
from collections import Counter
from urllib.parse import urlparse

import numpy as np
import pandas as pd

warnings.filterwarnings("ignore")

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from sklearn.calibration import CalibratedClassifierCV
from sklearn.ensemble import RandomForestClassifier
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import (average_precision_score, f1_score, matthews_corrcoef,
                             roc_auc_score, roc_curve)
from sklearn.model_selection import GroupKFold, GroupShuffleSplit
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler
from sklearn.svm import LinearSVC
from xgboost import XGBClassifier

# --------------------------------------------------------------------------- #
# 1. Đặc trưng B_own: 33 đặc trưng tính từ chuỗi URL
# --------------------------------------------------------------------------- #
KEYWORDS = ["login", "signin", "verify", "secure", "account", "update", "bank", "confirm",
            "password", "paypal", "webscr", "ebay", "apple", "microsoft", "amazon"]
COMMON_TLD = {"com", "org", "net", "edu", "gov", "co", "io", "uk", "de", "jp", "cn", "in",
              "ru", "br", "fr", "au", "ca", "info"}
IPV4 = re.compile(r"^\d{1,3}(\.\d{1,3}){3}$")

FEATURE_NAMES = [
    "url_len", "host_len", "path_len", "query_len",
    "n_dots", "n_hyphen_host", "n_hyphen_url", "n_underscore", "n_slash", "n_at",
    "n_qmark", "n_amp", "n_eq", "n_percent",
    "n_digits", "digit_ratio", "letter_ratio", "special_ratio",
    "n_subdomains", "has_ip_host", "is_https", "has_punycode", "has_port",
    "tld_len", "tld_common",
    "entropy_url", "entropy_host", "longest_host_label",
    "kw_count", "kw_in_host",
    "path_depth", "n_params", "double_slash_in_path",
]
assert len(FEATURE_NAMES) == 33


def entropy(s):
    if not s:
        return 0.0
    n = len(s)
    return -sum(c / n * math.log2(c / n) for c in Counter(s).values())


def url_features(url):
    u = str(url).strip()
    full = u if "://" in u else "http://" + u
    try:
        p = urlparse(full)
        host = (p.hostname or "").lower()
        path, query, scheme = p.path or "", p.query or "", (p.scheme or "").lower()
        try:
            has_port = int(p.port is not None)
        except ValueError:
            has_port = 0
    except ValueError:
        host, path, query, scheme, has_port = "", "", "", "http", 0
    low = u.lower()
    n = max(len(u), 1)
    labels = [l for l in host.split(".") if l]
    is_ip = int(bool(IPV4.match(host)) or ":" in host)
    tld = labels[-1] if (labels and not is_ip) else ""
    n_digits = sum(ch.isdigit() for ch in u)
    n_letters = sum(ch.isalpha() for ch in u)
    n_special = n - n_digits - n_letters
    segs = [s for s in path.split("/") if s]
    return [
        len(u), len(host), len(path), len(query),
        host.count("."), host.count("-"), u.count("-"), u.count("_"), u.count("/"), u.count("@"),
        u.count("?"), u.count("&"), u.count("="), u.count("%"),
        n_digits, n_digits / n, n_letters / n, n_special / n,
        0 if is_ip else max(len(labels) - 2, 0), is_ip, int(scheme == "https"),
        int("xn--" in host), has_port,
        len(tld), int(tld in COMMON_TLD),
        entropy(u), entropy(host), max((len(l) for l in labels), default=0),
        sum(low.count(k) for k in KEYWORDS), int(any(k in host for k in KEYWORDS)),
        len(segs), len(query.split("&")) if query else 0, int("//" in path),
    ]


# --------------------------------------------------------------------------- #
# 2. Mô hình nền, stacking, thước đo
# --------------------------------------------------------------------------- #
def make_base(name, seed):
    if name == "xgb":
        return XGBClassifier(n_estimators=400, max_depth=7, learning_rate=0.08, subsample=0.8,
                             colsample_bytree=0.8, tree_method="hist", eval_metric="logloss",
                             random_state=seed, n_jobs=-1)
    if name == "rf":
        return RandomForestClassifier(n_estimators=200, min_samples_leaf=2, max_features="sqrt",
                                      class_weight="balanced_subsample", random_state=seed, n_jobs=-1)
    if name == "svm":
        return make_pipeline(StandardScaler(),
                             CalibratedClassifierCV(LinearSVC(C=0.5, dual=False, max_iter=2000),
                                                    method="sigmoid", cv=3))
    raise ValueError(name)


def proba(m, X):
    return m.predict_proba(X)[:, 1]


def tpr_at_fpr(y, p, target):
    fpr, tpr, _ = roc_curve(y, p)
    return float(tpr[fpr <= target].max())


def metrics(y, p):
    pred = (p >= 0.5).astype(int)
    return {"ROC-AUC": roc_auc_score(y, p), "PR-AUC": average_precision_score(y, p),
            "F1": f1_score(y, pred), "MCC": matthews_corrcoef(y, pred),
            "TPR@FPR1%": tpr_at_fpr(y, p, 0.01), "TPR@FPR0.1%": tpr_at_fpr(y, p, 0.001)}


def base_rate_ap(y, p, rate, rng, reps=20):
    """PR-AUC khi lấy mẫu lại test để phishing chiếm `rate` (giữ toàn bộ mẫu hợp lệ)."""
    neg, pos = np.where(y == 0)[0], np.where(y == 1)[0]
    n_pos = max(int(round(rate / (1 - rate) * len(neg))), 1)
    vals = []
    for _ in range(reps):
        idx = np.concatenate([neg, rng.choice(pos, size=min(n_pos, len(pos)), replace=False)])
        vals.append(average_precision_score(y[idx], p[idx]))
    return float(np.mean(vals))


def run_one(X, y, groups, urls, feature_set, seed, folds, out_dir, log):
    t_all = time.time()
    idx = np.arange(len(y))
    tr_val, te = next(GroupShuffleSplit(1, test_size=0.20, random_state=seed).split(idx, y, groups))
    tr, va = next(GroupShuffleSplit(1, test_size=0.12 / 0.80, random_state=seed)
                  .split(tr_val, y[tr_val], groups[tr_val]))
    tr, va = tr_val[tr], tr_val[va]
    split_info = {n: {"n_url": int(len(i)), "n_domain": int(len(set(groups[i]))),
                      "phish_rate": float(y[i].mean())} for n, i in [("train", tr), ("val", va), ("test", te)]}
    split_info["total"] = {"n_url": int(len(y)), "n_domain": int(len(set(groups))), "phish_rate": float(y.mean())}
    log(f"[{feature_set} seed={seed}] split: " + json.dumps(split_info))
    Xtr, ytr, Xva, yva, Xte, yte = X[tr], y[tr], X[va], y[va], X[te], y[te]

    # --- out-of-fold cho từng mô hình nền (GroupKFold theo domain) ---
    cv = list(GroupKFold(n_splits=folds).split(Xtr, ytr, groups[tr]))
    names = ["xgb", "rf", "svm"]
    oof = {k: np.zeros(len(ytr)) for k in names}
    full, p_va, p_te, fit_time = {}, {}, {}, {}
    for k in names:
        t0 = time.time()
        for a, b in cv:
            oof[k][b] = proba(make_base(k, seed).fit(Xtr[a], ytr[a]), Xtr[b])
        m = make_base(k, seed).fit(Xtr, ytr)
        full[k], p_va[k], p_te[k] = m, proba(m, Xva), proba(m, Xte)
        fit_time[k] = time.time() - t0
        log(f"  base {k}: {fit_time[k]:.0f}s")

    def stack(members):
        meta = LogisticRegression(C=1.0, max_iter=1000).fit(np.column_stack([oof[k] for k in members]), ytr)
        f = lambda P: meta.predict_proba(np.column_stack([P[k] for k in members]))[:, 1]
        return meta, f(p_va), f(p_te)

    meta2, v2, t2 = stack(["xgb", "rf"])
    meta3, v3, t3 = stack(names)
    configs = {
        "XGBoost": p_te["xgb"], "RandomForest": p_te["rf"], "SVM (linear)": p_te["svm"],
        "Voting XGB+RF+SVM": np.mean([p_te[k] for k in names], axis=0),
        "Stack XGB+RF": t2, "Stack XGB+RF+SVM": t3,
    }
    times = {"XGBoost": fit_time["xgb"], "RandomForest": fit_time["rf"], "SVM (linear)": fit_time["svm"],
             "Voting XGB+RF+SVM": sum(fit_time.values()), "Stack XGB+RF": fit_time["xgb"] + fit_time["rf"],
             "Stack XGB+RF+SVM": sum(fit_time.values())}

    rng = np.random.RandomState(seed)
    rows, br_rows = [], []
    for name, p in configs.items():
        rows.append({"Config": name, **metrics(yte, p), "Time(s)": times[name], "seed": seed})
        br_rows.append({"Config": name, "seed": seed,
                        **{f"PR-AUC@{r*100:g}%": base_rate_ap(yte, p, r, rng) for r in (0.05, 0.01, 0.001)}})

    # --- ngưỡng: nhỏ nhất sao cho FPR <= 0.1% trên validation (mô hình stack đầy đủ) ---
    neg_va = v3[yva == 0]
    thr = float(np.nextafter(np.quantile(neg_va, 0.999, method="higher"), 1.0))
    pred = t3 >= thr
    tpr = float(pred[yte == 1].mean())
    fpr = float(pred[yte == 0].mean())
    prec = {f"{r*100:g}%": (tpr * r / (tpr * r + fpr * (1 - r)) if tpr * r + fpr * (1 - r) > 0 else float("nan"))
            for r in (0.05, 0.01, 0.001)}
    thr_info = {"feature_set": feature_set, "seed": seed, "threshold": thr, "test_TPR": tpr,
                "test_FPR": fpr, "expected_precision": prec,
                "meta_coef_xgb_rf_svm": meta3.coef_[0].tolist(), "meta_intercept": float(meta3.intercept_[0]),
                "meta2_coef_xgb_rf": meta2.coef_[0].tolist()}
    log(f"  threshold={thr:.4f} test TPR={tpr:.4f} FPR={fpr:.5f} precision@base={prec}")

    # --- lỗi (bộ B_own, seed đầu tiên) ---
    if urls is not None:
        te_urls = urls[te]
        fp = np.where((yte == 0) & pred)[0]
        fn = np.where((yte == 1) & ~pred)[0]
        pd.DataFrame({"URL": te_urls[fp], "p_phishing": t3[fp]}).sort_values("p_phishing", ascending=False) \
            .to_csv(os.path.join(out_dir, f"errors_false_positive_{feature_set}_seed{seed}.csv"), index=False)
        pd.DataFrame({"URL": te_urls[fn], "p_phishing": t3[fn]}).sort_values("p_phishing") \
            .to_csv(os.path.join(out_dir, f"errors_false_negative_{feature_set}_seed{seed}.csv"), index=False)
        log(f"  lỗi: {len(fp)} false positive, {len(fn)} false negative")

    imp = pd.Series(full["xgb"].feature_importances_, index=feature_set_cols[feature_set]).sort_values(ascending=False)
    log(f"  xong trong {time.time()-t_all:.0f}s")
    return rows, br_rows, thr_info, split_info, imp


# --------------------------------------------------------------------------- #
# 3. Main
# --------------------------------------------------------------------------- #
if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--csv", default="PhiUSIIL_Phishing_URL_Dataset.csv")
    ap.add_argument("--out", default="outputs")
    ap.add_argument("--sample-frac", type=float, default=1.0)
    ap.add_argument("--folds", type=int, default=3)
    ap.add_argument("--seeds", type=int, nargs="+", default=[42], help="seed cho B_own")
    ap.add_argument("--a-seeds", type=int, nargs="+", default=[42], help="seed cho A_all")
    ap.add_argument("--feature-sets", nargs="+", default=["B_own", "A_all"])
    args = ap.parse_args()
    os.makedirs(args.out, exist_ok=True)
    logf = open(os.path.join(args.out, "run_log.txt"), "a", encoding="utf-8")

    def log(msg):
        print(msg, flush=True)
        logf.write(msg + "\n"); logf.flush()

    log("=" * 70 + f"\nArgs: {vars(args)}")
    df = pd.read_csv(args.csv)
    log(f"Đọc {args.csv}: {df.shape}")
    df = df.drop(columns=["FILENAME"], errors="ignore")
    df["label"] = df["label"].map({1: 0, 0: 1})                    # phishing = 1
    df = df.drop_duplicates(subset="URL").reset_index(drop=True)    # bỏ URL trùng
    if args.sample_frac < 1.0:
        df = df.sample(frac=args.sample_frac, random_state=0).reset_index(drop=True)
    y = df["label"].values.astype(int)
    groups = df["Domain"].astype(str).str.lower().values
    urls = df["URL"].astype(str).values
    log(f"Sau khi bỏ trùng/lấy mẫu: {len(df)} URL, {len(set(groups))} domain, phishing {y.mean()*100:.2f}%")

    feature_set_cols = {}
    mats = {}
    if "A_all" in args.feature_sets:
        num = df.drop(columns=["label"]).select_dtypes(include=[np.number])
        feature_set_cols["A_all"], mats["A_all"] = num.columns.tolist(), num.values.astype(np.float32)
        log(f"A_all: {num.shape[1]} cột số")
    if "B_own" in args.feature_sets:
        t0 = time.time()
        B = np.array([url_features(u) for u in urls], dtype=np.float32)
        feature_set_cols["B_own"], mats["B_own"] = FEATURE_NAMES, B
        log(f"B_own: {B.shape[1]} đặc trưng tự tính ({time.time()-t0:.0f}s)")
        json.dump({"features": FEATURE_NAMES}, open(os.path.join(args.out, "feature_spec.json"), "w"), indent=1)

    importances = {}
    for fs in args.feature_sets:
        seeds = args.seeds if fs == "B_own" else args.a_seeds
        all_rows, all_br, all_thr, all_split = [], [], [], {}
        for s in seeds:
            rows, br, thr, split, imp = run_one(mats[fs], y, groups, urls if fs == "B_own" else None,
                                                fs, s, args.folds, args.out, log)
            all_rows += rows; all_br += br; all_thr.append(thr); all_split[s] = split
            importances.setdefault(fs, imp)
        res = pd.DataFrame(all_rows)
        res.to_csv(os.path.join(args.out, f"results_{fs}_per_seed.csv"), index=False)
        order = list(dict.fromkeys(res["Config"]))
        agg = res.drop(columns="seed").groupby("Config").agg(["mean", "std"]).reindex(order)
        agg.columns = [f"{a} {b}" for a, b in agg.columns]
        agg.to_csv(os.path.join(args.out, f"results_{fs}.csv"))
        br = pd.DataFrame(all_br)
        br.to_csv(os.path.join(args.out, f"base_rate_{fs}_per_seed.csv"), index=False)
        bragg = br.drop(columns="seed").groupby("Config").agg(["mean", "std"]).reindex(order)
        bragg.columns = [f"{a} {b}" for a, b in bragg.columns]
        bragg.to_csv(os.path.join(args.out, f"base_rate_{fs}.csv"))
        json.dump({"splits": all_split, "thresholds": all_thr},
                  open(os.path.join(args.out, f"meta_{fs}.json"), "w"), indent=1)
        log(f"\n===== KẾT QUẢ {fs} (mean ± std qua {len(seeds)} seed) =====")
        log(agg.round(4).to_string())
        log("\nBase rate:\n" + bragg.round(4).to_string())

    fig, axes = plt.subplots(1, len(importances), figsize=(7 * len(importances), 5.5))
    axes = np.atleast_1d(axes)
    for ax, (fs, imp) in zip(axes, importances.items()):
        top = imp.head(10)[::-1]
        ax.barh(top.index, top.values, color="#1f77b4", edgecolor="black")
        ax.set_title(f"XGBoost feature importance ({fs})", fontweight="bold")
        ax.set_xlabel("Importance (gain-based, normalized)")
    plt.tight_layout()
    plt.savefig(os.path.join(args.out, "feature_importance.png"), dpi=300, bbox_inches="tight")
    plt.close()
    for fs, imp in importances.items():
        imp.to_csv(os.path.join(args.out, f"feature_importance_{fs}.csv"), header=["importance"])
    log("HOÀN TẤT.")

