// Display the target as text and only continue to HTTP(S) URLs.
const params = new URLSearchParams(location.search);
const target = params.get("url") || "";
const safe = /^https?:\/\//i.test(target);
const p = Math.max(0, Math.min(1, Number(params.get("p")) || 0));
const warningThreshold = Number(params.get("t"));

let host = "";
try { host = new URL(target).hostname; } catch { /* Invalid URL */ }

document.getElementById("host").textContent = host || t("warning_invalid_url");
document.getElementById("url").textContent = target;
document.getElementById("prob").textContent = formatPercent(p, 3);
document.getElementById("bar").style.width = `${p * 100}%`;
document.getElementById("threshold").textContent = warningThreshold > 0 ? formatPercent(warningThreshold, 3) : "—";
if (safe && host) showUrlSignals(target);

function showError(message) {
  const error = document.getElementById("error");
  error.textContent = message;
  error.hidden = false;
}

const leave = document.getElementById("back");
const session = document.getElementById("session");
const go = document.getElementById("go");
if (api.extension.inIncognitoContext) document.getElementById("session-option").hidden = true;
leave.addEventListener("click", async () => {
  leave.disabled = true;
  go.disabled = true;
  try {
    const { id, windowId, index } = await api.tabs.getCurrent();
    // Create the replacement first so the window stays open when this is its only tab.
    await api.tabs.create({ windowId, index: index + 1, url: "about:blank" });
    await api.tabs.remove(id);
  } catch {
    leave.disabled = false;
    go.disabled = false;
    showError(t("warning_leave_error"));
  }
});
session.addEventListener("change", () => {
  go.textContent = session.checked ? t("warning_continue_session") : t("warning_continue_once");
});
go.addEventListener("click", async () => {
  if (!safe) return;
  go.disabled = true;
  leave.disabled = true;
  try {
    const type = session.checked ? "allow-session" : "allow-once";
    const result = await api.runtime.sendMessage({ type, url: target });
    if (!result?.ok) throw new Error("Permission denied");
    location.replace(target);
  } catch {
    go.disabled = false;
    leave.disabled = false;
    showError(t("warning_exception_error"));
  }
});

document.getElementById("copy").addEventListener("click", async (e) => {
  const btn = e.currentTarget;
  try {
    await navigator.clipboard.writeText(target);
    btn.textContent = t("warning_copied");
    setTimeout(() => { btn.textContent = t("warning_copy"); }, 1500);
  } catch {
    btn.textContent = t("warning_copy_error");
  }
});

if (params.has("id")) {
  api.runtime.sendMessage({ type: "warning-opened" }).catch(error => {
    console.warn("PhishGuard: could not confirm warning page", error);
  });
}
