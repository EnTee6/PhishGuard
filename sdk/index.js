import { readFile } from "node:fs/promises";
import * as ort from "onnxruntime-web";
import { PhishEnsemble } from "../extension/ensemble.js";

const modelDirectory = new URL("../outputs_export/", import.meta.url);
let loading;

async function loadDetector() {
  // Match the extension runtime and avoid inheriting Node CLI flags in WASM workers.
  ort.env.wasm.numThreads = 1;
  const model = await PhishEnsemble.load(ort, name => readFile(new URL(name, modelDirectory)));
  const threshold = model.meta["threshold_fpr_0.1pct"];

  return Object.freeze({
    threshold,
    async scan(url) {
      const input = typeof url === "string" ? url.trim() : "";
      const parsed = URL.parse(input);
      if (!parsed || !/^https?:\/\/[^/\\?#\s]/i.test(input) || /[\t\r\n]/.test(input)) {
        throw new TypeError("Expected an absolute HTTP(S) URL.");
      }
      const { p: score, isPhishing } = await model.predict(parsed.href);
      return { score, threshold, isPhishing };
    },
  });
}

export const PhishGuard = Object.freeze({
  load() {
    loading ??= loadDetector().catch(error => {
      loading = undefined;
      throw error;
    });
    return loading;
  },
});
