import * as ort from "./ort/ort.wasm.min.mjs";
import { PhishEnsemble } from "./ensemble.js";

ort.env.wasm.numThreads = 1;
ort.env.wasm.wasmPaths = new URL("./ort/", import.meta.url).href;

async function modelBytes(name) {
  const response = await fetch(new URL(`./model/${name}`, import.meta.url));
  if (!response.ok) throw new Error(`Cannot load ${name}: HTTP ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
}

let loading;

export async function runPrediction(url) {
  loading ??= PhishEnsemble.load(ort, modelBytes);
  const model = await loading;
  const start = performance.now();
  const result = await model.predict(url);
  return {
    ok: true, ...result, ms: performance.now() - start,
    threshold: model.meta["threshold_fpr_0.1pct"],
  };
}
