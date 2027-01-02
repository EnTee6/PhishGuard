"""Offline WHATWG and ONNX Web evaluation of frozen PhishGuard packages."""
import argparse
from concurrent.futures import ThreadPoolExecutor
from datetime import date
import hashlib
import json
from pathlib import Path
import subprocess

import numpy as np
import pandas as pd

from benchmark_temporal import MODEL, MODEL_FINGERPRINT, load_pinned_test, summarize
from export_onnx import canonical_url, make_hasher, ngram_text, ps, urls_hash
from model_artifacts import model_fingerprint, require_frozen_components
from train_v2_model import CALIBRATION_END, CALIBRATION_FPR, FUSION_END, component_scores, stack_scores


EXTERNAL_SHA256 = "478934ab073f16d66f0e3dbea221e4cf551ee6eaf1122c9a7c28d529d5ce3d64"
BRIDGE = Path(__file__).parent / "tests/runtime_scores.mjs"


def runtime(mode, urls):
    output = subprocess.check_output(
        ["node", str(BRIDGE), mode], input=json.dumps(list(urls)).encode("utf-8"),
    )
    result = json.loads(output)
    if len(result) != len(urls) or any(item is None for item in result):
        raise ValueError("Invalid URL or missing runtime result.")
    return result


def normalize(frame):
    frame = frame.copy()
    values = runtime("normalize", frame["url"])
    frame["url"] = [item[0] for item in values]
    frame["host"] = [item[1] for item in values]
    return frame


def disjoint(frame, excluded):
    # Keep the first observation per address. Drop conflicting labels entirely.
    counts = frame.groupby("url")["label"].transform("nunique")
    conflicts = counts > 1
    clean = frame.loc[~conflicts].sort_values("date", kind="stable")
    unique = clean.drop_duplicates("url")
    overlap = unique["url"].isin(excluded)
    kept = unique.loc[~overlap].reset_index(drop=True)
    if set(kept["label"]) != {"benign", "phish"}:
        raise ValueError("Expected both classes after normalization.")
    return kept, {
        "input_rows": len(frame), "conflicting_rows": int(conflicts.sum()),
        "duplicates": len(clean) - len(unique), "overlap": int(overlap.sum()),
        "retained": len(kept), "normalized_urls_sha256": urls_hash(kept["url"]),
    }


def evaluate(frame, training_hosts, models):
    dates = pd.to_datetime(frame["date"], format="%Y-%m-%d")
    windows = (dates - dates.min()).dt.days // 14
    seen = frame["host"].isin(training_hosts).to_numpy()
    labels = frame["label"].to_numpy()
    result = {"first_date": frame["date"].min(), "last_date": frame["date"].max()}
    with ThreadPoolExecutor(max_workers=2) as pool:
        jobs = {key: pool.submit(runtime, key, frame["url"]) for key in models}
        for key, job in jobs.items():
            scores = np.array(job.result())
            threshold = models[key]["threshold_fpr_0.1pct"]
            result[key] = {
                "overall": summarize(labels, scores, threshold),
                "by_14_days": {
                    (dates.min() + pd.Timedelta(days=14 * int(index))).date().isoformat():
                        summarize(labels[rows], scores[rows], threshold)
                    for index, rows in frame.groupby(windows).indices.items()
                },
                "by_hostname_overlap": {
                    "seen": summarize(labels[seen], scores[seen], threshold),
                    "unseen": summarize(labels[~seen], scores[~seen], threshold),
                },
            }
    return result


def python_predictions(urls, candidate):
    features = np.array([ps.url_features(canonical_url(url)) for url in urls], dtype=np.float32)
    ngrams = make_hasher().transform([ngram_text(url) for url in urls])
    return stack_scores(component_scores(MODEL, candidate, features, ngrams), candidate)


def verify_calibration(frame, candidate, raw_urls):
    urls = frame["url"]
    python_scores = python_predictions(urls, candidate)
    raw_scores = python_scores.copy()
    changed = (raw_urls != urls).to_numpy()
    if changed.any():
        raw_scores[changed] = python_predictions(raw_urls[changed], candidate)
    web_scores = np.array(runtime("candidate", urls))
    threshold = candidate["threshold_fpr_0.1pct"]
    flips = int(np.count_nonzero((python_scores >= threshold) != (web_scores >= threshold)))
    stats = summarize(frame["label"].to_numpy(), web_scores, threshold)
    if flips or stats["false_positive_rate"] > CALIBRATION_FPR:
        raise ValueError(f"Calibration failed: {flips} decision changes, {stats['fp']} false positives.")
    return {**stats, "decision_changes": flips,
            "raw_python": summarize(frame["label"].to_numpy(), raw_scores, threshold),
            "normalized_python": summarize(frame["label"].to_numpy(), python_scores, threshold),
            "normalization_decision_changes": int(np.count_nonzero(
                (raw_scores >= threshold) != (python_scores >= threshold))),
            "max_score_delta": float(np.abs(python_scores - web_scores).max()),
            "minimum_web_margin": float(np.abs(web_scores - threshold).min())}


def benchmark(parquet, external):
    if hashlib.sha256(external.read_bytes()).hexdigest() != EXTERNAL_SHA256:
        raise ValueError("Expected the pinned PhishTrap test parquet.")
    test, _, _ = load_pinned_test(parquet)
    candidate_bytes = (MODEL / "v2_meta.json").read_bytes()
    models = {"default": json.loads((MODEL / "meta.json").read_bytes()),
              "candidate": json.loads(candidate_bytes)}
    require_frozen_components(models["default"], models["candidate"])
    if models["candidate"]["base_model_sha256"] != MODEL_FINGERPRINT:
        raise ValueError("Candidate base mismatch.")
    data = pd.read_parquet(parquet, columns=["url", "label", "date", "split"])
    data = data.drop_duplicates("url").reset_index(drop=True)
    train = normalize(data.loc[data["split"] == "train"])
    train["date"] = train["date"].astype(str)
    hosts = set(train["host"])
    historical = normalize(test)
    historical["date"] = historical["date"].astype(str)
    clean, audit = disjoint(historical, train["url"])
    future = pd.read_parquet(external, columns=["url", "label", "first_seen"]).rename(columns={"first_seen": "date"})
    future["label"] = future["label"].map({0: "benign", 1: "phish"})
    if future["label"].isna().any() or any(date.fromisoformat(d) <= date.fromisoformat(historical["date"].max())
                                           for d in future["date"]):
        raise ValueError("Independent data must be later and labeled.")
    fresh, external_audit = disjoint(normalize(future), pd.concat([train["url"], historical["url"]]))
    calibration = train.loc[(train["date"] >= FUSION_END) & (train["date"] < CALIBRATION_END)]
    return {
        "default_id": MODEL_FINGERPRINT[:12],
        "candidate_id": model_fingerprint(MODEL, metadata=candidate_bytes)[:12],
        "external_sha256": EXTERNAL_SHA256,
        "calibration": verify_calibration(calibration, models["candidate"], data.loc[calibration.index, "url"]),
        "phishtrap": {"audit": external_audit, **evaluate(fresh, hosts, models)},
        "phreshphish": {"audit": audit, **evaluate(clean, hosts, models)},
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data", type=Path, required=True)
    parser.add_argument("--external", type=Path, required=True)
    args = parser.parse_args()
    print(json.dumps(benchmark(args.data, args.external), indent=2, allow_nan=False))
