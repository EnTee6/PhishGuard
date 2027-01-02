"""Fingerprint the exact files used by the browser and training pipeline."""

import hashlib


# Keep the order used by build_extension.mjs for the dashboard model ID.
MODEL_FILES = ("xgb.onnx", "rf.onnx", "ngram_w.bin", "meta.json", "feature_spec.json")


def model_fingerprint(directory, *, metadata=None):
    digest = hashlib.sha256()
    for name in MODEL_FILES:
        if name == "meta.json" and metadata is not None:
            digest.update(hashlib.sha256(metadata).digest())
        else:
            with (directory / name).open("rb") as file:
                digest.update(hashlib.file_digest(file, "sha256").digest())
    return digest.hexdigest()


def require_frozen_components(default, candidate):
    for field in ("models", "onnx_models", "ngram"):
        if field not in default or candidate.get(field) != default[field]:
            raise ValueError(f"Candidate component configuration must match the base model ({field}).")
