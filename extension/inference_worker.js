import { runPrediction } from "./model_runtime.js";

self.onmessage = async ({ data: { id, url } }) => {
  try {
    self.postMessage({ id, result: await runPrediction(url) });
  } catch (error) {
    self.postMessage({ id, result: { ok: false, error: String(error) } });
  }
};
