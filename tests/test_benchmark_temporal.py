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
import benchmark_temporal as temporal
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


class CandidateBenchmarkTest(unittest.TestCase):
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
