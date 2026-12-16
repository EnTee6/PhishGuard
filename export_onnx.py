# -*- coding: utf-8 -*-
"""
export_onnx.py
Huấn luyện bản triển khai của stacking (XGBoost + RandomForest + SVM -> Logistic Regression)
trên bộ đặc trưng B_own và xuất sang ONNX cho extension Chrome/Edge.

Đầu ra (thư mục --out, mặc định outputs_export/):
  xgb.onnx, rf.onnx                đầu vào float32[None,33], đầu ra "probabilities" [None,2]
  ngram_w.bin                      trọng số float32 của SVM n-gram
  meta.json                        hệ số meta learner, ngưỡng, thứ tự mô hình
  feature_spec.json                thứ tự 33 đặc trưng
  feature_parity_cases.json        URL + vector đặc trưng + xác suất kỳ vọng (cho test JS)
  export_report.json               kích thước, sai lệch ONNX so với Python, chỉ số trên test

Ví dụ:
  python export_onnx.py --seed 42 --rf-trees 100 --rf-depth 14 --rf-leaf 10
"""
import argparse
import hashlib
from pathlib import Path
import json
import os
import re
import time
import warnings

import numpy as np
import pandas as pd

warnings.filterwarnings("ignore")

from sklearn.ensemble import RandomForestClassifier
from sklearn.linear_model import LogisticRegression
from sklearn.model_selection import GroupKFold, GroupShuffleSplit

import phishing_stacking as ps


SCHEME_RE = re.compile(r"^[a-z][a-z0-9+.\-]*://", re.I)
HOST_RE = re.compile(r"^(?:[a-z][a-z0-9+.\-]*://)?(?:[^/@?#]*@)?([^/:?#]*)", re.I)
VAL_START = "2025-07-01"   # train < VAL_START <= val; test = tập test chính thức của PhreshPhish (từ 2025-09-08)
DEFAULT_DATA = "phreshphish_urls.parquet"
DEFAULT_CACHE = "cache_phresh_v2.npz"
DEFAULT_NGRAM_CACHE = "cache_phresh_ngram_v2.npz"


def canonical_url(u):
    """Dạng URL mà trình duyệt đưa cho extension: luôn có scheme và có '/' gốc.
    (PhreshPhish có URL không scheme và URL không '/' gốc; không chuẩn hóa thì sẽ có rò rỉ định dạng.)
    Phải khớp canonicalUrl() trong url_features.js."""
    s = str(u).strip()
    if not SCHEME_RE.match(s):
        s = "https://" + s
    m = re.match(r"^[a-z][a-z0-9+.\-]*://[^/?#]*", s, re.I)
    if m and m.end() == len(s) or (m and s[m.end()] in "?#"):
        s = s[:m.end()] + "/" + s[m.end():]
    return s


PREPROCESS_VERSION = 2


