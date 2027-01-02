// Orchestrate navigation and run local inference in an isolated document or worker.

const api = globalThis.browser ?? globalThis.chrome;
const useOffscreen = Boolean(api.offscreen && api.runtime.getContexts);
let workerModel;

const OFFSCREEN_URL = "offscreen.html";
const FIREFOX_NAVIGATION_ABORT = "Error code 2152398850"; // NS_BINDING_ABORTED
const CHECK_BUDGET_MS = 15000;
const FIRST_ATTEMPT_MS = 7000;
const RECOVERY_DELAY_MS = 30000;
const SESSION_EXCEPTION_MS = 30 * 60 * 1000;
const FORM_GUARD_ID = "phishguard-forms";
const privateContext = api.extension?.inIncognitoContext === true;
let creating = null;

// Host nội bộ: không cảnh báo để tránh chặn nhầm trang phát triển.
const LOCAL_HOST = /^(localhost|.*\.localhost|127(\.\d{1,3}){3}|10(\.\d{1,3}){3}|192\.168(\.\d{1,3}){2}|172\.(1[6-9]|2\d|3[01])(\.\d{1,3}){2}|0\.0\.0\.0|\[?::1\]?|.*\.local)$/i;

function isLocalHost(url) {
  try { return LOCAL_HOST.test(new URL(url).hostname); } catch { return false; }
}

async function ensureOffscreen() {
  const existing = await api.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"] });
  if (existing.length) return;
  if (!creating) {
    creating = beforeDeadline(performance.now() + FIRST_ATTEMPT_MS, () => api.offscreen.createDocument({
      url: OFFSCREEN_URL,
      reasons: ["WORKERS"],
      justification: api.i18n.getMessage("offscreen_justification"),
    })).finally(() => { creating = null; });
  }
  await creating;
}

let health = "loading";
let restart = null;
let generation = 0;
let recoverAfter = 0;

class CheckTimeout extends Error {
  constructor() { super("URL check timed out"); }
}

function remainingTime(deadline) {
  const remaining = deadline - performance.now();
  if (remaining <= 0) throw new CheckTimeout();
  return remaining;
}

