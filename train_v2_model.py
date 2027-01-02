"""Fit a new fusion model from frozen PhishGuard v1.4 component scores."""

import argparse
import json
from pathlib import Path

import numpy as np
from scipy.special import expit, logit
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import average_precision_score, brier_score_loss, roc_auc_score

from export_onnx import load_data, load_ngrams, onnx_proba
from model_artifacts import model_fingerprint


FUSION_END = "2025-08-16"
CALIBRATION_END = "2025-09-08"
FUSION_START = "2025-07-01"
SELECTION_START = "2025-08-01"
TARGET_FPR = 0.001
CALIBRATION_FPR = 0.0008
SCORE_MARGIN = 1e-6


def stacking_inputs(probabilities, meta):
    raw = np.column_stack([probabilities[name] for name in meta["models"]])
    epsilon = meta.get("logit_epsilon")
    if epsilon is None:
        return raw
    clipped = np.clip(raw, epsilon, 1 - epsilon)
    return np.column_stack((raw, logit(clipped)))


def stack_scores(probabilities, meta):
    return expit(stacking_inputs(probabilities, meta) @ meta["coef"] + meta["intercept"])


def component_scores(model, meta, features, ngrams):
    probabilities = {
        name: onnx_proba(str(model / f"{name}.onnx"), features)
        for name in meta["onnx_models"]
    }
    weights = np.fromfile(model / meta["ngram"]["weights_file"], dtype=np.float32).astype(np.float64)
    probabilities["svm"] = expit(ngrams @ weights + meta["ngram"]["bias"])
    return probabilities


def metrics(y, scores, threshold):
    positive = y == 1
    warned = scores >= threshold
    tp = int(np.count_nonzero(warned & positive))
    fp = int(np.count_nonzero(warned & ~positive))
    fn = int(np.count_nonzero(~warned & positive))
    tn = int(np.count_nonzero(~warned & ~positive))
    return {
        "threshold": threshold, "tp": tp, "fp": fp, "fn": fn, "tn": tn,
        "recall": tp / (tp + fn), "false_positive_rate": fp / (fp + tn),
        "precision": tp / (tp + fp) if tp + fp else None,
        "accuracy": (tp + tn) / len(y),
        "roc_auc": float(roc_auc_score(y, scores)),
        "average_precision": float(average_precision_score(y, scores)),
        "brier": float(brier_score_loss(y, scores)),
    }


def warning_threshold(benign, rate, *, calibration_scores=None):
    # Leave room for ONNX Web rounding on both sides of the inclusive threshold.
    if not 0 < rate < 1 or not len(benign):
        raise ValueError("Expected benign scores and a rate between zero and one.")
    cutoff = np.quantile(benign, 1 - rate, method="higher")
    scores = benign if calibration_scores is None else calibration_scores
    if not np.isfinite(cutoff) or not np.all(np.isfinite(scores)):
        raise ValueError("Expected finite calibration scores.")
    for score in np.sort(scores[scores > cutoff]):
        if score - cutoff >= 2 * SCORE_MARGIN:
            break
        cutoff = score
    if cutoff + SCORE_MARGIN >= 1:
        raise ValueError("No stable warning threshold below saturation.")
    return float(cutoff + SCORE_MARGIN)


