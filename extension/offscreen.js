import { runPrediction } from "./model_runtime.js";

// Register synchronously so predictions sent during startup are handled.
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.target !== "offscreen" || msg.type !== "predict") return;
  runPrediction(msg.url).then(sendResponse, error => sendResponse({ ok: false, error: String(error) }));
  return true;
});
