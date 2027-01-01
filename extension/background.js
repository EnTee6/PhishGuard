// Orchestrate navigation and run local inference in an isolated document or worker.

const api = globalThis.browser ?? globalThis.chrome;
const useOffscreen = Boolean(api.offscreen && api.runtime.getContexts);
let workerModel;

const OFFSCREEN_URL = "offscreen.html";
const FIREFOX_NAVIGATION_ABORT = "Error code 2152398850"; // NS_BINDING_ABORTED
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
    creating = api.offscreen.createDocument({
      url: OFFSCREEN_URL,
      reasons: ["WORKERS"],
      justification: api.i18n.getMessage("offscreen_justification"),
    }).finally(() => { creating = null; });
  }
  await creating;
}

let health = "loading";
let restart = null;
let generation = 0;

async function requestPrediction(url) {
  let request;
  if (useOffscreen) {
    await ensureOffscreen();
    request = api.runtime.sendMessage({ target: "offscreen", type: "predict", url });
  } else {
    workerModel ??= await import("./worker_model.js");
    request = workerModel.predict(url);
  }
  let timer;
  try {
    const result = await Promise.race([
      request,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("Inference timeout")), 15000);
      }),
    ]);
    if (!result?.ok || !Number.isFinite(result.p) || result.p < 0 || result.p > 1 || typeof result.isPhishing !== "boolean") {
      throw new Error(result?.error || "Invalid prediction");
    }
    return result;
  } finally {
    clearTimeout(timer);
  }
}

// Recreate the whole document so a failed WASM runtime is also discarded.
function restartModel() {
  if (!restart) {
    const started = ++generation;
    restart = (async () => {
      await setHealth("loading");
      if (!useOffscreen) {
        workerModel?.reset();
      } else if ((await api.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"] })).length) {
        await api.offscreen.closeDocument();
      }
    })().catch(async error => {
      await reportModelFailure(started);
      throw error;
    }).finally(() => { restart = null; });
  }
  return restart;
}

async function reportModelFailure(attemptGeneration) {
  if (attemptGeneration !== generation || health === "degraded") return;
  generation++;
  await setHealth("degraded");
}

async function predict(url) {
  if (restart) await restart;
  if (health === "degraded") throw new Error("Model unavailable");
  let attemptGeneration = generation;
  try {
    let result;
    try {
      result = await requestPrediction(url);
    } catch (error) {
      if (health === "degraded") throw error;
      if (attemptGeneration === generation) await restartModel();
      else if (restart) await restart;
      if (health === "degraded") throw error;
      attemptGeneration = generation;
      result = await requestPrediction(url);
    }
    if (attemptGeneration !== generation) throw new Error("Stale prediction");
    await setHealth("protected");
    if (attemptGeneration !== generation) throw new Error("Stale prediction");
    return { ...result, generation: attemptGeneration };
  } catch (error) {
    await reportModelFailure(attemptGeneration);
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

api.runtime.onInstalled.addListener(() => warmup());
api.runtime.onStartup.addListener(() => warmup());
api.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.enabled) {
    if (changes.enabled.newValue) warmup(health === "degraded");
    else updateBadge();
  }
});

async function isAllowed(url) {
  if (privateContext) return false;
  const { allow = {} } = await api.storage.session.get("allow");
  return Boolean(allow[url]);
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
    const timed = event === "check" && Number.isFinite(ms) && ms >= 0;
    await api.storage.local.set({ statistics: {
      checks: (statistics.checks ?? 0) + Number(event === "check"),
      warnings: (statistics.warnings ?? 0) + Number(event === "warning"),
      badges: (statistics.badges ?? 0) + Number(event === "badge"),
      timedChecks: (statistics.timedChecks ?? 0) + Number(timed),
      totalMs: (statistics.totalMs ?? 0) + (timed ? ms : 0),
    } });
  }).catch(error => console.warn("PhishGuard: could not record statistics", error));
}

const navigation = new Map();
const once = new Map();
const pendingWarnings = new Map();

function countWarning(tabId, warning) {
  pendingWarnings.delete(tabId);
  recordStatistic(warning.check, "warning");
}

