// background.js - service worker MV3.
// Chỉ điều phối: bắt điều hướng, nhờ offscreen document suy luận (ORT-Web không chạy được trong service worker).

const OFFSCREEN_URL = "offscreen.html";
let creating = null;

// Host nội bộ: không cảnh báo để tránh chặn nhầm trang phát triển.
const LOCAL_HOST = /^(localhost|.*\.localhost|127(\.\d{1,3}){3}|10(\.\d{1,3}){3}|192\.168(\.\d{1,3}){2}|172\.(1[6-9]|2\d|3[01])(\.\d{1,3}){2}|0\.0\.0\.0|\[?::1\]?|.*\.local)$/i;

function isLocalHost(url) {
  try { return LOCAL_HOST.test(new URL(url).hostname); } catch { return false; }
}

async function ensureOffscreen() {
  const existing = await chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"] });
  if (existing.length) return;
  if (!creating) {
    creating = chrome.offscreen.createDocument({
      url: OFFSCREEN_URL,
      reasons: ["WORKERS"],
      justification: "Chạy suy luận mô hình ONNX bằng WebAssembly; service worker không chạy được ONNX Runtime Web.",
    }).finally(() => { creating = null; });
  }
  await creating;
}

async function predict(url) {
  await ensureOffscreen();
  return chrome.runtime.sendMessage({ target: "offscreen", type: "predict", url });
}

async function isEnabled() {
  const { enabled = true } = await chrome.storage.local.get("enabled");
  return enabled;
}

async function updateBadge() {
  const enabled = await isEnabled();
  await chrome.action.setBadgeText({ text: enabled ? "" : "OFF" });
  await chrome.action.setBadgeBackgroundColor({ color: "#64748b" });
}

// Nạp sẵn mô hình sau khi cài/khởi động để lần điều hướng đầu không phải chờ WASM.
async function warmup() {
  const t = performance.now();
  try {
    if (!(await isEnabled())) return;
    await ensureOffscreen();
    await chrome.runtime.sendMessage({ target: "offscreen", type: "predict", url: "https://example.com/" });
    await chrome.storage.session.set({ warmup_ms: performance.now() - t });
  } catch (e) {
    console.warn("PhishGuard: warmup lỗi", e);
  }
}

chrome.runtime.onInstalled.addListener(() => { updateBadge(); warmup(); });
chrome.runtime.onStartup.addListener(() => { updateBadge(); warmup(); });
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.enabled) updateBadge();
});

async function isAllowed(url) {
  const { allow = {} } = await chrome.storage.session.get("allow");
  return Boolean(allow[url]);
}

const navigation = new Map();
chrome.tabs.onRemoved.addListener((tabId) => {
  navigation.get(tabId)?.finish(false);
  navigation.delete(tabId);
});
chrome.webNavigation.onCommitted.addListener((d) => {
  if (d.frameId !== 0) return;
  const current = navigation.get(d.tabId);
  current?.finish(current.url === d.url);
  // HTTPS upgrade/redirect có thể commit URL mới mà không phát onBeforeNavigate lần nữa.
  if (current && current.url !== d.url && /^https?:/i.test(d.url)) handleNavigation(d, true);
});
chrome.webNavigation.onErrorOccurred.addListener((d) => {
  const current = navigation.get(d.tabId);
  if (d.frameId === 0 && current?.url === d.url) current.finish(false);
});

async function handleNavigation(d, alreadyCommitted = false) {
  if (d.frameId !== 0) return;
  navigation.get(d.tabId)?.finish(false);
  const current = { url: d.url };
  const committed = new Promise(resolve => { current.finish = resolve; });
  navigation.set(d.tabId, current);
  if (alreadyCommitted) current.finish(true);
  if (!/^https?:/i.test(d.url)) return;
  if (isLocalHost(d.url)) return;
  try {
    if (!(await isEnabled())) return;
    if (await isAllowed(d.url)) return;
    const r = await predict(d.url);
    if (r && r.ok && r.isPhishing) {
      if (navigation.get(d.tabId) !== current || !(await committed)) return;
      if (!(await isEnabled()) || await isAllowed(d.url)) return;
      // webNavigation có quyền đọc URL frame; tabs.get không có quyền này khi thiếu tabs/host permission.
      const frame = await chrome.webNavigation.getFrame({ tabId: d.tabId, frameId: 0 });
      if (navigation.get(d.tabId) !== current || frame?.url !== d.url) return;
      const q = new URLSearchParams({ url: d.url, p: r.p.toFixed(4), t: (r.threshold ?? 0).toFixed(4) });
      await chrome.tabs.update(d.tabId, { url: chrome.runtime.getURL(`warning.html?${q}`) });
    }
  } catch (e) {
    console.warn("PhishGuard: lỗi khi kiểm tra", e); // lỗi -> cho phép đi tiếp, không chặn nhầm
  }
}
chrome.webNavigation.onBeforeNavigate.addListener(d => handleNavigation(d));

// Popup: quét theo yêu cầu. Người dùng chọn "Tiếp tục": cho phép URL này trong phiên.
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id) return;

  if (msg?.type === "scan") {
    (async () => {
      try {
        if (!/^https?:/i.test(msg.url)) {
          sendResponse({ ok: false, error: "unsupported" });
        } else if (isLocalHost(msg.url)) {
          sendResponse({ ok: true, p: 0, isPhishing: false, local: true, ms: 0, threshold: null, base: {} });
        } else {
          const r = await predict(msg.url);
          sendResponse(r || { ok: false, error: "no-response" });
        }
      } catch (e) {
        sendResponse({ ok: false, error: String(e) });
      }
    })();
    return true;
  }

  if (msg?.type !== "allow-once") return;
  (async () => {
    const { allow = {} } = await chrome.storage.session.get("allow");
    allow[msg.url] = Date.now();
    await chrome.storage.session.set({ allow });
    sendResponse({ ok: true });
  })();
  return true;
});
