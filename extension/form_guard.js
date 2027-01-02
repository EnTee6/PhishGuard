(() => {
  const api = globalThis.browser ?? globalThis.chrome;
  if (api.extension.inIncognitoContext) return;

  const site = `${location.protocol}//${location.hostname}/*`;
  let enabled = false;
  let notice;
  let scheduled;
  let lastFrameUrl;
  let frameRisk = false;
  const formElements = Object.getOwnPropertyDescriptor(HTMLFormElement.prototype, "elements").get;
  const attribute = (element, name) => element && Element.prototype.getAttribute.call(element, name);

  function formRisk(form, submitter) {
    const method = attribute(submitter, "formmethod") ?? attribute(form, "method") ?? "get";
    if (method.toLowerCase() === "dialog") return null;
    if (!Array.from(formElements.call(form)).some(field => field.type === "password" && !field.matches(":disabled"))) {
      return null;
    }
    try {
      const action = attribute(submitter, "formaction") ?? attribute(form, "action");
      const destination = new URL(action || location.href, document.baseURI);
      if (location.protocol !== "https:" || destination.protocol !== "https:") return "form_guard_insecure";
      if (destination.origin !== location.origin) return "form_guard_cross_origin";
      return null;
    } catch {
      return "form_guard_insecure";
    }
  }

  function showNotice(key) {
    if (!key || !enabled) {
      notice?.remove();
      notice = undefined;
      return;
    }
    const text = `PhishGuard · ${api.i18n.getMessage(key)}`;
    if (notice?.textContent === text && notice.isConnected) return;
    if (!notice?.isConnected) {
      notice = document.createElement("aside");
      notice.className = "phishguard-form-notice";
      notice.setAttribute("role", "status");
      document.documentElement?.append(notice);
    }
    notice.textContent = text;
  }

  function scanForms() {
    const frameUrl = self !== top && lastFrameUrl !== location.href ? location.href : null;
    if (frameUrl) {
      lastFrameUrl = frameUrl;
      frameRisk = false;
    }
    let risk = frameRisk ? "form_guard_frame_risk" : null;
    for (const form of document.forms) {
      const found = formRisk(form);
      if (found === "form_guard_insecure") {
        risk = found;
        break;
      }
      if (found) risk = found;
    }
    showNotice(risk);
    if (frameUrl) {
      api.runtime.sendMessage({ type: "scan-guarded-frame" }).then(result => {
        if (enabled && lastFrameUrl === frameUrl && location.href === frameUrl && result?.highRisk) {
          frameRisk = true;
          scanForms();
        }
      }).catch(() => {});
    }
  }

  const observer = new MutationObserver(() => {
    if (scheduled === undefined) scheduled = setTimeout(() => {
      scheduled = undefined;
      if (enabled) scanForms();
    }, 120);
  });

  function update(sites) {
    const next = Array.isArray(sites) && sites.includes(site);
    if (next === enabled) return;
    enabled = next;
    if (enabled) {
      observer.observe(document, {
        subtree: true, childList: true, attributes: true,
        attributeFilter: ["action", "formaction", "type", "method", "formmethod", "disabled"],
      });
      scanForms();
    } else {
      observer.disconnect();
      lastFrameUrl = undefined;
      frameRisk = false;
      showNotice(null);
    }
  }

  document.addEventListener("submit", event => {
    if (!enabled || !(event.target instanceof HTMLFormElement)) return;
    const risk = formRisk(event.target, event.submitter);
    if (risk === "form_guard_insecure") {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
    if (risk) showNotice(risk);
  }, true);
  self.addEventListener("popstate", () => { if (enabled) scanForms(); });
  self.addEventListener("hashchange", () => { if (enabled) scanForms(); });
  let policyChanged = false;
  api.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes.formGuardSites) {
      policyChanged = true;
      update(changes.formGuardSites.newValue);
    }
  });
  api.storage.local.get("formGuardSites").then(({ formGuardSites }) => {
    if (!policyChanged) update(formGuardSites);
  }).catch(() => {});
})();
