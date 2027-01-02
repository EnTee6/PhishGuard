"""ZIP the built extension for a GitHub release without committing build artifacts."""

import argparse
import json
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

from model_artifacts import model_fingerprint, require_frozen_components

ROOT = Path(__file__).resolve().parent
EXTENSION = ROOT / "extension"


def candidate_overrides(model_dir, metadata):
    candidate = json.loads(metadata)
    if not isinstance(candidate, dict) or candidate.get("base_model_sha256") != model_fingerprint(model_dir):
        raise ValueError("Candidate requires the exact base model used during training. Rebuild with the bundled model.")
    default = json.loads((model_dir / "meta.json").read_bytes())
    require_frozen_components(default, candidate)
    model_id = model_fingerprint(model_dir, metadata=metadata)[:12]
    return {
        "model/meta.json": metadata,
        "model/info.json": (json.dumps({"id": model_id}) + "\n").encode(),
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--browser", choices=("chromium", "firefox"), default="chromium")
    parser.add_argument("--candidate", action="store_true", help="Package the v2 experimental fusion model")
    args = parser.parse_args()
    manifest = json.loads((EXTENSION / "manifest.json").read_text(encoding="utf-8"))
    required = [
        "model/rf.onnx", "model/xgb.onnx", "model/ngram_w.bin", "model/meta.json",
        "model/feature_spec.json", "ort/ort.wasm.min.mjs", "ort/ort-wasm-simd-threaded.mjs",
        "ort/ort-wasm-simd-threaded.wasm", "ort/LICENSE", "ort/ThirdPartyNotices.txt",
        "_locales/en/messages.json", "_locales/vi/messages.json", "i18n.js", "url_signals.js",
        "dashboard.html", "dashboard.css", "dashboard.js", "model/info.json",
        "model_runtime.js", "worker_model.js", "inference_worker.js",
        "protection_settings.js", "form_guard.js", "form_guard.css",
    ]
    missing = [name for name in required if not (EXTENSION / name).is_file()]
    if missing:
        raise SystemExit(f"Chạy npm run build trước khi đóng gói. Thiếu {', '.join(missing)}")

    overrides = {}
    suffix = ""
    if args.browser == "firefox":
        suffix = "-firefox"
        manifest.pop("minimum_chrome_version")
        manifest["permissions"].remove("offscreen")
        manifest["background"] = {"scripts": ["background.js"], "type": "module"}
        manifest["incognito"] = "not_allowed"
        manifest["browser_specific_settings"] = {
            "gecko": {
                "id": "phishguard@entee6.github.io",
                "strict_min_version": "140.0",
                "data_collection_permissions": {"required": ["none"]},
            }
        }
        overrides["manifest.json"] = (json.dumps(manifest, ensure_ascii=False, indent=2) + "\n").encode()
    if args.candidate:
        suffix += "-candidate"
        metadata = (ROOT / "outputs_export" / "v2_meta.json").read_bytes()
        try:
            overrides.update(candidate_overrides(EXTENSION / "model", metadata))
        except ValueError as error:
            parser.error(str(error))

    output = ROOT / "dist" / f"phishguard-{manifest['version']}{suffix}.zip"
    output.parent.mkdir(exist_ok=True)
    entries = {p.relative_to(EXTENSION).as_posix(): p for p in EXTENSION.rglob("*") if p.is_file()}
    entries["LICENSE"] = ROOT / "LICENSE"
    with ZipFile(output, "w", compression=ZIP_DEFLATED) as archive:
        for name, file in sorted(entries.items()):
            entry = ZipInfo(name)
            entry.external_attr = 0o644 << 16
            content = overrides[name] if name in overrides else file.read_bytes()
            archive.writestr(entry, content, compress_type=ZIP_DEFLATED)
    print(output.relative_to(ROOT))


if __name__ == "__main__":
    main()
