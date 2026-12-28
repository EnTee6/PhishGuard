// offscreen.js - nạp ONNX Runtime Web và 3 mô hình một lần, trả lời yêu cầu suy luận từ background.
import * as ort from "./ort/ort.wasm.min.mjs";
import { PhishEnsemble } from "./ensemble.js";

ort.env.wasm.numThreads = 1;                         // extension page không có cross-origin isolation
ort.env.wasm.wasmPaths = chrome.runtime.getURL("ort/");

async function loadModel() {
  const t0 = performance.now();
  const ens = await PhishEnsemble.load(ort, async (name) => {
    const res = await fetch(chrome.runtime.getURL(`model/${name}`));
    if (!res.ok) throw new Error(`Cannot load ${name}: HTTP ${res.status}`);
    return new Uint8Array(await res.arrayBuffer());
  });
  console.log(`PhishGuard: nạp mô hình ${(performance.now() - t0).toFixed(0)} ms`);
  return ens;
}

let ready;

// Đăng ký listener ngay (đồng bộ) để không bỏ lỡ tin nhắn đến trước khi mô hình nạp xong.
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.target !== "offscreen" || msg.type !== "predict") return;
  (async () => {
    try {
      ready ??= loadModel();
      const ens = await ready;
      const t = performance.now();
      const r = await ens.predict(msg.url);
      sendResponse({
        ok: true, p: r.p, isPhishing: r.isPhishing, ms: performance.now() - t,
        threshold: ens.meta["threshold_fpr_0.1pct"], base: r.base,
      });
    } catch (e) {
      sendResponse({ ok: false, error: String(e) });
    }
  })();
  return true;
});
