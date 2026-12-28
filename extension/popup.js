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

function formatRiskScore(p, threshold) {
  const nearWarning = Math.abs(p - threshold) < 0.001;
  const rounded = (p * 100).toFixed(nearWarning ? 3 : 1);
  const boundary = [0.5, 0.9, threshold].find(limit =>
    p < limit && Number(rounded) >= Number((limit * 100).toFixed(nearWarning ? 3 : 1)));
  return `${boundary === undefined ? "" : "< "}${rounded}%`;
}

function setBar(p, kind) {
  const bar = $("bar");
  bar.style.width = `${Math.max(0, Math.min(1, Number(p) || 0)) * 100}%`;
  bar.className = kind;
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
  $("threshold").textContent = threshold == null ? "--" : `${(threshold * 100).toFixed(3)}%`;
}

function showUnsupported() {
  $("host").textContent = "Trang này không được hỗ trợ";
  $("host").classList.add("placeholder");
  $("host").title = currentUrl;
  setPill("Không hỗ trợ", "muted");
  setVerdict("Chỉ kiểm tra URL http(s)", "muted");
  setScore("--", "muted");
  setBar(0, "muted");
  clearBase();
  $("latency").textContent = "";
  $("message").textContent = "Mở một trang web thông thường rồi bấm lại biểu tượng PhishGuard.";
}

function showError(error) {
  setPill("Lỗi", "muted");
  setVerdict("Không quét được", "muted");
  setScore("--", "muted");
  setBar(0, "muted");
  $("latency").textContent = "";
  clearBase();
  $("message").textContent = `Không thể chấm điểm URL: ${error || "lỗi không xác định"}`;
}

const levels = {
  safe: ["Rủi ro thấp", "Điểm rủi ro thấp", "Luôn kiểm tra tên miền trước khi nhập mật khẩu hoặc thông tin tài chính."],
  caution: ["Cần lưu ý", "Kiểm tra kỹ địa chỉ", "Điểm rủi ro tăng. Hãy xác minh tên miền và nguồn liên kết."],
  suspect: ["Đáng ngờ", "Hạn chế nhập thông tin", "Điểm rủi ro cao dù chưa đạt ngưỡng chuyển trang. Hãy mở trang chính thức từ nguồn tin cậy."],
  danger: ["Rủi ro cao", "Không nhập thông tin", "Điểm đạt ngưỡng cảnh báo. Trang có thể giả mạo để đánh cắp thông tin."],
};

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
      setBar(0, "muted");
      clearBase();
      $("latency").textContent = "";
      $("message").textContent = "Host nội bộ (localhost/private) không bị cảnh báo.";
      return;
    }

    const p = Number(r.p);
    const kind = r.isPhishing ? "danger" : p >= 0.9 ? "suspect" : p >= 0.5 ? "caution" : "safe";
    const [label, verdict, message] = levels[kind];
    setPill(label, kind);
    setVerdict(verdict, kind);
    setScore(formatRiskScore(p, r.threshold), kind);
    setBar(p, kind);
    setBase(r.base, r.threshold);
    $("latency").textContent = Number.isFinite(r.ms) ? `${r.ms.toFixed(1)} ms` : "";
    $("message").textContent = message;
  } catch (e) {
    showError(String(e));
  } finally {
    scanning = false;
    $("rescan").disabled = false;
    $("rescan").textContent = "Quét lại";
  }
}

async function refreshStatus() {
  const { health = "loading", allow = {} } = await chrome.storage.session.get(["health", "allow"]);
  const state = $("enabled").checked ? health : "disabled";
  $("health").textContent = {
    loading: "Đang tải mô hình…", protected: "Đang bảo vệ", degraded: "Không thể kiểm tra URL", disabled: "Đã tắt cảnh báo tự động",
  }[state];
  $("health").className = state;
  $("retry").hidden = health !== "degraded";
  $("revoke").hidden = !Object.keys(allow).length;
}

async function init() {
  const { enabled = true } = await chrome.storage.local.get("enabled");
  $("enabled").checked = enabled;
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "session" && (changes.health || changes.allow)) refreshStatus();
  });
  await refreshStatus();
  $("revoke").addEventListener("click", async () => {
    $("revoke").disabled = true;
    try {
      const result = await chrome.runtime.sendMessage({ type: "revoke-session" });
      if (!result?.ok) throw new Error(result?.error || "Could not revoke session exceptions");
      await refreshStatus();
    } catch (error) {
      $("message").textContent = `Không thể xóa ngoại lệ: ${error}`;
    } finally {
      $("revoke").disabled = false;
    }
  });
  $("retry").addEventListener("click", async () => {
    $("retry").disabled = true;
    try {
      const result = await chrome.runtime.sendMessage({ type: "retry-model" });
      if (result?.ok) await scan();
      else showError(result?.error);
    } catch (error) {
      showError(String(error));
    } finally {
      $("retry").disabled = false;
      await refreshStatus();
    }
  });
  $("enabled").addEventListener("change", async () => {
    await chrome.storage.local.set({ enabled: $("enabled").checked });
    await refreshStatus();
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