def select_fusion(probabilities, labels, dates, original):
    fit = dates < SELECTION_START
    select = ~fit
    if (np.any(dates < FUSION_START) or np.any(dates >= FUSION_END)
            or any(np.unique(labels[mask]).size != 2 for mask in (fit, select))):
        raise ValueError("Expected two chronological fusion cohorts with both labels.")
    trials = []
    for epsilon in (None, 0.1, 0.01, 1e-6):
        inputs = stacking_inputs(probabilities, {**original, "logit_epsilon": epsilon})
        for strength in (0.01, 0.1, 0.5, 1.0):
            classifier = LogisticRegression(C=strength, max_iter=1000).fit(inputs[fit], labels[fit])
            scores = classifier.predict_proba(inputs[select])[:, 1]
            threshold = warning_threshold(scores[labels[select] == 0], TARGET_FPR)
            detected = int(np.count_nonzero(scores[labels[select] == 1] >= threshold))
            trials.append({"logit_epsilon": epsilon, "C": strength, "tp": detected})
    best = max(trials, key=lambda trial: trial["tp"])
    return best, trials


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data", type=Path, required=True)
    parser.add_argument("--cache", type=Path, required=True)
    parser.add_argument("--cache-ngram", type=Path, required=True)
    parser.add_argument("--base-model", type=Path, default=Path("outputs_export"))
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    reference = args.base_model / "meta.json"
    original = json.loads(reference.read_text(encoding="utf-8"))
    if "logit_epsilon" in original:
        parser.error("The base-model metadata must describe the v1.4 fusion model.")
    base_fingerprint = model_fingerprint(args.base_model)

    X, y, _, urls, dates, split = load_data(args.data, args.cache)
    heldout = dates >= CALIBRATION_END
    fit = (split == "train") & (dates >= FUSION_START) & (dates < FUSION_END)
    calibration = (split == "train") & (dates >= FUSION_END) & ~heldout
    test = split == "test"
    if np.any(test & ~heldout) or any(np.unique(y[mask]).size != 2 for mask in (fit, calibration, test)):
        parser.error("Expected disjoint chronological cohorts with both labels.")
    rows = fit | calibration | test
    print("Computing frozen component scores for fit, calibration and test.", flush=True)
    H = load_ngrams(urls, args.cache_ngram)
    probabilities = component_scores(args.base_model, original, X[rows], H[rows])

    best, trials = select_fusion(
        {name: values[fit[rows]] for name, values in probabilities.items()}, y[fit], dates[fit], original,
    )
    meta = {
        **original, "model_version": "2.2.0",
        "base_model_sha256": base_fingerprint,
    }
    if best["logit_epsilon"] is not None:
        meta["logit_epsilon"] = best["logit_epsilon"]
        meta["note"] = "Inputs are base probabilities followed by their clipped logits in model order."
    input_data = stacking_inputs(probabilities, meta)
    fusion = LogisticRegression(C=best["C"], max_iter=1000).fit(input_data[fit[rows]], y[fit])
    meta["coef"] = fusion.coef_[0].tolist()
    meta["intercept"] = float(fusion.intercept_[0])
    scores = stack_scores(probabilities, meta)
    benign = scores[calibration[rows] & (y[rows] == 0)]
    # Reserve headroom below the deployment cap for temporal drift.
    threshold = warning_threshold(benign, CALIBRATION_FPR, calibration_scores=scores[calibration[rows]])
    meta["threshold_fpr_0.1pct"] = threshold
    baseline = stack_scores(probabilities, original)
    report = {
        "model_version": meta["model_version"],
        "selection_dates": [SELECTION_START, FUSION_END],
        "selection_fpr": TARGET_FPR,
        "selection_rows": int(np.count_nonzero(dates[fit] >= SELECTION_START)),
        "selected": best,
        "trials": trials,
        "calibration_fpr": CALIBRATION_FPR,
        "score_margin": SCORE_MARGIN,
        "base_model_sha256": base_fingerprint,
        "fusion_rows": int(fit.sum()),
        "threshold_rows": int(calibration.sum()),
        "test_rows": int(test.sum()),
        "fusion_dates": [FUSION_START, FUSION_END],
        "threshold_dates": [FUSION_END, CALIBRATION_END],
        "validation": metrics(y[calibration], scores[calibration[rows]], threshold),
        "v1_test": metrics(y[test], baseline[test[rows]], original["threshold_fpr_0.1pct"]),
        "v2_test": metrics(y[test], scores[test[rows]], threshold),
    }
    if model_fingerprint(args.base_model) != base_fingerprint:
        parser.error("The base model changed during training.")
    args.out.mkdir(parents=True, exist_ok=True)
    for name, data in (("meta.json", meta), ("v2_report.json", report)):
        (args.out / name).write_text(json.dumps(data, indent=2, allow_nan=False) + "\n", encoding="utf-8", newline="\n")
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