api.tabs.onRemoved.addListener((tabId) => {
  once.delete(tabId);
  pendingWarnings.delete(tabId);
  navigation.get(tabId)?.finish(false);
  navigation.delete(tabId);
});
api.webNavigation.onCommitted.addListener((d) => {
  if (d.frameId !== 0) return;
  const warning = pendingWarnings.get(d.tabId);
  // A delayed commit from the document that triggered this warning can arrive
  // while the warning opens. A new navigation to the same URL still clears it.
  if (warning?.sourceUrl === d.url &&
      (!d.documentId || !warning.sourceDocumentId || warning.sourceDocumentId === d.documentId)) return;
  if (warning?.url !== d.url) pendingWarnings.delete(d.tabId);
  else if (!warning.failed) countWarning(d.tabId, warning);
  const current = navigation.get(d.tabId);
  if (current?.url === d.url) current.documentId = d.documentId;
  if (current?.url === d.url && current.oneTimeGrant && once.get(d.tabId) === current.oneTimeGrant) {
    once.delete(d.tabId);
  }
  clearBadge(d.tabId);
  current?.finish(current.url === d.url);
  // HTTPS upgrade/redirect có thể commit URL mới mà không phát onBeforeNavigate lần nữa.
  if (current && current.url !== d.url && /^https?:/i.test(d.url)) handleNavigation(d, true);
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
  const warning = pendingWarnings.get(d.tabId);
  // Firefox can abort and restart the same warning page while switching processes.
  if (warning?.url === d.url) warning.failed = false;
  else pendingWarnings.delete(d.tabId);
  const previous = navigation.get(d.tabId);
  previous?.finish(false);
  const current = { url: d.url, restarted: previous?.url === d.url };
  const committed = new Promise(resolve => { current.finish = resolve; });
  navigation.set(d.tabId, current);
  if (alreadyCommitted) {
    current.documentId = d.documentId;
    current.finish(true);
  }
  const grant = once.get(d.tabId);
  if (grant?.url === d.url && grant.until > Date.now()) {
    // Duplicate start events for the same URL share the grant until it commits.
    if (alreadyCommitted) once.delete(d.tabId);
    else current.oneTimeGrant = grant;
    return;
  }
  once.delete(d.tabId);
  if (!/^https?:/i.test(d.url)) return;
  if (isLocalHost(d.url)) return;
  let checkWrite;
  try {
    if (!(await isEnabled())) return;
    if (await isAllowed(d.url)) return;
    const check = startStatisticsCheck(d.tabId);
    const r = await predict(d.url);
    checkWrite = recordStatistic(check, "check", r.ms);
    if (r.isPhishing || r.p >= 0.9) {
      if (navigation.get(d.tabId) !== current || !(await committed)) return;
      if (!(await isEnabled()) || await isAllowed(d.url)) return;
      // webNavigation có quyền đọc URL frame; tabs.get không có quyền này khi thiếu tabs/host permission.
      const frame = await api.webNavigation.getFrame({ tabId: d.tabId, frameId: 0 });
      if (navigation.get(d.tabId) !== current || frame?.url !== d.url || r.generation !== generation) return;
      if (!r.isPhishing) {
        await api.action.setBadgeText({ tabId: d.tabId, text: "?" });
        await recordStatistic(check, "badge");
        return;
      }
      const q = new URLSearchParams({ url: d.url, p: r.p, t: r.threshold, id: crypto.randomUUID() });
      const warning = {
        url: api.runtime.getURL(`warning.html?${q}`), check,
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
  } finally {
    await checkWrite;
  }
}
api.webNavigation.onBeforeNavigate.addListener(d => handleNavigation(d));

// Only the warning page for the exact target can grant an exception.
api.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (sender.id !== api.runtime.id) return;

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
        if (!/^https?:/i.test(msg.url)) {
          sendResponse({ ok: false, error: "unsupported" });
        } else if (isLocalHost(msg.url)) {
          sendResponse({ ok: true, p: 0, isPhishing: false, local: true, ms: 0, threshold: null, base: {} });
        } else {
          const check = startStatisticsCheck(msg.tabId);
          const r = await predict(msg.url);
          await recordStatistic(check, "check", r.ms);
          sendResponse(r);
        }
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
    allow[msg.url] = Date.now();
    await api.storage.session.set({ allow });
  }, sendResponse);
});
