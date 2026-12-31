// node tests/test_onnx_web.mjs
// Chạy hai mô hình ONNX qua WASM và SVM, đặc trưng, meta learner bằng JS,
// so với xác suất kỳ vọng do Python/onnxruntime sinh ra trong feature_parity_cases.json.
import fs from "fs";
import assert from "node:assert/strict";
import * as ort from "../node_modules/onnxruntime-web/dist/ort.wasm.min.mjs";
import { PhishEnsemble } from "../extension/ensemble.js";

const dir = process.argv[2] || "outputs_export";
ort.env.wasm.numThreads = 1;
ort.env.wasm.wasmPaths = new URL("../node_modules/onnxruntime-web/dist/", import.meta.url).href;

const t0 = performance.now();
const ens = await PhishEnsemble.load(ort, async (n) => fs.readFileSync(`${dir}/${n}`));
console.log(`Nạp mô hình: ${(performance.now() - t0).toFixed(0)} ms`);

const malformedFusion = [
  [{ logit_epsilon: 0.75 }, /Invalid fusion logit epsilon/],
  [{ logit_epsilon: 0 }, /Invalid fusion logit epsilon/],
  [{ logit_epsilon: "0.000001" }, /Invalid fusion logit epsilon/],
  [{ model_version: "2.0.0", logit_epsilon: undefined }, /Invalid fusion logit epsilon/],
  [{ coef: ens.meta.coef.slice(1) }, /Invalid fusion coefficients/],
  [{ coef: [...ens.meta.coef, 0] }, /Invalid fusion coefficients/],
  [{ coef: [null, ...ens.meta.coef.slice(1)] }, /Invalid fusion coefficients/],
  [{ intercept: "0" }, /Invalid fusion coefficients/],
];
for (const [override, pattern] of malformedFusion) {
  await assert.rejects(PhishEnsemble.load(ort, async name => {
    assert.equal(name, "meta.json", "Malformed metadata must be rejected before model files are opened.");
    return Buffer.from(JSON.stringify({ ...ens.meta, ...override }));
  }), pattern);
}

for (const failure of ["missing", "corrupt"]) {
  await assert.rejects(PhishEnsemble.load(ort, async name => {
    if (name === "xgb.onnx") {
      if (failure === "missing") throw new Error("Missing xgb.onnx");
      return new Uint8Array([0xff, 0xff]);
    }
    return fs.readFileSync(`${dir}/${name}`);
  }), failure === "missing" ? /Missing xgb.onnx/ : /model|protobuf|parse|session/i);
}

const casesPath = process.argv[3] || (process.argv[2] ? `${dir}/feature_parity_cases.json` : "tests/fixtures/feature_parity_cases.json");
const cases = JSON.parse(fs.readFileSync(casesPath, "utf8"));
const thr = ens.meta["threshold_fpr_0.1pct"];
assert.ok(cases.length && cases.every(c => Number.isFinite(c.p_stack)));
let maxDiff = 0, flips = 0;
const lat = [];
for (const c of cases) {
  const t = performance.now();
  const r = await ens.predict(c.url);
  lat.push(performance.now() - t);
  maxDiff = Math.max(maxDiff, Math.abs(r.p - c.p_stack));
  if ((r.p >= thr) !== (c.p_stack >= thr)) flips++;
}
lat.sort((a, b) => a - b);
const q = (x) => lat[Math.min(lat.length - 1, Math.floor(x * lat.length))].toFixed(2);
console.log(`Số URL: ${cases.length}`);
console.log(`Sai lệch xác suất stack lớn nhất (JS vs Python): ${maxDiff.toExponential(2)}`);
console.log(`Số URL đổi quyết định tại ngưỡng: ${flips}`);
console.log(`Độ trễ mỗi URL (ms): p50=${q(0.5)} p95=${q(0.95)} p99=${q(0.99)} (Node, 1 luồng)`);
process.exit(maxDiff < 1e-4 && flips === 0 ? 0 : 1);
