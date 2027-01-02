const RULE_ID = 1;
const MAX_BLOCKED_HOSTS = 256;

export function blockedHostname(input) {
  const text = input.trim();
  if (!text || /[\s/:@?#\\*%]/.test(text)) throw new TypeError("Expected a hostname");
  const host = new URL(`https://${text}/`).hostname.replace(/\.$/, "");
  const labels = host.split(".");
  if (host.length > 253 || labels.length < 2 ||
      labels.some(label => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) {
    throw new TypeError("Expected a hostname");
  }
  return host;
}

export function guardSitePattern(input) {
  const text = input.trim();
  const parsed = new URL(text);
  if (!/^https?:\/\//i.test(text) || parsed.username || parsed.password || parsed.hostname.includes("*")) {
    throw new TypeError("Expected a website address");
  }
  return `${parsed.protocol}//${parsed.hostname}/*`;
}

export function blockRule(hosts) {
  return {
    id: RULE_ID,
    priority: 1,
    action: { type: "block" },
    condition: {
      requestDomains: hosts,
      resourceTypes: ["main_frame", "sub_frame"],
    },
  };
}

export function initProtectionSettings(api) {
  const byId = id => document.getElementById(id);
  const t = key => api.i18n.getMessage(key);
  const status = byId("protection-settings-status");

  async function getBlockedHosts() {
    const rules = await api.declarativeNetRequest?.getDynamicRules() ?? [];
    return rules.find(rule => rule.id === RULE_ID)?.condition.requestDomains ?? [];
  }

  async function changeBlockedHost(host, add) {
    await navigator.locks.request("phishguard-blocklist", async () => {
      const hosts = new Set(await getBlockedHosts());
      if (add) hosts.add(host);
      else hosts.delete(host);
      if (hosts.size > MAX_BLOCKED_HOSTS) throw new Error("Blocklist is full");
      await api.declarativeNetRequest.updateDynamicRules({
        removeRuleIds: [RULE_ID],
        addRules: hosts.size ? [blockRule([...hosts].sort())] : [],
      });
    });
  }

  async function changeGuardSite(pattern, enabled) {
    const response = await api.runtime.sendMessage({ type: "set-form-guard", pattern, enabled });
    if (!response?.ok) throw new Error("Could not update form protection");
  }

  async function runChange(change) {
    try {
      await change();
      await refresh();
      status.textContent = t("protection_saved");
    } catch {
      status.textContent = t("protection_error");
    }
  }

  function renderList(id, values, remove) {
    const entries = values.map(value => {
      const entry = document.createElement("li");
      entry.append(value);
      const button = document.createElement("button");
      button.type = "button";
      button.className = "btn";
      button.textContent = t("protection_remove");
      button.addEventListener("click", () => runChange(() => remove(value)));
      entry.append(button);
      return entry;
    });
    byId(id).replaceChildren(...entries);
  }

  async function refresh() {
    const [hosts, { formGuardSites = [] }] = await Promise.all([
      getBlockedHosts(), api.storage.local.get("formGuardSites"),
    ]);
    renderList("blocklist-items", hosts, host => changeBlockedHost(host, false));
    renderList("form-guard-sites", formGuardSites, pattern => changeGuardSite(pattern, false));
  }

  byId("blocklist-form").addEventListener("submit", event => {
    event.preventDefault();
    const field = byId("blocked-host");
    runChange(async () => {
      const host = blockedHostname(field.value);
      await changeBlockedHost(host, true);
      field.value = "";
    });
  });
  byId("form-guard-form").addEventListener("submit", event => {
    event.preventDefault();
    const field = byId("form-guard-site");
    runChange(async () => {
      const pattern = guardSitePattern(field.value);
      if (!await api.permissions.request({ origins: [pattern] })) {
        throw new Error("Site permission denied");
      }
      await changeGuardSite(pattern, true);
      field.value = "";
    });
  });
  refresh().catch(() => { status.textContent = t("protection_error"); });
  api.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes.formGuardSites) refresh().catch(() => {});
  });
}
