"""ZIP the built extension for a GitHub release without committing build artifacts."""

import json
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

ROOT = Path(__file__).resolve().parent
EXTENSION = ROOT / "extension"


def main():
    manifest = json.loads((EXTENSION / "manifest.json").read_text(encoding="utf-8"))
    required = [
        "model/rf.onnx", "model/xgb.onnx", "model/ngram_w.bin", "model/meta.json",
        "model/feature_spec.json", "ort/ort.wasm.min.mjs", "ort/ort-wasm-simd-threaded.mjs",
        "ort/ort-wasm-simd-threaded.wasm", "ort/LICENSE", "ort/ThirdPartyNotices.txt",
        "_locales/en/messages.json", "_locales/vi/messages.json", "i18n.js", "url_signals.js",
        "dashboard.html", "dashboard.css", "dashboard.js", "model/info.json",
    ]
    missing = [name for name in required if not (EXTENSION / name).is_file()]
    if missing:
        raise SystemExit(f"Chạy npm run build trước khi đóng gói. Thiếu {', '.join(missing)}")

    output = ROOT / "dist" / f"phishguard-{manifest['version']}.zip"
    output.parent.mkdir(exist_ok=True)
    entries = {p.relative_to(EXTENSION).as_posix(): p for p in EXTENSION.rglob("*") if p.is_file()}
    entries["LICENSE"] = ROOT / "LICENSE"
    with ZipFile(output, "w", compression=ZIP_DEFLATED) as archive:
        for name, file in sorted(entries.items()):
            entry = ZipInfo(name)
            entry.external_attr = 0o644 << 16
            archive.writestr(entry, file.read_bytes(), compress_type=ZIP_DEFLATED)
    print(output.relative_to(ROOT))


if __name__ == "__main__":
    main()
