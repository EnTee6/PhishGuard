"""Regression tests for temporal cohorts and score alignment."""

from pathlib import Path
import hashlib
import json
import sys
import tempfile
import unittest
from unittest.mock import patch

import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import benchmark_candidate as candidate
import benchmark_runtime as runtime
import benchmark_temporal as temporal
import train_v2_model as training
from export_onnx import urls_hash
from model_artifacts import model_fingerprint


class TemporalBenchmarkTest(unittest.TestCase):
    def test_monthly_metrics_and_alignment(self):
        source = pd.DataFrame(
            [
                ("a.example", "phish", "2025-08-31", "train"),
                ("b.example", "phish", "2025-09-01", "test"),
                ("a.example", "phish", "2025-09-10", "test"),
                ("c.example", "benign", "2025-09-10", "test"),
                ("d.example", "benign", "2025-10-01", "test"),
            ],
            columns=["url", "label", "date", "split"],
        )
        test_rows = source.iloc[[1, 3, 4]][["url", "label", "date"]]
        fingerprint = hashlib.sha256(test_rows.to_csv(index=False, lineterminator="\n").encode()).hexdigest()
        with tempfile.TemporaryDirectory() as directory:
            model = Path(directory)
            dataset = model / "urls.parquet"
            source.to_parquet(dataset, index=False)
            meta = model / "meta.json"
            original_meta = json.dumps({"threshold_fpr_0.1pct": 0.9})
            meta.write_text(original_meta, encoding="utf-8")
            for name in temporal.MODEL_FILES:
                if name != "meta.json":
                    (model / name).write_bytes(name.encode())
            model_fingerprint = hashlib.sha256(
                b"".join(hashlib.sha256((model / name).read_bytes()).digest() for name in temporal.MODEL_FILES)
            ).hexdigest()
            archive = model / "scores.npz"
            np.savez(archive, te=[1, 2, 3], t_stack=[0.9, 0.2, 0.95])
            original_archive = archive.read_bytes()
            with patch.multiple(
                temporal, MODEL=model, TEST_FINGERPRINT=fingerprint,
                MODEL_FINGERPRINT=model_fingerprint,
                SCORES_FINGERPRINT=hashlib.sha256(original_archive).hexdigest(),
            ):
                result = temporal.benchmark(dataset)
                self.assertEqual(result["model_id"], model_fingerprint[:12])
                self.assertEqual(result["overall"], {
                    "urls": 3, "tp": 1, "fp": 1, "fn": 0, "tn": 1, "prevalence": 1 / 3,
                    "recall": 1.0, "precision": 0.5, "false_positive_rate": 0.5,
                })
                self.assertEqual(result["by_month"]["2025-09"]["recall"], 1.0)
                self.assertIsNone(result["by_month"]["2025-10"]["recall"])
                for threshold in (1.1, 0, -0.1, float("nan"), True, "0.9"):
                    with self.subTest(threshold=threshold):
                        meta.write_text(json.dumps({"threshold_fpr_0.1pct": threshold}), encoding="utf-8")
                        with self.assertRaisesRegex(ValueError, "Invalid deployment threshold"):
                            temporal.benchmark(dataset)
                meta.write_text(json.dumps({"threshold_fpr_0.1pct": 0.8}), encoding="utf-8")
                with self.assertRaisesRegex(ValueError, "Bundled model files do not match"):
                    temporal.benchmark(dataset)
                meta.write_text(original_meta, encoding="utf-8")
                np.savez(archive, te=[1, 2, 3], t_stack=[0.2, 0.95, 0.9])
                with self.assertRaisesRegex(ValueError, "Saved test scores do not match"):
                    temporal.benchmark(dataset)
                np.savez(archive, te=[2, 1, 3], t_stack=[0.9, 0.2, 0.95])
                with patch.object(temporal, "SCORES_FINGERPRINT", hashlib.sha256(archive.read_bytes()).hexdigest()):
                    with self.assertRaisesRegex(ValueError, "Saved test scores do not align"):
                        temporal.benchmark(dataset)
                archive.write_bytes(original_archive)
                source.iloc[::-1].to_parquet(dataset, index=False)
                with self.assertRaisesRegex(ValueError, "Test rows do not match"):
                    temporal.benchmark(dataset)


