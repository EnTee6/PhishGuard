"""Regression tests for the candidate's connection to its frozen model files."""

import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from model_artifacts import MODEL_FILES, model_fingerprint
from package_extension import candidate_overrides


class CandidatePackagingTest(unittest.TestCase):
    def test_candidate_requires_the_exact_training_model(self):
        with TemporaryDirectory() as tmp:
            directory = Path(tmp)
            base = {"models": ["svm"], "onnx_models": [], "ngram": {"bias": 0.1}}
            for name in MODEL_FILES:
                (directory / name).write_bytes(json.dumps(base).encode() if name == "meta.json" else name.encode())
            fingerprint = model_fingerprint(directory)
            metadata = {**base, "base_model_sha256": fingerprint}
            candidate = json.dumps(metadata).encode()
            overrides = candidate_overrides(directory, candidate)
            self.assertEqual(overrides["model/meta.json"], candidate)
            self.assertEqual(
                json.loads(overrides["model/info.json"])["id"],
                model_fingerprint(directory, metadata=candidate)[:12],
            )
            with self.assertRaisesRegex(ValueError, "exact base model"):
                candidate_overrides(directory, b"{}")
            with self.assertRaisesRegex(ValueError, "component configuration"):
                candidate_overrides(directory, json.dumps({**metadata, "ngram": {"bias": 0.6}}).encode())
            for name in ("ngram_w.bin", "rf.onnx", "meta.json", "feature_spec.json"):
                with self.subTest(file=name):
                    file = directory / name
                    original = file.read_bytes()
                    file.write_bytes(original.upper())
                    self.assertEqual(len(file.read_bytes()), len(original))
                    with self.assertRaisesRegex(ValueError, "exact base model"):
                        candidate_overrides(directory, candidate)
                    file.write_bytes(original)


if __name__ == "__main__":
    unittest.main()
