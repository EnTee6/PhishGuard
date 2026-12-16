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
document.getElementById("prob").textContent = `${(p * 100).toFixed(1)}%`;
document.getElementById("bar").style.width = `${p * 100}%`;
document.getElementById("threshold").textContent = t > 0 ? `${(t * 100).toFixed(2)}%` : "—";

document.getElementById("back").addEventListener("click", () => {
  if (history.length > 1) history.back();
  else chrome.tabs.update({ url: "chrome://newtab" }).catch(() => {});
});

document.getElementById("go").addEventListener("click", async () => {
  if (!safe) return;
  await chrome.runtime.sendMessage({ type: "allow-once", url: target });
  location.href = target;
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