class FusionSelectionTest(unittest.TestCase):
    def test_rounding_does_not_cross_the_calibration_boundary(self):
        benign = np.array([0.1, 0.2, 0.4, 0.5, 0.8])
        scores = np.append(benign, 0.5 + training.SCORE_MARGIN / 2)
        threshold = training.warning_threshold(benign, 0.25, calibration_scores=scores)
        self.assertGreaterEqual(np.min(abs(scores - threshold)), training.SCORE_MARGIN * 0.999)
        for delta in (-1e-7, 1e-7):
            np.testing.assert_array_equal(scores >= threshold, scores + delta >= threshold)

    def test_selection_excludes_calibration_and_test_dates(self):
        probabilities = {"xgb": np.array([0.1, 0.9, 0.2, 0.8])}
        labels = np.array([0, 1, 0, 1])
        dates = np.array(["2025-07-01", "2025-07-31", "2025-08-01", "2025-08-15"])
        original = {"models": ["xgb"]}
        best, trials = training.select_fusion(probabilities, labels, dates, original)
        self.assertEqual(best["tp"], 1)
        self.assertEqual(best["tp"], max(trial["tp"] for trial in trials))
        for boundary in (training.FUSION_END, training.CALIBRATION_END):
            dates[-1] = boundary
            with self.assertRaisesRegex(ValueError, "chronological"):
                training.select_fusion(probabilities, labels, dates, original)

    def test_threshold_excludes_ties_and_rejects_saturation(self):
        benign = np.array([0.2, 0.6, 0.8, 0.8, 0.9])
        threshold = training.warning_threshold(benign, 0.25)
        self.assertGreater(threshold, 0.8)
        self.assertEqual(np.count_nonzero(benign >= threshold), 1)
        with self.assertRaises(ValueError):
            training.warning_threshold(np.array([0.1, 1.0]), training.CALIBRATION_FPR)


class RuntimeBenchmarkTest(unittest.TestCase):
    def test_normalization_exclusion_and_conflicting_labels(self):
        data = pd.DataFrame({
            "url": ["A.test", "https://a.test:443/", "b.test", "c.test", "C.test", "d.test", "e.test"],
            "label": ["phish", "phish", "benign", "phish", "benign", "benign", "phish"],
            "date": ["2026-04-02", "2026-04-01"] + ["2026-04-03"] * 5,
        })
        clean, audit = runtime.disjoint(runtime.normalize(data), {"https://b.test/"})
        self.assertEqual(clean["host"].tolist(), ["a.test", "d.test", "e.test"])
        self.assertEqual(clean.iloc[0]["date"], "2026-04-01")
        self.assertEqual((audit["overlap"], audit["duplicates"], audit["conflicting_rows"]), (1, 1, 2))

    def test_windows_include_the_last_partial_interval_and_empty_classes(self):
        frame = pd.DataFrame({
            "url": ["a.test", "b.test", "c.test"], "host": ["a.test", "b.test", "c.test"],
            "label": ["phish", "phish", "benign"], "date": ["2026-01-01", "2026-01-14", "2026-01-15"],
        })
        with patch.object(runtime, "runtime", return_value=[0.6, 0.4, 0.7]):
            result = runtime.evaluate(frame, {"b.test"}, {"candidate": {"threshold_fpr_0.1pct": 0.6}})
        groups = result["candidate"]["by_14_days"]
        self.assertEqual(groups["2026-01-01"]["recall"], 0.5)
        self.assertIsNone(groups["2026-01-15"]["recall"])
        self.assertEqual(groups["2026-01-15"]["fp"], 1)
        self.assertEqual(result["candidate"]["by_hostname_overlap"]["seen"]["fn"], 1)