async function beforeDeadline(deadline, run) {
  const remaining = remainingTime(deadline);
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new CheckTimeout()), remaining);
  });
  try {
    return await Promise.race([run(), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

async function requestPrediction(url, deadline, attemptGeneration) {
  if (useOffscreen) {
    await ensureOffscreen();
  } else {
    workerModel ??= await import("./worker_model.js");
  }
  remainingTime(deadline);
  if (attemptGeneration !== generation) throw new Error("Stale prediction");
  const result = await (useOffscreen
    ? api.runtime.sendMessage({ target: "offscreen", type: "predict", url })
    : workerModel.predict(url));
  if (!result?.ok || !Number.isFinite(result.p) || result.p < 0 || result.p > 1 || typeof result.isPhishing !== "boolean") {
    throw new Error(result?.error || "Invalid prediction");
  }
  return result;
}

// Recreate the whole document so a failed WASM runtime is also discarded.
function restartModel() {
  if (!restart) {
    const started = ++generation;
    const deadline = performance.now() + FIRST_ATTEMPT_MS;
    restart = beforeDeadline(deadline, async () => {
      await setHealth("loading");
      remainingTime(deadline);
      if (!useOffscreen) {
        workerModel?.reset();
      } else if ((await api.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"] })).length) {
        remainingTime(deadline);
        await api.offscreen.closeDocument();
      }
    }).catch(error => {
      reportModelFailure(started).catch(failure => console.warn("PhishGuard: could not report model failure", failure));
      throw error;
    }).finally(() => { restart = null; });
  }
  return restart;
}

async function reportModelFailure(attemptGeneration) {
  if (attemptGeneration !== generation || health === "degraded") return;
  generation++;
  recoverAfter = performance.now() + RECOVERY_DELAY_MS;
  await setHealth("degraded");
}

async function predict(url, deadline = performance.now() + CHECK_BUDGET_MS) {
  if (restart) await beforeDeadline(deadline, () => restart);
  if (health === "degraded" && performance.now() >= recoverAfter) {
    await beforeDeadline(deadline, restartModel);
  }
  if (health === "degraded") throw new Error("Model unavailable");
  let attemptGeneration = generation;
  try {
    let result;
    try {
      const firstDeadline = Math.min(deadline, performance.now() + FIRST_ATTEMPT_MS);
      result = await beforeDeadline(firstDeadline, () => requestPrediction(url, firstDeadline, attemptGeneration));
    } catch (error) {
      if (health === "degraded") throw error;
      if (attemptGeneration === generation) await beforeDeadline(deadline, restartModel);
      else if (restart) await beforeDeadline(deadline, () => restart);
      if (health === "degraded") throw error;
      attemptGeneration = generation;
      result = await beforeDeadline(deadline, () => requestPrediction(url, deadline, attemptGeneration));
    }
    if (attemptGeneration !== generation) throw new Error("Stale prediction");
    await beforeDeadline(deadline, () => setHealth("protected"));
    if (attemptGeneration !== generation) throw new Error("Stale prediction");
    return { ...result, generation: attemptGeneration };
  } catch (error) {
    // Start the health update even when there is no time left to wait for it.
    const failure = reportModelFailure(attemptGeneration)
      .catch(failure => console.warn("PhishGuard: could not report model failure", failure));
    await beforeDeadline(deadline, () => failure).catch(() => {});
    throw error;
  }
}

async function isEnabled() {
  const { enabled = true } = await api.storage.local.get("enabled");
  return enabled;
}

async function setHealth(state) {
  if (health === state) return;
  health = state;
  if (!privateContext) await api.storage.session.set({ health });
  await updateBadge();
}

async function clearBadge(tabId) {
  try {
    await api.action.setBadgeText({ tabId, text: null });
  } catch (error) {
    if (navigation.has(tabId)) console.warn("Cannot reset tab badge", error);
  }
}

async function updateBadge() {
  const enabled = await isEnabled();
  const text = !enabled ? api.i18n.getMessage("badge_off") : health === "degraded" ? "!" : health === "loading" ? "…" : "";
  await api.action.setBadgeText({ text });
  await api.action.setBadgeBackgroundColor({ color: text === "!" ? "#b91c1c" : text ? "#64748b" : "#c2410c" });
  if (!enabled || health === "degraded") {
    const tabs = await api.tabs.query({});
    await Promise.all(tabs.map(tab => clearBadge(tab.id)));
  }
}

// Nạp sẵn mô hình sau khi cài/khởi động để lần điều hướng đầu không phải chờ WASM.
async function warmup(force = false) {
  const t = performance.now();
  try {
    if (force) await restartModel();
    await updateBadge();
    if (!force && !(await isEnabled())) return;
    await predict("https://example.com/");
    if (!privateContext && !Number.isFinite((await api.storage.session.get("warmup_ms")).warmup_ms)) {
      await api.storage.session.set({ warmup_ms: performance.now() - t });
    }
    return { ok: true };
  } catch (e) {
    console.warn("PhishGuard: warmup lỗi", e);
    return { ok: false, error: String(e) };
  }
}

let guardWrites = Promise.resolve();
function updateFormGuardSites(change) {
  const write = guardWrites.then(async () => {
    const { formGuardSites = [] } = await api.storage.local.get("formGuardSites");
    const selected = change(new Set(formGuardSites));
    const granted = await Promise.all([...selected].map(async pattern =>
      await api.permissions.contains({ origins: [pattern] }) ? pattern : null));
    const matches = granted.filter(Boolean).sort();
    const [registered] = await api.scripting.getRegisteredContentScripts({ ids: [FORM_GUARD_ID] });
    if (matches.length) {
      const script = {
        id: FORM_GUARD_ID, matches, allFrames: true, runAt: "document_start",
        js: ["form_guard.js"], css: ["form_guard.css"], persistAcrossSessions: true,
      };
      if (registered) await api.scripting.updateContentScripts([script]);
      else await api.scripting.registerContentScripts([script]);
    } else if (registered) {
      await api.scripting.unregisterContentScripts({ ids: [FORM_GUARD_ID] });
    }
    // Injected scripts listen to this setting so removing a site also stops open pages.
    await api.storage.local.set({ formGuardSites: matches });
    return matches;
  });
  guardWrites = write.catch(() => {});
  return write;
}

function restoreFormGuards() {
  if (!privateContext && api.scripting) {
    updateFormGuardSites(sites => sites).catch(error => console.warn("PhishGuard: form settings unavailable", error));
  }
}

api.runtime.onInstalled.addListener(() => {
  restoreFormGuards();
  return warmup();
});
api.runtime.onStartup.addListener(() => warmup());
api.permissions?.onRemoved?.addListener(({ origins }) => {
  if (origins?.length) restoreFormGuards();
});
api.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.enabled) {
    if (changes.enabled.newValue) warmup(health === "degraded");
    else updateBadge();
  }
});

async function isAllowed(url) {
  if (privateContext) return false;
  const { allow = {} } = await api.storage.session.get("allow");
  return Number.isFinite(allow[url]) && allow[url] > Date.now();
}

let allowWrites = Promise.resolve();
function updateSessionExceptions(change, sendResponse) {
  // Serialize read-modify-write operations and revocations in the service worker.
  const write = allowWrites.then(change);
  allowWrites = write.catch(() => {});
  write.then(
    () => sendResponse({ ok: true }),
    error => sendResponse({ ok: false, error: String(error) }),
  );
  return true;
}

let statisticsWrites = Promise.resolve();
let statisticsEpoch = 0;
function queueStatisticsWrite(change) {
  const write = statisticsWrites.then(change);
  statisticsWrites = write.catch(() => {});
  return write;
}

function startStatisticsCheck(tabId) {
  if (privateContext || !Number.isInteger(tabId) || tabId < 0) return;
  // Capture the profile before inference, even if the tab closes before the result.
  const regular = api.tabs.get(tabId).then(tab => tab.incognito === false, () => false);
  return { epoch: statisticsEpoch, regular };
}

async function recordStatistic(check, event, ms) {
  if (!check || !(await check.regular)) return;
  await queueStatisticsWrite(async () => {
    // A lookup or result that started before reset can finish after the reset write.
    if (check.epoch !== statisticsEpoch) return;
    const { statistics = {} } = await api.storage.local.get("statistics");
    const measured = Number.isFinite(ms) && ms >= 0;
    const timed = event === "check" && measured;
    const timedWarning = event === "warning" && measured;
    await api.storage.local.set({ statistics: {
      checks: (statistics.checks ?? 0) + Number(event === "check"),
      warnings: (statistics.warnings ?? 0) + Number(event === "warning"),
      badges: (statistics.badges ?? 0) + Number(event === "badge"),
      timedChecks: (statistics.timedChecks ?? 0) + Number(timed),
      totalMs: (statistics.totalMs ?? 0) + (timed ? ms : 0),
      automaticAttempts: (statistics.automaticAttempts ?? 0) + Number(event === "attempt"),
      automaticSkipped: (statistics.automaticSkipped ?? 0) + Number(event === "skip"),
      automaticFailures: (statistics.automaticFailures ?? 0) + Number(event === "failure" || event === "timeout"),
      automaticTimeouts: (statistics.automaticTimeouts ?? 0) + Number(event === "timeout"),
      timedWarnings: (statistics.timedWarnings ?? 0) + Number(timedWarning),
      totalWarningMs: (statistics.totalWarningMs ?? 0) + (timedWarning ? ms : 0),
    } });
  }).catch(error => console.warn("PhishGuard: could not record statistics", error));
}

const navigation = new Map();
const once = new Map();
const pendingWarnings = new Map();
const frameBudgets = new Map();

function countWarning(tabId, warning) {
  pendingWarnings.delete(tabId);
  recordStatistic(warning.check, "warning", performance.now() - warning.started);
}

api.tabs.onRemoved.addListener((tabId) => {
  once.delete(tabId);
  frameBudgets.delete(tabId);
  pendingWarnings.delete(tabId);
  navigation.get(tabId)?.finish(false);
  navigation.delete(tabId);
});
api.webNavigation.onCommitted.addListener((d) => {
  if (d.frameId !== 0) return;
  const current = navigation.get(d.tabId);
  if (current?.committed && d.documentId && current.documentId === d.documentId && current.url !== d.url) {
    return; // A same-document URL change has already advanced this document.
  }
  const warning = pendingWarnings.get(d.tabId);
  // A delayed commit from the document that triggered this warning can arrive
  // while the warning opens. A new navigation to the same URL still clears it.
  if (warning?.sourceUrl === d.url &&
      (!d.documentId || !warning.sourceDocumentId || warning.sourceDocumentId === d.documentId)) return;
  if (warning?.url !== d.url) pendingWarnings.delete(d.tabId);
  else if (!warning.failed) countWarning(d.tabId, warning);
  if (current?.url === d.url) {
    current.documentId = d.documentId;
    current.committed = true;
  }
  if (current?.url === d.url && current.oneTimeGrant && once.get(d.tabId) === current.oneTimeGrant) {
    once.delete(d.tabId);
  }
  clearBadge(d.tabId);
  current?.finish(current.url === d.url);
  // HTTPS upgrade/redirect có thể commit URL mới mà không phát onBeforeNavigate lần nữa.
  if (current?.url !== d.url && /^https?:/i.test(d.url)) handleNavigation(d, true);
});
api.webNavigation.onErrorOccurred.addListener((d) => {
  if (d.frameId !== 0) return;
  const firefoxAbort = api.runtime.getBrowserInfo && d.error === FIREFOX_NAVIGATION_ABORT;
  const warning = pendingWarnings.get(d.tabId);
  // Firefox can abort an attempt while moving the warning to the extension
  // process. A later commit to this unique warning URL confirms it opened.
  if (warning?.url === d.url && !firefoxAbort) warning.failed = true;
  const current = navigation.get(d.tabId);
  if (current?.url !== d.url) return;
  // Firefox can deliver the old abort after starting the replacement in another process.
  // Wait for a matching commit or a new destination when the two starts use the same URL.
  if (current.restarted && firefoxAbort) return;
  current.finish(false);
});

async function handleNavigation(d, alreadyCommitted = false) {
  if (d.frameId !== 0) return;
  const started = performance.now();
  const deadline = started + CHECK_BUDGET_MS;
  const warning = pendingWarnings.get(d.tabId);
  // Firefox can abort and restart the same warning page while switching processes.
  if (warning?.url === d.url) warning.failed = false;
  else pendingWarnings.delete(d.tabId);
  const previous = navigation.get(d.tabId);
  if (!alreadyCommitted && api.runtime.getBrowserInfo && previous?.url === d.url &&
      previous.awaitingCommit && started < previous.deadline) {
    // Firefox can announce the replacement process before aborting the old start.
    previous.restarted = true;
    return;
  }
  previous?.finish(false);
  const current = { url: d.url, deadline, awaitingCommit: true, restarted: previous?.url === d.url };
  const committed = new Promise(resolve => {
    current.finish = value => {
      current.awaitingCommit = false;
      resolve(value);
    };
  });
  navigation.set(d.tabId, current);
  if (alreadyCommitted) {
    current.documentId = d.documentId;
    current.committed = true;
    current.finish(true);
  }
  const grant = once.get(d.tabId);
  const allowedOnce = grant?.url === d.url && grant.until > Date.now();
  if (allowedOnce && !alreadyCommitted) {
    // Duplicate start events for the same URL share the grant until it commits.
    current.oneTimeGrant = grant;
  } else {
    once.delete(d.tabId);
  }
  if (!/^https?:/i.test(d.url)) return;
  const check = startStatisticsCheck(d.tabId);
  let checkWrite, attemptWrite;
  try {
    if (!(await beforeDeadline(deadline, isEnabled))) return;
    if (allowedOnce || isLocalHost(d.url) || await beforeDeadline(deadline, () => isAllowed(d.url))) {
      await recordStatistic(check, "skip");
      return;
    }
    if (navigation.get(d.tabId) !== current) return;
    attemptWrite = recordStatistic(check, "attempt");
    const r = await predict(d.url, deadline);
    checkWrite = recordStatistic(check, "check", r.ms);
    if (r.isPhishing || r.p >= 0.9) {
      if (navigation.get(d.tabId) !== current || !(await beforeDeadline(deadline, () => committed))) return;
      if (!(await beforeDeadline(deadline, isEnabled)) || await beforeDeadline(deadline, () => isAllowed(d.url))) return;
      // webNavigation có quyền đọc URL frame; tabs.get không có quyền này khi thiếu tabs/host permission.
      const frame = await beforeDeadline(deadline, () => api.webNavigation.getFrame({ tabId: d.tabId, frameId: 0 }));
      if (navigation.get(d.tabId) !== current || frame?.url !== d.url || r.generation !== generation
          || (frame.documentId && current.documentId && frame.documentId !== current.documentId)) return;
      if (!r.isPhishing) {
        await api.action.setBadgeText({ tabId: d.tabId, text: "?" });
        await recordStatistic(check, "badge");
        return;
      }
      const q = new URLSearchParams({ url: d.url, p: r.p, t: r.threshold, id: crypto.randomUUID() });
      const warning = {
        url: api.runtime.getURL(`warning.html?${q}`), check, started,
        sourceUrl: current.url, sourceDocumentId: current.documentId,
      };
      pendingWarnings.set(d.tabId, warning);
      try {
        await api.tabs.update(d.tabId, { url: warning.url });
      } catch (error) {
        if (pendingWarnings.get(d.tabId) === warning) pendingWarnings.delete(d.tabId);
        throw error;
      }
    }
  } catch (e) {
    console.warn("PhishGuard: lỗi khi kiểm tra", e); // lỗi -> cho phép đi tiếp, không chặn nhầm
    if (navigation.get(d.tabId) === current) {
      await recordStatistic(check, e instanceof CheckTimeout ? "timeout" : "failure");
      if (navigation.get(d.tabId) === current && current.committed && health !== "degraded") {
        await api.action.setBadgeText({ tabId: d.tabId, text: "!" }).catch(() => {});
      }
    }
  } finally {
    await attemptWrite;
    await checkWrite;
  }
}
api.webNavigation.onBeforeNavigate.addListener(d => handleNavigation(d));

function onSameDocumentNavigation(d) {
  if (d.frameId !== 0 || !/^https?:/i.test(d.url)) return;
  const current = navigation.get(d.tabId);
  if (current?.committed && current.url === d.url &&
      (!d.documentId || !current.documentId || current.documentId === d.documentId)) return;
  clearBadge(d.tabId);
  return handleNavigation(d, true);
}
api.webNavigation.onHistoryStateUpdated.addListener(onSameDocumentNavigation);
api.webNavigation.onReferenceFragmentUpdated.addListener(onSameDocumentNavigation);

async function scanGuardedFrame(sender) {
  const tabId = sender.tab?.id;
  if (privateContext || sender.tab?.incognito || !(sender.frameId > 0) ||
      !Number.isInteger(tabId) || !/^https?:\/\//i.test(sender.url)) return false;
  const url = new URL(sender.url);
  const { formGuardSites = [] } = await api.storage.local.get("formGuardSites");
  if (!formGuardSites.includes(`${url.protocol}//${url.hostname}/*`) || isLocalHost(url.href)
      || !(await isEnabled()) || await isAllowed(url.href)) return false;

  const now = performance.now();
  let budget = frameBudgets.get(tabId);
  if (!budget || now >= budget.until) {
    budget = { until: now + 5000, scans: 0 };
    frameBudgets.set(tabId, budget);
  }
  if (budget.scans >= 4) return false;
  budget.scans++;
  const r = await predict(url.href);
  const frame = await api.webNavigation.getFrame({ tabId, frameId: sender.frameId });
  return r.isPhishing && r.generation === generation && frame?.url === url.href &&
    (!frame.documentId || !sender.documentId || sender.documentId === frame.documentId);
}

// Only the warning page for the exact target can grant an exception.
api.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (sender.id !== api.runtime.id) return;

  if (msg?.type === "set-form-guard" && !privateContext && api.scripting &&
      sender.frameId === 0 && sender.url === api.runtime.getURL("dashboard.html")) {
    const pattern = typeof msg.pattern === "string" && /^https?:\/\/[^/?#@*\s]+\/\*$/.test(msg.pattern)
      ? msg.pattern : null;
    if (!pattern || typeof msg.enabled !== "boolean") {
      sendResponse({ ok: false });
      return;
    }
    updateFormGuardSites(sites => {
      if (msg.enabled) sites.add(pattern);
      else sites.delete(pattern);
      return sites;
    }).then(matches => sendResponse({ ok: !msg.enabled || matches.includes(pattern) }), () => sendResponse({ ok: false }));
    return true;
  }

  if (msg?.type === "scan-guarded-frame") {
    scanGuardedFrame(sender).then(highRisk => sendResponse({ highRisk }), () => sendResponse({ highRisk: false }));
    return true;
  }

  if (msg?.type === "warning-opened") {
    const tabId = sender.tab?.id;
    if (sender.frameId !== 0 || !Number.isInteger(tabId)) return;
    const warning = pendingWarnings.get(tabId);
    if (warning && warning.url === sender.url) countWarning(tabId, warning);
    return;
  }

  if (msg?.type === "retry-model") {
    warmup(true).then(sendResponse);
    return true;
  }

  if (msg?.type === "model-status") {
    sendResponse({ health });
    return;
  }

  if (msg?.type === "revoke-session") {
    if (privateContext) {
      sendResponse({ ok: false, error: "session-unavailable-in-incognito" });
      return;
    }
    return updateSessionExceptions(() => api.storage.session.remove("allow"), sendResponse);
  }

  if (msg?.type === "reset-statistics" && !privateContext && sender.url === api.runtime.getURL("dashboard.html")) {
    queueStatisticsWrite(async () => {
      await api.storage.local.remove("statistics");
      statisticsEpoch++;
    }).then(
      () => sendResponse({ ok: true }),
      () => sendResponse({ ok: false }),
    );
    return true;
  }

  if (msg?.type === "scan") {
    (async () => {
      try {
        const parsed = typeof msg.url === "string" && /^https?:\/\//i.test(msg.url)
          ? new URL(msg.url) : null;
        if (!parsed) {
          sendResponse({ ok: false, error: "unsupported" });
          return;
        }
        const check = startStatisticsCheck(msg.tabId);
        const r = await predict(parsed.href);
        await recordStatistic(check, "check", r.ms);
        sendResponse(r);
      } catch (e) {
        sendResponse({ ok: false, error: String(e) });
      }
    })();
    return true;
  }

  if (msg?.type !== "allow-once" && msg?.type !== "allow-session") return;
  if (!sender.tab || sender.frameId !== 0 || !sender.url?.startsWith(api.runtime.getURL("warning.html?"))
      || new URL(sender.url).searchParams.get("url") !== msg.url || !/^https?:\/\//i.test(msg.url)) {
    sendResponse({ ok: false, error: "invalid-target" });
    return;
  }
  if (msg.type === "allow-once") {
    once.set(sender.tab.id, { url: msg.url, until: Date.now() + 10000 });
    sendResponse({ ok: true });
    return;
  }
  if (privateContext) {
    sendResponse({ ok: false, error: "session-unavailable-in-incognito" });
    return;
  }
  return updateSessionExceptions(async () => {
    const { allow = {} } = await api.storage.session.get("allow");
    const now = Date.now();
    const active = Object.fromEntries(Object.entries(allow).filter(([, until]) => Number.isFinite(until) && until > now));
    active[msg.url] = now + SESSION_EXCEPTION_MS;
    await api.storage.session.set({ allow: active });
  }, sendResponse);
});
