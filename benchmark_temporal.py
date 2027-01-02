"""Measure the shipped model on monthly cohorts of the pinned PhreshPhish test set."""

import argparse
import hashlib
import json
from pathlib import Path

import numpy as np
import pandas as pd


ROOT = Path(__file__).resolve().parent
MODEL = ROOT / "outputs_export"
TEST_FINGERPRINT = "08b746f0ee2c22383cc2ffe8460e21c59d822b3dc95d4301ad3c3ff4aec023c1"
SCORES_FINGERPRINT = "9b162af74c3f24a058700caac6c54fc6ddc3ffa06ce4a9abd5a382ce09232ae9"
MODEL_FINGERPRINT = "cf855e2575ea94a9e3fb66bb10282631e699fc620270ffce80b673af07925785"
MODEL_FILES = ("xgb.onnx", "rf.onnx", "ngram_w.bin", "meta.json", "feature_spec.json")


def summarize(labels, scores, threshold):
    positive = labels == "phish"
    warned = scores >= threshold
    tp = int(np.count_nonzero(positive & warned))
    fp = int(np.count_nonzero(~positive & warned))
    fn = int(np.count_nonzero(positive & ~warned))
    tn = int(np.count_nonzero(~positive & ~warned))

    def rate(numerator, denominator):
        return numerator / denominator if denominator else None

    return {
        "urls": len(labels), "tp": tp, "fp": fp, "fn": fn, "tn": tn,
        "prevalence": rate(tp + fn, len(labels)),
        "recall": rate(tp, tp + fn),
        "precision": rate(tp, tp + fp),
        "false_positive_rate": rate(fp, fp + tn),
    }


def load_reference():
    metadata = json.loads((MODEL / "meta.json").read_text(encoding="utf-8"))
    threshold = metadata.get("threshold_fpr_0.1pct") if isinstance(metadata, dict) else None
    if type(threshold) not in (int, float) or not 0 < threshold <= 1:
        raise ValueError("Invalid deployment threshold in model metadata.")

    # Use the same file order and combined digest as the dashboard model ID.
    model_digest = hashlib.sha256()
    for name in MODEL_FILES:
        with (MODEL / name).open("rb") as file:
            model_digest.update(hashlib.file_digest(file, "sha256").digest())
    if model_digest.hexdigest() != MODEL_FINGERPRINT:
        raise ValueError("Bundled model files do not match the pinned benchmark model.")

    with (MODEL / "scores.npz").open("rb") as file:
        if hashlib.file_digest(file, "sha256").hexdigest() != SCORES_FINGERPRINT:
            raise ValueError("Saved test scores do not match the pinned benchmark archive.")
        file.seek(0)
        with np.load(file, allow_pickle=False) as archive:
            return threshold, archive["te"], archive["t_stack"]


def load_pinned_test(parquet):
    threshold, indices, scores = load_reference()
    # Match export_onnx.load_data: keep the first occurrence of each URL in source order.
    data = pd.read_parquet(parquet, columns=["url", "label", "date", "split"])
    data = data.drop_duplicates(subset="url").reset_index(drop=True)
    test = data.loc[data["split"] == "test", ["url", "label", "date"]]
    fingerprint = hashlib.sha256(
        test.to_csv(index=False, lineterminator="\n").encode("utf-8")
    ).hexdigest()
    if fingerprint != TEST_FINGERPRINT:
        raise ValueError("Test rows do not match the pinned PhreshPhish dataset or its original row order.")

    if (not np.array_equal(indices, test.index.to_numpy()) or scores.shape != indices.shape
            or not np.all(np.isfinite(scores) & (scores >= 0) & (scores <= 1))):
        raise ValueError("Saved test scores do not align with the pinned test rows.")

    return test, threshold, scores


def benchmark(parquet):
    test, threshold, scores = load_pinned_test(parquet)
    dates = test["date"].astype(str).to_numpy()
    labels = test["label"].to_numpy()
    months = np.array([date[:7] for date in dates])
    return {
        "model_id": MODEL_FINGERPRINT[:12],
        "threshold": threshold,
        "first_date": dates.min(),
        "last_date": dates.max(),
        "overall": summarize(labels, scores, threshold),
        "by_month": {
            month: summarize(labels[months == month], scores[months == month], threshold)
            for month in sorted(set(months))
        },
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data", type=Path, required=True, help="Pinned PhreshPhish URL parquet from download_phreshphish.py")
    args = parser.parse_args()
    try:
        result = benchmark(args.data)
    except (OSError, ValueError) as error:
        parser.exit(1, f"Benchmark error: {error}\n")
    print(json.dumps(result, indent=2, allow_nan=False))


if __name__ == "__main__":
    main()
