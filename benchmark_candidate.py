"""Re-evaluate the bundled default and candidate models at their deployed thresholds."""

import argparse
import json
from pathlib import Path

import numpy as np

from benchmark_temporal import MODEL, MODEL_FINGERPRINT, TEST_FINGERPRINT, load_pinned_test, summarize
from export_onnx import load_data, load_ngrams, urls_hash
from model_artifacts import model_fingerprint, require_frozen_components
from train_v2_model import component_scores, metrics, stack_scores


TRAINING_HOSTS_FINGERPRINT = "8a9f75146501fbca68605199ce8c888aa5953d246313a73d28eef4728b11bf18"


def benchmark(parquet, cache, cache_ngram):
    test, default_threshold, saved_default_scores = load_pinned_test(parquet)
    default = json.loads((MODEL / "meta.json").read_bytes())
    candidate_bytes = (MODEL / "v2_meta.json").read_bytes()
    candidate = json.loads(candidate_bytes)
    if not isinstance(candidate, dict) or candidate.get("base_model_sha256") != MODEL_FINGERPRINT:
        raise ValueError("Candidate metadata does not match the pinned base model.")
    require_frozen_components(default, candidate)
    candidate_threshold = candidate.get("threshold_fpr_0.1pct")
    if type(candidate_threshold) not in (int, float) or not 0 < candidate_threshold <= 1:
        raise ValueError("Invalid candidate warning threshold.")

    features, labels, hosts, urls, dates, split = load_data(parquet, cache)
    rows = test.index.to_numpy()
    test_labels = test["label"].to_numpy()
    test_dates = test["date"].astype(str).to_numpy()
    if (not np.array_equal(rows, np.flatnonzero(split == "test"))
            or not np.array_equal(urls[rows], test["url"].to_numpy())
            or not np.array_equal(labels[rows], test_labels == "phish")
            or not np.array_equal(dates[rows], test_dates)):
        raise ValueError("Cached features do not align with the pinned test rows.")

    training_hosts = set(hosts[split == "train"])
    if urls_hash(sorted(training_hosts)) != TRAINING_HOSTS_FINGERPRINT:
        raise ValueError("Training hostnames do not match the pinned PhreshPhish corpus.")

    ngrams = load_ngrams(urls, cache_ngram)
    components = component_scores(MODEL, default, features[rows], ngrams[rows])
    default_scores = stack_scores(components, default)
    if (default_scores.shape != saved_default_scores.shape
            or not np.allclose(default_scores, saved_default_scores, atol=1e-5, rtol=0)
            or not np.array_equal(default_scores >= default_threshold, saved_default_scores >= default_threshold)):
        raise ValueError("Recomputed default scores or warnings differ from the pinned reference.")
    candidate_scores = stack_scores(components, candidate)
    if (candidate_scores.shape != saved_default_scores.shape
            or not np.all(np.isfinite(candidate_scores) & (candidate_scores >= 0) & (candidate_scores <= 1))):
        raise ValueError("Invalid recomputed candidate scores.")

    months = np.array([date[:7] for date in test_dates])
    seen_host = np.fromiter((host in training_hosts for host in hosts[rows]), dtype=bool, count=len(rows))

    def evaluate(model_id, scores, threshold):
        return {
            "model_id": model_id,
            "overall": metrics(labels[rows], scores, threshold),
            "by_month": {
                month: summarize(test_labels[months == month], scores[months == month], threshold)
                for month in sorted(set(months))
            },
            "by_hostname_overlap": {
                "seen_in_training_split": summarize(test_labels[seen_host], scores[seen_host], threshold),
                "unseen_in_training_split": summarize(test_labels[~seen_host], scores[~seen_host], threshold),
            },
        }

    return {
        "test_rows": len(rows),
        "test_fingerprint_sha256": TEST_FINGERPRINT,
        "training_hostnames_sha256": TRAINING_HOSTS_FINGERPRINT,
        "first_date": test_dates.min(),
        "last_date": test_dates.max(),
        "default": evaluate(MODEL_FINGERPRINT[:12], default_scores, default_threshold),
        "candidate": evaluate(
            model_fingerprint(MODEL, metadata=candidate_bytes)[:12], candidate_scores, candidate_threshold,
        ),
    }


def verify_report(report, stored):
    """Check all cohort counts and rates against a fresh run, including group assignment."""
    for model in ("default", "candidate"):
        for key in ("model_id", "by_month", "by_hostname_overlap"):
            if stored.get(model, {}).get(key) != report[model][key]:
                raise ValueError(f"Stored {model} {key} differs from recomputed values.")
        overall = stored[model].get("overall", {})
        for key, value in report[model]["overall"].items():
            if key in {"roc_auc", "average_precision", "brier"}:
                if not np.isclose(overall.get(key, np.nan), value, rtol=0, atol=1e-10):
                    raise ValueError(f"Stored {model} {key} differs from recomputed values.")
            elif overall.get(key) != value:
                raise ValueError(f"Stored {model} {key} differs from recomputed values.")
    for key in report.keys() - {"default", "candidate"}:
        if stored.get(key) != report[key]:
            raise ValueError(f"Stored {key} differs from recomputed values.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data", type=Path, required=True, help="Pinned PhreshPhish URL parquet")
    parser.add_argument("--cache", type=Path, default=Path("cache_phresh_v2.npz"))
    parser.add_argument("--cache-ngram", type=Path, default=Path("cache_phresh_ngram_v2.npz"))
    parser.add_argument("--verify", type=Path, help="Compare a saved evaluation with this run")
    args = parser.parse_args()
    try:
        report = benchmark(args.data, args.cache, args.cache_ngram)
        if args.verify:
            verify_report(report, json.loads(args.verify.read_bytes()))
    except (OSError, ValueError) as error:
        parser.exit(1, f"Benchmark error: {error}\n")
    print(json.dumps(report, indent=2, allow_nan=False))


if __name__ == "__main__":
    main()
