const byId = id => document.getElementById(id);
let refreshId = 0;

async function refreshDashboard() {
  const refresh = ++refreshId;
  try {
    const [{ enabled = true, statistics = {} }, { health = "loading", allow = {} }] = await Promise.all([
      api.storage.local.get(["enabled", "statistics"]),
      api.storage.session.get(["health", "allow"]),
    ]);
    if (refresh !== refreshId) return;
    const status = enabled ? health : "disabled";
    byId("health").textContent = {
      loading: t("popup_loading"),
      protected: t("popup_protected"),
      degraded: t("popup_degraded"),
      disabled: t("popup_disabled"),
    }[status];
    byId("health").className = status;
    for (const metric of [
      "checks", "warnings", "badges", "automaticAttempts",
      "automaticSkipped", "automaticFailures", "automaticTimeouts",
    ]) {
      byId(metric).textContent = formatNumber(statistics[metric] ?? 0, 0);
    }
    byId("average").textContent = statistics.timedChecks
      ? `${formatNumber(statistics.totalMs / statistics.timedChecks, 1)} ms` : "—";
    byId("warning-average").textContent = statistics.timedWarnings
      ? `${formatNumber(statistics.totalWarningMs / statistics.timedWarnings, 1)} ms` : "—";
    byId("exceptions").textContent = formatNumber(activeExceptionCount(allow), 0);
    byId("reset").disabled = !Object.values(statistics).some(value => value > 0);
  } catch {
    if (refresh === refreshId) byId("dashboard-message").textContent = t("dashboard_read_error");
  }
}

async function clearStatistics() {
  if (!window.confirm(t("dashboard_reset_confirm"))) return;
  byId("reset").disabled = true;
  try {
    const result = await api.runtime.sendMessage({ type: "reset-statistics" });
    if (!result?.ok) throw new Error("Could not reset statistics");
    byId("dashboard-message").textContent = t("dashboard_reset_done");
  } catch {
    byId("dashboard-message").textContent = t("dashboard_reset_error");
  } finally {
    await refreshDashboard();
  }
}

if (api.extension.inIncognitoContext) {
  byId("dashboard-private").hidden = false;
  byId("health").hidden = true;
} else {
  byId("dashboard-content").hidden = false;
  api.storage.onChanged.addListener((changes, area) => {
    if ((area === "local" && (changes.statistics || changes.enabled)) ||
        (area === "session" && (changes.health || changes.allow))) refreshDashboard();
  });
  byId("reset").addEventListener("click", clearStatistics);
  fetch(api.runtime.getURL("model/info.json"))
    .then(response => response.json())
    .then(({ id }) => { if (typeof id === "string") byId("model").textContent = id; })
    .catch(() => {}); // The model ID is optional if this build did not generate it.
  refreshDashboard();
  import("./protection_settings.js").then(({ initProtectionSettings }) => initProtectionSettings(api));
}
