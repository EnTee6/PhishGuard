// Protection status, current-tab checks, and automatic warning settings.
const $ = (id) => document.getElementById(id);

let scanning = false;
const privatePopup = api.extension?.inIncognitoContext === true;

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
  const digits = nearWarning ? 3 : 1;
  const rounded = (p * 100).toFixed(digits);
  const roundsToBoundary = [0.5, 0.9, threshold].some(limit =>
    p < limit && Number(rounded) >= Number((limit * 100).toFixed(digits)));
  return `${roundsToBoundary ? "< " : ""}${formatPercent(Number(rounded) / 100, digits)}`;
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
    $(id).textContent = v == null ? "--" : formatPercent(v, 1);
  }
  $("threshold").textContent = threshold == null ? "--" : formatPercent(threshold, 3);
}

function showUnsupported(url = "") {
  $("host").textContent = t("popup_unsupported_host");
  $("host").classList.add("placeholder");
  $("host").title = url;
  setPill(t("popup_unsupported"), "muted");
  setVerdict(t("popup_unsupported_verdict"), "muted");
  setScore("--", "muted");
  setBar(0, "muted");
  clearBase();
  $("latency").textContent = "";
  $("message").textContent = t("popup_unsupported_help");
}

function showError() {
  setPill(t("popup_error"), "muted");
  setVerdict(t("popup_scan_error"), "muted");
  setScore("--", "muted");
  setBar(0, "muted");
  $("latency").textContent = "";
  clearBase();
  $("message").textContent = t("popup_scan_error_help");
}

const levels = {
  safe: [t("risk_safe_label"), t("risk_safe_verdict"), t("risk_safe_help")],
  caution: [t("risk_caution_label"), t("risk_caution_verdict"), t("risk_caution_help")],
  suspect: [t("risk_suspect_label"), t("risk_suspect_verdict"), t("risk_suspect_help")],
  danger: [t("risk_danger_label"), t("risk_danger_verdict"), t("risk_danger_help")],
};

async function scan() {
  if (scanning) return;
  scanning = true;
  $("rescan").disabled = true;
  $("rescan").textContent = t("popup_scanning");
  setPill(t("popup_checking"), "muted");
  $("message").textContent = t("popup_scoring");
  $("signals").hidden = true;
  setVerdict(t("popup_scoring"), "muted");
  setScore("--", "muted");
  setBar(0, "muted");
  clearBase();
  $("latency").textContent = "";

  try {
    const [tab] = await api.tabs.query({ active: true, currentWindow: true });
    if (!/^https?:\/\//i.test(tab?.url)) {
      showUnsupported(tab?.url);
      return;
    }
    const url = tab.url;
    $("host").textContent = new URL(url).hostname;
    $("host").classList.remove("placeholder");
    $("host").title = url;

    const r = await api.runtime.sendMessage({ type: "scan", url, tabId: tab.id });
    const [active] = await api.tabs.query({ active: true, currentWindow: true });
    if (active?.id !== tab.id || active?.url !== url) {
      $("host").textContent = t("popup_reading");
      $("host").title = "";
      setPill(t("popup_tab_changed"), "muted");
      setVerdict(t("popup_tab_changed"), "muted");
      $("message").textContent = t("popup_tab_changed_help");
      return;
    }
    if (!r?.ok) {
      if (r?.error === "unsupported") showUnsupported(url);
      else showError();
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
    $("latency").textContent = Number.isFinite(r.ms) ? `${formatNumber(r.ms, 1)} ms` : "";
    $("message").textContent = message;
    if (kind === "suspect" || kind === "danger") showUrlSignals(url);
  } catch {
    showError();
  } finally {
    scanning = false;
    $("rescan").disabled = false;
    $("rescan").textContent = t("popup_rescan");
    if (privatePopup) await refreshStatus();
  }
}

async function refreshStatus() {
  const { health = "loading", allow = {} } = privatePopup
    ? (await api.runtime.sendMessage({ type: "model-status" }).catch(() => ({ health: "degraded" }))) ?? {}
    : await api.storage.session.get(["health", "allow"]);
  const state = $("enabled").checked ? health : "disabled";
  $("health").textContent = {
    loading: t("popup_loading"), protected: t("popup_protected"), degraded: t("popup_degraded"), disabled: t("popup_disabled"),
  }[state];
  $("health").className = state;
  $("retry").hidden = health !== "degraded";
  $("revoke").hidden = privatePopup || !activeExceptionCount(allow);
}

async function init() {
  $("dashboard-access").hidden = privatePopup;
  const { enabled = true } = await api.storage.local.get("enabled");
  $("enabled").checked = enabled;
  api.storage.onChanged.addListener((changes, area) => {
    if (!privatePopup && area === "session" && (changes.health || changes.allow)) refreshStatus();
  });
  await refreshStatus();
  $("revoke").addEventListener("click", async () => {
    $("revoke").disabled = true;
    try {
      const result = await api.runtime.sendMessage({ type: "revoke-session" });
      if (!result?.ok) throw new Error("Could not revoke session exceptions");
      await refreshStatus();
    } catch {
      $("message").textContent = t("popup_revoke_error");
    } finally {
      $("revoke").disabled = false;
    }
  });
  $("retry").addEventListener("click", async () => {
    $("retry").disabled = true;
    try {
      const result = await api.runtime.sendMessage({ type: "retry-model" });
      if (result?.ok) await scan();
      else showError();
    } catch {
      showError();
    } finally {
      $("retry").disabled = false;
      await refreshStatus();
    }
  });
  $("enabled").addEventListener("change", async () => {
    await api.storage.local.set({ enabled: $("enabled").checked });
    await refreshStatus();
    if ($("enabled").checked) {
      await scan();
    } else {
      $("message").textContent = t("popup_disabled_help");
    }
  });
  $("rescan").addEventListener("click", scan);

  await scan();
}

document.addEventListener("DOMContentLoaded", init);