class CandidateBenchmarkTest(unittest.TestCase):
    def check_rates(self, row):
        tp, fp, tn, fn = (row[key] for key in ("tp", "fp", "tn", "fn"))
        self.assertEqual(row["urls"], tp + fp + tn + fn)
        for name, num, den in (("recall", tp, tp + fn), ("precision", tp, tp + fp),
                               ("false_positive_rate", fp, fp + tn), ("prevalence", tp + fn, row["urls"])):
            self.assertEqual(row[name], num / den if den else None)

    def check_groups(self, model, group):
        for row in model[group].values():
            self.check_rates(row)
        for key in ("tp", "fp", "tn", "fn"):
            self.assertEqual(sum(row[key] for row in model[group].values()), model["overall"][key])

    def test_candidate_report_matches_packaged_model_and_previous_holdout(self):
        root = Path(__file__).resolve().parents[1]
        model = root / "outputs_export"
        metadata = (model / "v2_meta.json").read_bytes()
        report = json.loads((model / "v2_report.json").read_bytes())
        previous = json.loads((root / "docs/v2.1.0-candidate-evaluation.json").read_bytes())
        current = json.loads((root / "docs/v2.2.0-candidate-evaluation.json").read_bytes())
        for key in ("test_rows", "test_fingerprint_sha256", "training_hostnames_sha256", "default"):
            self.assertEqual(current[key], previous[key])
        candidate_model = current["candidate"]
        self.assertEqual(candidate_model["model_id"], model_fingerprint(model, metadata=metadata)[:12])
        self.assertEqual(candidate_model["overall"], report["v2_test"])
        self.assertEqual(candidate_model["overall"]["threshold"], json.loads(metadata)["threshold_fpr_0.1pct"])
        self.assertLessEqual(report["validation"]["false_positive_rate"], training.CALIBRATION_FPR)
        self.assertGreater(report["v2_test"]["recall"], previous["candidate"]["overall"]["recall"])
        self.assertLess(report["v2_test"]["fp"], previous["candidate"]["overall"]["fp"])
        trials = report["trials"]
        self.assertEqual(len(trials), 16)
        self.assertEqual(len({(row["logit_epsilon"], row["C"]) for row in trials}), 16)
        self.assertEqual(report["selected"], max(trials, key=lambda row: row["tp"]))
        self.assertEqual(report["selected"]["logit_epsilon"], json.loads(metadata)["logit_epsilon"])
        self.assertEqual(report["validation"]["threshold"], report["v2_test"]["threshold"])
        self.assertEqual(report["score_margin"], training.SCORE_MARGIN)
        for cohort in ("by_month", "by_hostname_overlap"):
            self.check_groups(candidate_model, cohort)
            self.assertEqual(candidate_model[cohort].keys(), previous["candidate"][cohort].keys())
            for name, row in candidate_model[cohort].items():
                reference = previous["default"][cohort][name]
                self.assertEqual(row["urls"], reference["urls"])
                self.assertEqual(row["tp"] + row["fn"], reference["tp"] + reference["fn"])

    def test_runtime_report_matches_models_and_calibration(self):
        docs = Path(__file__).resolve().parents[1] / "docs"
        web = json.loads((docs / "v2.2.0-runtime-evaluation.json").read_bytes())
        historical = json.loads((docs / "v2.2.0-candidate-evaluation.json").read_bytes())
        fit = json.loads((temporal.MODEL / "v2_report.json").read_bytes())
        self.assertEqual(web["external_sha256"], runtime.EXTERNAL_SHA256)
        self.assertGreater(web["phishtrap"]["first_date"], historical["last_date"])
        self.assertEqual(web["calibration"]["decision_changes"], 0)
        self.assertLessEqual(web["calibration"]["false_positive_rate"], training.CALIBRATION_FPR)
        calibration = web["calibration"]
        for key in ("tp", "fp", "tn", "fn"):
            self.assertEqual(calibration["raw_python"][key], fit["validation"][key])
            self.assertEqual(calibration["normalized_python"][key], calibration[key])
        self.check_rates(calibration["raw_python"])
        self.check_rates(calibration["normalized_python"])
        self.assertEqual(calibration["fp"], fit["validation"]["fp"])
        self.assertEqual(calibration["normalization_decision_changes"],
                         calibration["tp"] - fit["validation"]["tp"])
        for source in ("phreshphish", "phishtrap"):
            audit = web[source]["audit"]
            self.assertEqual(audit["input_rows"], sum(audit[key] for key in
                             ("conflicting_rows", "duplicates", "overlap", "retained")))
            for name in ("default", "candidate"):
                self.assertEqual(web[name + "_id"], historical[name]["model_id"])
                model = web[source][name]
                self.assertEqual(model["overall"]["urls"], audit["retained"])
                self.check_rates(model["overall"])
                self.check_groups(model, "by_14_days")
                self.check_groups(model, "by_hostname_overlap")

    def test_bundled_thresholds_and_hostname_cohorts(self):
        test = pd.DataFrame({
            "url": ["a.example/new", "a.example/item", "b.example", "c.example"],
            "label": ["phish", "benign", "phish", "benign"],
            "date": ["2025-09-08", "2025-09-08", "2025-10-01", "2025-10-02"],
        }, index=[1, 2, 3, 4])
        features = np.zeros((5, 1))
        labels = np.array([0, 1, 0, 1, 0])
        hosts = np.array(["a.example", "a.example", "a.example", "b.example", "c.example"])
        urls = np.array(["a.example", *test["url"]])
        dates = np.array(["2025-08-31", *test["date"]])
        splits = np.array(["train", "test", "test", "test", "test"])
        components = {"xgb": np.array([0.9, 0.8, 0.1, 0.2])}
        default = {
            "models": ["xgb"], "onnx_models": ["xgb"], "ngram": {"bias": 0},
            "coef": [1], "intercept": 0, "threshold_fpr_0.1pct": 0.65,
        }
        saved_scores = candidate.stack_scores(components, default)
        with tempfile.TemporaryDirectory() as directory:
            model = Path(directory)
            for name in temporal.MODEL_FILES:
                (model / name).write_text(json.dumps(default) if name == "meta.json" else name, encoding="utf-8")
            fingerprint = model_fingerprint(model)
            metadata = {**default, "coef": [-1], "threshold_fpr_0.1pct": 0.45, "base_model_sha256": fingerprint}
            candidate_file = model / "v2_meta.json"
            candidate_file.write_text(json.dumps(metadata), encoding="utf-8")
            with patch.multiple(
                candidate, MODEL=model, MODEL_FINGERPRINT=fingerprint, TRAINING_HOSTS_FINGERPRINT=urls_hash(["a.example"]),
            ), patch.object(
                candidate, "load_pinned_test", return_value=(test, 0.65, saved_scores),
            ) as pinned, patch.object(
                candidate, "load_data", return_value=(features, labels, hosts, urls, dates, splits),
            ) as cached, patch.object(
                candidate, "load_ngrams", return_value=features,
            ), patch.object(candidate, "component_scores", return_value=components):
                report = candidate.benchmark(None, None, None)
                self.assertEqual(report["test_rows"], 4)
                baseline = report["default"]
                experimental = report["candidate"]
                self.assertEqual(baseline["overall"]["threshold"], 0.65)
                self.assertEqual(experimental["overall"]["threshold"], 0.45)
                self.assertEqual(baseline["by_month"]["2025-09"]["tp"], 1)
                self.assertEqual(experimental["by_month"]["2025-10"]["tp"], 1)
                self.assertEqual(baseline["by_hostname_overlap"]["seen_in_training_split"]["fp"], 1)
                self.assertEqual(experimental["by_hostname_overlap"]["unseen_in_training_split"]["fp"], 1)
                self.assertEqual(experimental["model_id"], model_fingerprint(model, metadata=candidate_file.read_bytes())[:12])
                candidate.verify_report(report, json.loads(json.dumps(report)))
                for group in ("by_month", "by_hostname_overlap"):
                    altered = json.loads(json.dumps(report))
                    cohorts = altered["candidate"][group]
                    first, second = cohorts
                    cohorts[first], cohorts[second] = cohorts[second], cohorts[first]
                    with self.assertRaisesRegex(ValueError, group):
                        candidate.verify_report(report, altered)

                pinned.return_value = (test, 0.65, saved_scores[::-1])
                with self.assertRaisesRegex(ValueError, "differ from the pinned reference"):
                    candidate.benchmark(None, None, None)
                pinned.return_value = (test, 0.65, saved_scores)
                cached.return_value = (features, labels, hosts, urls[::-1], dates, splits)
                with self.assertRaisesRegex(ValueError, "features do not align"):
                    candidate.benchmark(None, None, None)
                changed_hosts = hosts.copy()
                changed_hosts[0] = "d.example"
                cached.return_value = (features, labels, changed_hosts, urls, dates, splits)
                with self.assertRaisesRegex(ValueError, "Training hostnames do not match"):
                    candidate.benchmark(None, None, None)
                cached.return_value = (features, labels, hosts, urls, dates, splits)
                candidate_file.write_text(json.dumps({**metadata, "ngram": {"bias": 0.6}}), encoding="utf-8")
                with self.assertRaisesRegex(ValueError, "component configuration"):
                    candidate.benchmark(None, None, None)
                candidate_file.write_text(json.dumps({**metadata, "base_model_sha256": "invalid"}), encoding="utf-8")
                with self.assertRaisesRegex(ValueError, "does not match the pinned base model"):
                    candidate.benchmark(None, None, None)


if __name__ == "__main__":
    unittest.main()
