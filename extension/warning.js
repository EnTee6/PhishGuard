// URL đích chỉ được hiển thị bằng textContent và chỉ điều hướng khi là http(s).
const params = new URLSearchParams(location.search);
const target = params.get("url") || "";
const safe = /^https?:\/\//i.test(target);
const p = Math.max(0, Math.min(1, Number(params.get("p")) || 0));
const t = Number(params.get("t"));

let host = "";
try { host = new URL(target).hostname; } catch { /* URL lỗi */ }

document.getElementById("host").textContent = host || "URL không hợp lệ";
document.getElementById("url").textContent = target;
document.getElementById("prob").textContent = `${(p * 100).toFixed(3)}%`;
document.getElementById("bar").style.width = `${p * 100}%`;
document.getElementById("threshold").textContent = t > 0 ? `${(t * 100).toFixed(3)}%` : "—";

function showError(message) {
  const error = document.getElementById("error");
  error.textContent = message;
  error.hidden = false;
}

const leave = document.getElementById("back");
const session = document.getElementById("session");
const go = document.getElementById("go");
leave.addEventListener("click", async () => {
  leave.disabled = true;
  go.disabled = true;
  try {
    const { id, windowId, index } = await chrome.tabs.getCurrent();
    // Create the replacement first so the window stays open when this is its only tab.
    await chrome.tabs.create({ windowId, index: index + 1, url: "about:blank" });
    await chrome.tabs.remove(id);
  } catch {
    leave.disabled = false;
    go.disabled = false;
    showError("Không thể rời trang tự động. Hãy đóng tab cảnh báo.");
  }
});
session.addEventListener("change", () => {
  go.textContent = session.checked ? "Tiếp tục trong phiên" : "Tiếp tục một lần";
});
go.addEventListener("click", async () => {
  if (!safe) return;
  go.disabled = true;
  leave.disabled = true;
  try {
    const type = session.checked ? "allow-session" : "allow-once";
    const result = await chrome.runtime.sendMessage({ type, url: target });
    if (!result?.ok) throw new Error("Permission denied");
    location.replace(target);
  } catch {
    go.disabled = false;
    leave.disabled = false;
    showError("Không thể cấp ngoại lệ cho URL này. Hãy thử lại.");
  }
});

document.getElementById("copy").addEventListener("click", async (e) => {
  const btn = e.currentTarget;
  try {
    await navigator.clipboard.writeText(target);
    btn.textContent = "Đã sao chép";
    setTimeout(() => { btn.textContent = "Sao chép URL"; }, 1500);
  } catch {
    btn.textContent = "Không sao chép được";
  }
});
