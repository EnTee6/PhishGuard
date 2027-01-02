// node tests/probe_popular.mjs - chấm điểm vài domain phổ biến để phát hiện chặn nhầm
import fs from "fs";
import * as ort from "../node_modules/onnxruntime-web/dist/ort.wasm.min.mjs";
import { PhishEnsemble } from "../extension/ensemble.js";
ort.env.wasm.numThreads = 1;
ort.env.wasm.wasmPaths = new URL("../node_modules/onnxruntime-web/dist/", import.meta.url).href;
const modelDir = process.env.PHISHGUARD_MODEL_DIR || "outputs_export";
const ens = await PhishEnsemble.load(ort, async (n) => fs.readFileSync(`${modelDir}/${n}`));
const list = process.argv.slice(2).length ? process.argv.slice(2) : fs.readFileSync("tests/popular_domains.txt", "utf8").split(/\s+/).filter(Boolean);
let flagged = 0;
if (!list.length) throw new Error("Empty popular domain list");
for (const d of list) {
  const r = await ens.predict(`https://${d}/`);
  if (r.isPhishing) { flagged++; console.log(`CHẶN  p=${r.p.toFixed(3)}  ${d}`); }
}
console.log(`Bị chặn ${flagged}/${list.length}`);
if (flagged > 0) process.exitCode = 1;
