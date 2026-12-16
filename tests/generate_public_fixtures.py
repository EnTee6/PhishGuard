"""Generate browser fixtures with synthetic URLs and Python inference on the release models."""

import json
from pathlib import Path
import random
import sys

import numpy as np
from scipy.special import expit

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from export_onnx import canonical_url, make_hasher, ngram_text, onnx_proba
from phishing_stacking import url_features


def main():
    models = ROOT / "outputs_export"
    meta = json.loads((models / "meta.json").read_text(encoding="utf-8"))
    urls = [
        "https://www.wikipedia.org/", "https://www.google.com/", "https://www.microsoft.com/",
        "https://www.apple.com/", "https://www.amazon.com/", "https://www.github.com/",
        "example.com/path?a=1&b=2", "HTTPS://EXAMPLE.COM/PATH", "https://example.org?one=1",
        "http://localhost:3000/", "http://192.168.1.1/", "http://[2001:db8::1]:8080/x",
        "http://xn--bcher-kva.example/", "https://example.test/đường-dẫn/²",
        "https://example.com:99999/", "https://", "http://exa mple.com/",
    ]
    urls += [
        f"{scheme}://{host}/verify/login"
        for host in ("payment.account-check.example.ru.test", "payment.account-check.example.test:8080")
        for scheme in ("https", "http")
    ]
    rng = random.Random(0)
    alphabet = "abcdefghijklmnopqrstuvwxyz0123456789-._~:/?#[]!$&'()*+,;=%"
    for i in range(396):
        tail = "".join(rng.choice(alphabet) for _ in range(rng.randrange(1, 65)))
        urls.append(f"https://case-{i}.example.test/{tail}" if i % 4 else tail)

    origins = [canonical_url(url) for url in urls]
    features = np.asarray([url_features(url) for url in origins], dtype=np.float32)
    probabilities = {
        name: onnx_proba(str(models / f"{name}.onnx"), features)
        for name in meta["onnx_models"]
    }
    H = make_hasher().transform([ngram_text(url) for url in urls])
    weights = np.fromfile(models / meta["ngram"]["weights_file"], dtype=np.float32)
    probabilities["svm"] = expit(H @ weights.astype(np.float64) + meta["ngram"]["bias"])
    stacked = expit(np.column_stack([probabilities[name] for name in meta["models"]])
                    @ meta["coef"] + meta["intercept"])
    public = [
        {"url": url, "origin": origin, "features": row.tolist(), "p_stack": float(score)}
        for url, origin, row, score in zip(urls, origins, features, stacked, strict=True)
    ]
    fixture = ROOT / "tests/fixtures/feature_parity_cases.json"
    fixture.parent.mkdir(exist_ok=True)
    fixture.write_text(json.dumps(public, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
