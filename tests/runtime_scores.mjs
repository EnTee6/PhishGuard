// Offline bridge for benchmark_runtime.py. Only aggregate reports go to disk.
import fs from "node:fs";
import { canonicalUrl } from "../extension/url_features.js";
import { PhishEnsemble } from "../extension/ensemble.js";

const mode = process.argv[2];
const urls = JSON.parse(fs.readFileSync(0, "utf8"));
if (mode === "normalize") {
  const normalized = urls.map(raw => {
    const url = URL.parse(canonicalUrl(raw));
    return url && ["http:", "https:"].includes(url.protocol) ? [url.href, url.hostname] : null;
  });
  process.stdout.write(JSON.stringify(normalized));
} else {
  if (!["candidate", "default"].includes(mode)) throw new Error("Unknown model");
  const ort = await import("../node_modules/onnxruntime-web/dist/ort.wasm.min.mjs");
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.wasmPaths = new URL("../node_modules/onnxruntime-web/dist/", import.meta.url).href;
  const model = await PhishEnsemble.load(ort, async name => {
    const file = name === "meta.json" && mode === "candidate" ? "v2_meta.json" : name;
    return fs.readFileSync(new URL(`../outputs_export/${file}`, import.meta.url));
  });
  const scores = [];
  for (const url of urls) {
    const prediction = await model.predict(url);
    scores.push(prediction.p);
  }
  process.stdout.write(JSON.stringify(scores));
}
