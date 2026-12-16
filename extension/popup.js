// popup.js - trạng thái bảo vệ, quét tab hiện tại và bật/tắt tự động cảnh báo.
const $ = (id) => document.getElementById(id);
const pct = (v) => `${(Number(v) * 100).toFixed(1)}%`;

let currentUrl = "";
let scanning = false;

function setPill(text, kind) {
  const el = $("pill");
  el.textContent = text;
  el.className = `pill ${kind}`;
}

function setVerdict(text, kind) {
  const el = $("verdict");
  el.textContent = text;
  el.className = `verdict ${kind}`;
}

function setScore(text, kind) {
  const el = $("score");
  el.textContent = text;
  el.className = `score ${kind}`;
}

function setBar(p, safe) {
  const bar = $("bar");
  bar.style.width = `${Math.max(0, Math.min(1, Number(p) || 0)) * 100}%`;
  bar.className = safe ? "safe" : "";
}

function clearBase() {
  for (const id of ["xgb", "rf", "svm"]) $(id).textContent = "--";
  $("threshold").textContent = "--";
}

function setBase(base, threshold) {
  for (const id of ["xgb", "rf", "svm"]) {
    const v = base?.[id];
    $(id).textContent = v == null ? "--" : pct(v);
  }
  $("threshold").textContent = threshold == null ? "--" : pct(threshold);
}

function showUnsupported() {
  $("host").textContent = "Trang này không được hỗ trợ";
  $("host").classList.add("placeholder");
  $("host").title = currentUrl;
  setPill("Không hỗ trợ", "muted");
  setVerdict("Chỉ kiểm tra URL http(s)", "muted");
  setScore("--", "muted");
  setBar(0, true);
  clearBase();
  $("latency").textContent = "";
  $("message").textContent = "Mở một trang web thông thường rồi bấm lại biểu tượng PhishGuard.";
}

function showError(error) {
  setPill("Lỗi", "muted");
  setVerdict("Không quét được", "muted");
  setScore("--", "muted");
  setBar(0, true);
  clearBase();
  $("message").textContent = `Không thể chấm điểm URL: ${error || "lỗi không xác định"}`;
}

async function scan() {
  if (scanning || !/^https?:/i.test(currentUrl)) return;
  scanning = true;
  $("rescan").disabled = true;
  $("rescan").textContent = "Đang quét…";
  setPill("Đang kiểm tra", "muted");
  $("message").textContent = "Đang chấm điểm URL...";

  try {
    const r = await chrome.runtime.sendMessage({ type: "scan", url: currentUrl });
    if (!r?.ok) {
      if (r?.error === "unsupported") showUnsupported();
      else showError(r?.error);
      return;
    }
    if (r.local) {
      setPill("Miễn kiểm tra", "muted");
      setVerdict("Trang nội bộ", "muted");
      setScore("—", "muted");
      setBar(0, true);
      clearBase();
      $("latency").textContent = "";
      $("message").textContent = "Host nội bộ (localhost/private) không bị cảnh báo.";
      return;
    }

    const p = Number(r.p);
    const danger = Boolean(r.isPhishing);
    setPill(danger ? "Có dấu hiệu phishing" : "Có vẻ an toàn", danger ? "danger" : "safe");
    setVerdict(danger ? "Không nhập thông tin trên trang này" : "Chưa thấy dấu hiệu phishing", danger ? "danger" : "safe");
    setScore(pct(p), danger ? "danger" : "safe");
    setBar(p, !danger);
    setBase(r.base, r.threshold);
    $("latency").textContent = Number.isFinite(r.ms) ? `${r.ms.toFixed(1)} ms` : "";
    $("message").textContent = danger
      ? "Điểm vượt ngưỡng cảnh báo. Trang có thể giả mạo để đánh cắp thông tin."
      : "Đây là dự đoán từ URL; vẫn kiểm tra kỹ trước khi nhập mật khẩu hoặc thông tin tài chính.";
  } catch (e) {
    showError(String(e));
  } finally {
    scanning = false;
    $("rescan").disabled = false;
    $("rescan").textContent = "Quét lại";
  }
}

async function init() {
  const { enabled = true } = await chrome.storage.local.get("enabled");
  $("enabled").checked = enabled;
  $("enabled").addEventListener("change", async () => {
    await chrome.storage.local.set({ enabled: $("enabled").checked });
    if ($("enabled").checked) {
      await scan();
    } else {
      $("message").textContent = "Tự động cảnh báo đã tắt. Bật lại để kiểm tra mỗi lần điều hướng.";
    }
  });
  $("rescan").addEventListener("click", scan);

  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    currentUrl = tab?.url || "";
  } catch {
    currentUrl = "";
  }
  if (!/^https?:/i.test(currentUrl)) {
    showUnsupported();
    return;
  }
  $("host").textContent = new URL(currentUrl).hostname;
  $("host").title = currentUrl;
  await scan();
}

document.addEventListener("DOMContentLoaded", init);