def file_hash(path):
    with open(path, "rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def urls_hash(urls):
    digest = hashlib.sha256()
    for url in urls:
        data = str(url).encode("utf-8")
        digest.update(len(data).to_bytes(8, "little"))
        digest.update(data)
    return digest.hexdigest()


def cache_config():
    return {"version": PREPROCESS_VERSION, "features": list(ps.FEATURE_NAMES),
            "code": [file_hash(__file__), file_hash(ps.__file__)]}


def cache_error(cache):
    return ValueError(f"Cache không khớp hoặc thiếu metadata: {cache}. "
                      "Chọn đường dẫn cache mới để tạo lại; cache cũ được giữ nguyên.")


def read_cache_meta(cache, expected):
    try:
        meta = json.loads(Path(str(cache) + ".json").read_text(encoding="utf-8"))
        if any(meta.get(k) != v for k, v in expected.items()) or meta.get("artifact") != file_hash(cache):
            raise cache_error(cache)
        return meta
    except (OSError, ValueError, AttributeError) as exc:
        raise cache_error(cache) from exc


def write_cache_meta(cache, meta):
    Path(str(cache) + ".json").write_text(
        json.dumps({**meta, "artifact": file_hash(cache)}, ensure_ascii=False), encoding="utf-8")


def load_data(parquet, cache):
    """Trả về X, y, groups (host), urls (gốc), dates, split ('train'|'test')."""
    expected = {"config": cache_config(), "source": file_hash(parquet)}
    if os.path.exists(cache):
        meta = read_cache_meta(cache, expected)
        with np.load(cache, allow_pickle=False) as z:
            urls = np.array(json.loads(z["urls_utf8"].tobytes()), dtype=object)
            arrays = z["X"], z["y"], z["groups"], urls, z["dates"], z["split"]
        X, y, groups, urls, dates, split = arrays
        if (X.shape != (len(urls), len(ps.FEATURE_NAMES))
                or any(len(a) != len(urls) for a in arrays)
                or meta.get("urls") != urls_hash(urls)):
            raise cache_error(cache)
        return arrays
    df = pd.read_parquet(parquet)
    df = df.drop_duplicates(subset="url").reset_index(drop=True)
    y = (df["label"] == "phish").values.astype(int)
    # URL có độ dài biến đổi. Unicode cố định dùng độ dài URL dài nhất cho mọi hàng.
    urls_list = df["url"].astype(str).tolist()
    urls = np.array(urls_list, dtype=object)
    groups = np.array([(HOST_RE.match(u).group(1) or u).lower() for u in urls])
    row_type = np.dtype((np.float32, (len(ps.FEATURE_NAMES),)))
    X = np.fromiter((ps.url_features(canonical_url(u)) for u in urls), row_type, count=len(urls))
    dates, split = np.array(df["date"].astype(str).tolist()), np.array(df["split"].tolist())
    encoded_urls = json.dumps(urls_list, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    # Giữ đúng đường dẫn kể cả khi người gọi không đặt đuôi .npz.
    with open(cache, "wb") as f:
        np.savez_compressed(f, X=X, y=y, groups=groups, dates=dates, split=split,
                            urls_utf8=np.frombuffer(encoded_urls, dtype=np.uint8))
    write_cache_meta(cache, {**expected, "urls": urls_hash(urls)})
    return X, y, groups, urls, dates, split


def make_split(dates, split):
    """Chia theo thời gian: train < 2025-07-01 <= val (cùng split train), test = split test."""
    tr = np.where((split == "train") & (dates < VAL_START))[0]
    va = np.where((split == "train") & (dates >= VAL_START))[0]
    te = np.where(split == "test")[0]
    return tr, va, te


NGRAM_FEATURES, NGRAM_RANGE = 2 ** 16, (3, 5)


def ngram_text(u):
    """Chuỗi đưa vào bộ bam char n-gram. Phải khớp ngramText() trong ngram.js."""
    return canonical_url(u).lower()


def make_hasher():
    from sklearn.feature_extraction.text import HashingVectorizer
    return HashingVectorizer(analyzer="char", ngram_range=NGRAM_RANGE, n_features=NGRAM_FEATURES,
                             alternate_sign=False, norm="l2", lowercase=False)


def load_ngrams(urls, cache):
    import scipy.sparse as sp
    expected = {"config": cache_config(), "urls": urls_hash(urls), "rows": len(urls),
                "hasher": {"analyzer": "char", "range": list(NGRAM_RANGE), "features": NGRAM_FEATURES,
                           "alternate_sign": False, "norm": "l2", "lowercase": False}}
    if os.path.exists(cache):
        read_cache_meta(cache, expected)
        H = sp.load_npz(cache).tocsr()
        if H.shape != (len(urls), NGRAM_FEATURES):
            raise cache_error(cache)
        return H
    H = make_hasher().transform([ngram_text(u) for u in urls]).tocsr()
    with open(cache, "wb") as f:
        sp.save_npz(f, H)
    write_cache_meta(cache, expected)
    return H


def fit_svm(Htr, ytr, groups_tr, folds, seed, C):
    """LinearSVC trên n-gram + Platt scaling từ quyết định out-of-fold. Trả về (w, b, oof_prob):
    p = sigmoid(w.x + b) đã gộp hệ số Platt vào w, b."""
    from sklearn.svm import LinearSVC
    mk = lambda: LinearSVC(C=C, dual="auto", max_iter=3000, random_state=seed)
    d_oof = np.zeros(len(ytr))
    for a, b in GroupKFold(n_splits=folds).split(Htr, ytr, groups_tr):
        d_oof[b] = mk().fit(Htr[a], ytr[a]).decision_function(Htr[b])
    platt = LogisticRegression(C=1e6, max_iter=1000).fit(d_oof.reshape(-1, 1), ytr)
    A, B = float(platt.coef_[0, 0]), float(platt.intercept_[0])
    full = mk().fit(Htr, ytr)
    w = A * full.coef_[0]
    bias = A * float(full.intercept_[0]) + B
    sig = lambda z: 1 / (1 + np.exp(-z))
    return w, bias, sig(A * d_oof + B)


def make_rf(seed, trees, depth, leaf):
    return RandomForestClassifier(n_estimators=trees, max_depth=depth, min_samples_leaf=leaf,
                                  max_features="sqrt", class_weight="balanced_subsample",
                                  random_state=seed, n_jobs=-1)


def to_onnx(model, kind, n_feat, path):
    from skl2onnx import convert_sklearn, update_registered_converter
    from skl2onnx.common.data_types import FloatTensorType
    from skl2onnx.common.shape_calculator import calculate_linear_classifier_output_shapes
    initial = [("input", FloatTensorType([None, n_feat]))]
    if kind == "xgb":
        from onnxmltools.convert import convert_xgboost
        from onnxmltools.convert.common.data_types import FloatTensorType as MLFloat
        onx = convert_xgboost(model, initial_types=[("input", MLFloat([None, n_feat]))], target_opset=15)
    else:
        onx = convert_sklearn(model, initial_types=initial, target_opset={"": 15, "ai.onnx.ml": 3},
                              options={id(model): {"zipmap": False}})
    with open(path, "wb") as f:
        f.write(onx.SerializeToString())
    return os.path.getsize(path)


def onnx_proba(path, X):
    import onnxruntime as ort
    sess = ort.InferenceSession(path, providers=["CPUExecutionProvider"])
    out = sess.run(None, {"input": X.astype(np.float32)})
    for o in out:  # lấy tensor xác suất [N,2]
        if isinstance(o, np.ndarray) and o.ndim == 2 and o.shape[1] == 2:
            return o[:, 1].astype(np.float64)
    raise RuntimeError("Không tìm thấy đầu ra xác suất")


PARITY_EDGE_URLS = [
    "http://192.168.1.1/login", "https://example.com", "example.com/path?a=1&b=2",
    "http://[2001:db8::1]:8080/x", "https://user:pw@evil.com@bank.com/verify",
    "http://xn--80ak6aa92e.com/", "https://a.b.c.d.e.example.co.uk/a//b?x=%20y",
    "http://paypal.com.secure-login.example.ru/webscr?cmd=_login", "ftp://files.example.org:21/a;b=c",
    "https://example.com:99999/", "http://", "https://", "abc", "http://exa mple.com/",
    "https://www.google.com/search?q=hello+world&hl=en", "http://0x7f.0.0.1/", "HTTPS://EXAMPLE.COM/PATH",
]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--data", default=DEFAULT_DATA)
    ap.add_argument("--cache", default=DEFAULT_CACHE)
    ap.add_argument("--out", default="outputs_export")
    ap.add_argument("--seed", type=int, default=42)
    ap.add_argument("--folds", type=int, default=3)
    ap.add_argument("--cache-ngram", default=DEFAULT_NGRAM_CACHE)
    ap.add_argument("--svm-c", type=float, default=1.0)
    ap.add_argument("--rf-trees", type=int, default=80)
    ap.add_argument("--rf-depth", type=int, default=12)
    ap.add_argument("--rf-leaf", type=int, default=20)
    ap.add_argument("--n-parity", type=int, default=300)
    args = ap.parse_args()
    os.makedirs(args.out, exist_ok=True)
    seed = args.seed

    t0 = time.time()
    X, y, groups, urls, dates, split = load_data(args.data, args.cache)
    print(f"Dữ liệu: {X.shape}, phishing {y.mean()*100:.2f}% ({time.time()-t0:.0f}s)", flush=True)
    tr, va, te = make_split(dates, split)
    for n, i in [("train", tr), ("val", va), ("test", te)]:
        print(f"  {n}: {len(i)} URL, phishing {y[i].mean()*100:.1f}%, {min(dates[i])} -> {max(dates[i])}", flush=True)
    Xtr, ytr, Xva, yva, Xte, yte = X[tr], y[tr], X[va], y[va], X[te], y[te]
    H = load_ngrams(urls, args.cache_ngram)  # Kiểm tra cache trước mọi bước huấn luyện.

    def base(name):
        return make_rf(seed, args.rf_trees, args.rf_depth, args.rf_leaf) if name == "rf" else ps.make_base(name, seed)

    names = ["xgb", "rf", "svm"]
    cv = list(GroupKFold(n_splits=args.folds).split(Xtr, ytr, groups[tr]))
    oof = {k: np.zeros(len(ytr)) for k in names}
    models, p_va, p_te = {}, {}, {}
    for k in ["xgb", "rf"]:
        t1 = time.time()
        for a, b in cv:
            oof[k][b] = ps.proba(base(k).fit(Xtr[a], ytr[a]), Xtr[b])
        models[k] = base(k).fit(Xtr, ytr)
        p_va[k], p_te[k] = ps.proba(models[k], Xva), ps.proba(models[k], Xte)
        print(f"  base {k}: {time.time()-t1:.0f}s", flush=True)

    # SVM tuyến tính trên char n-gram bam (không dùng ONNX: JS tự tính tích vô hướng thưa)
    t1 = time.time()
    sig = lambda z: 1 / (1 + np.exp(-z))
    w_svm, b_svm, oof["svm"] = fit_svm(H[tr], ytr, groups[tr], args.folds, seed, args.svm_c)
    w32 = w_svm.astype(np.float32)
    p_va["svm"] = sig(H[va] @ w32.astype(np.float64) + b_svm)
    p_te["svm"] = sig(H[te] @ w32.astype(np.float64) + b_svm)
    print(f"  base svm (n-gram): {time.time()-t1:.0f}s", flush=True)

    meta = LogisticRegression(C=1.0, max_iter=1000).fit(np.column_stack([oof[k] for k in names]), ytr)
    stack = lambda P: meta.predict_proba(np.column_stack([P[k] for k in names]))[:, 1]
    v_stack, t_stack = stack(p_va), stack(p_te)
    thr = float(np.nextafter(np.quantile(v_stack[yva == 0], 0.999, method="higher"), 1.0))
    pred = t_stack >= thr
    py_metrics = ps.metrics(yte, t_stack)
    print("Test (stack):", {k: round(v, 5) for k, v in py_metrics.items()},
          f"| thr={thr:.4f} TPR={pred[yte==1].mean():.4f} FPR={pred[yte==0].mean():.5f}", flush=True)
    base_metrics = {k: ps.metrics(yte, p_te[k]) for k in names}
    np.savez(os.path.join(args.out, "scores.npz"), te=te, t_stack=t_stack, va=va, v_stack=v_stack)

    # --- xuất ONNX ---
    onnx_names = ["xgb", "rf"]
    sizes = {}
    for k in onnx_names:
        sizes[k] = to_onnx(models[k], k, X.shape[1], os.path.join(args.out, f"{k}.onnx"))
        print(f"  {k}.onnx: {sizes[k]/1e6:.2f} MB", flush=True)
    w32.tofile(os.path.join(args.out, "ngram_w.bin"))
    sizes["ngram_w.bin"] = os.path.getsize(os.path.join(args.out, "ngram_w.bin"))

    # --- kiểm tra ONNX so với Python trên 2000 mẫu test ---
    rng = np.random.RandomState(0)
    sel = rng.choice(len(yte), size=min(2000, len(yte)), replace=False)
    Xs = Xte[sel]
    p_onnx = {k: onnx_proba(os.path.join(args.out, f"{k}.onnx"), Xs) for k in onnx_names}
    p_onnx["svm"] = p_te["svm"][sel]   # SVM không qua ONNX; đã dùng trọng số float32 đã xuất
    p_py = {k: p_te[k][sel] for k in names}
    diff = {k: float(np.abs(p_onnx[k] - p_py[k]).max()) for k in names}
    s_onnx, s_py = stack(p_onnx), t_stack[sel]
    diff["stack"] = float(np.abs(s_onnx - s_py).max())
    n_flip = int(((s_onnx >= thr) != (s_py >= thr)).sum())
    print("Sai lệch lớn nhất ONNX vs Python:", {k: f"{v:.2e}" for k, v in diff.items()},
          f"| số mẫu đổi quyết định: {n_flip}/{len(sel)}", flush=True)

    # --- meta + spec ---
    json.dump({
        "models": names, "coef": meta.coef_[0].tolist(), "intercept": float(meta.intercept_[0]),
        "threshold_fpr_0.1pct": thr, "seed": seed,
        "rf_params": {"trees": args.rf_trees, "depth": args.rf_depth, "leaf": args.rf_leaf},
        "onnx_models": onnx_names,
        "ngram": {"model": "svm", "n_features": NGRAM_FEATURES, "ngram_range": list(NGRAM_RANGE),
                  "bias": b_svm, "weights_file": "ngram_w.bin"},
        "note": "p = sigmoid(intercept + sum(coef_i * p_i)); phishing nếu p >= threshold",
    }, open(os.path.join(args.out, "meta.json"), "w"), indent=1)
    json.dump({"features": ps.FEATURE_NAMES}, open(os.path.join(args.out, "feature_spec.json"), "w"), indent=1)

    # --- ca kiểm tra parity cho JS: ca biên + URL thật từ test + chuỗi ngẫu nhiên ---
    import random
    random.seed(0)
    real = list(urls[te][rng.choice(len(te), size=min(args.n_parity, len(te)), replace=False)])
    alpha = "abcdefghijklmnopqrstuvwxyz0123456789-._~:/?#[]@!$&'()*+,;=%"
    rand = ["".join(random.choice(alpha) for _ in range(random.randint(1, 80))) for _ in range(100)]
    cases = PARITY_EDGE_URLS + real + rand
    origins = [canonical_url(u) for u in cases]
    F = np.array([ps.url_features(o) for o in origins], dtype=np.float32)
    pp = {k: onnx_proba(os.path.join(args.out, f"{k}.onnx"), F) for k in onnx_names}
    Hc = make_hasher().transform([ngram_text(u) for u in cases])
    pp["svm"] = sig(Hc @ w32.astype(np.float64) + b_svm)
    ps_stack = stack(pp)
    json.dump([{"url": u, "origin": o, "features": [float(v) for v in f], "p": {k: float(pp[k][i]) for k in names},
                "p_stack": float(ps_stack[i])} for i, (u, o, f) in enumerate(zip(cases, origins, F))],
              open(os.path.join(args.out, "feature_parity_cases.json"), "w"), ensure_ascii=False)

    json.dump({"onnx_bytes": sizes, "total_onnx_bytes": int(sum(sizes.values())),
               "max_abs_diff": diff, "n_decision_flips": n_flip, "n_checked": int(len(sel)),
               "test_stack_metrics": py_metrics, "test_base_metrics": base_metrics,
               "test_TPR_at_threshold": float(pred[yte == 1].mean()),
               "test_FPR_at_threshold": float(pred[yte == 0].mean()),
               "args": vars(args)},
              open(os.path.join(args.out, "export_report.json"), "w"), indent=1)
    print(f"XONG trong {time.time()-t0:.0f}s", flush=True)


if __name__ == "__main__":
    main()
