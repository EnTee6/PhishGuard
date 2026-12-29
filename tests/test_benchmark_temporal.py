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
import benchmark_temporal as temporal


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


if __name__ == "__main__":
    unittest.main()
