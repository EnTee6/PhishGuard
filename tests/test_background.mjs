// node --test tests/test_background.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import fs from 'node:fs';
import vm from 'node:vm';

function setup({ incognito = false, firefox = false } = {}) {
  let navigate, remove, commit, navigationError, message, installed, enabled = true;
  const session = { allow: {} }, settings = {}, badges = new Map(), privateTabs = new Set();
  const frames = new Map(), pending = new Map(), updates = [];
  const event = { addListener() {} };
  const chrome = {
    extension: { inIncognitoContext: incognito },
    i18n: { getMessage: key => key },
    runtime: {
      id: 'test', getURL: p => `chrome-extension://test/${p}`,
      ...(firefox ? { getBrowserInfo: async () => ({ name: 'Firefox' }) } : {}),
      getContexts: async () => [{}],
      sendMessage: ({ url }) => new Promise(resolve => pending.set(url, resolve)),
      onInstalled: { addListener(fn) { installed = fn; } }, onStartup: event,
      onMessage: { addListener(fn) { message = fn; } },
    },
    storage: {
      local: {
        get: async () => ({ enabled, ...structuredClone(settings) }),
        set: async values => Object.assign(settings, structuredClone(values)),
        remove: async key => { delete settings[key]; },
      },
      session: {
        get: async () => structuredClone(session),
        set: async values => Object.assign(session, structuredClone(values)),
        remove: async key => { delete session[key]; },
      }, onChanged: event,
    },
    action: {
      setBadgeText: async ({ tabId, text }) => badges.set(tabId, text),
      setBadgeBackgroundColor: async () => {},
    },
    offscreen: { closeDocument: async () => {} },
    tabs: {
      get: async id => ({ incognito: privateTabs.has(id) }),
      query: async () => [...frames.keys()].map(id => ({ id })),
      onRemoved: { addListener(fn) { remove = fn; } },
      update: async (id, opts) => updates.push([id, opts.url]),
    },
    webNavigation: {
      onBeforeNavigate: { addListener(fn) { navigate = fn; } },
      onCommitted: { addListener(fn) { commit = fn; } },
      onErrorOccurred: { addListener(fn) { navigationError = fn; } },
      getFrame: async ({ tabId }) => frames.get(tabId),
    },
  };
  vm.runInNewContext(fs.readFileSync(new URL('../extension/background.js', import.meta.url), 'utf8'),
    { chrome, console: { warn() {} }, crypto: webcrypto, URL, URLSearchParams, performance, setTimeout, clearTimeout });
  return {
    pending, updates, frames, chrome, badges, session, settings, installed, privateTabs,
    send(msg, tabId = 1, target = msg.url, page = "warning.html?url=" + encodeURIComponent(target)) {
      const url = chrome.runtime.getURL(page);
      return new Promise(resolve => message(msg, { id: 'test', tab: { id: tabId }, url, frameId: 0 }, resolve));
    },
    warningOpened(url, tabId = 1, frameId = 0) {
      message({ type: 'warning-opened' }, { id: 'test', tab: { id: tabId }, url, frameId }, () => {});
    },
    setEnabled(v) { enabled = v; },
    start(url, tabId = 1, committed = true, documentId) {
      frames.set(tabId, { url });
      const result = navigate({ tabId, frameId: 0, url });
      if (committed) commit({ tabId, frameId: 0, url, documentId });
      return result;
    },
    commit(url, tabId = 1, documentId) {
      frames.set(tabId, { url });
      commit({ tabId, frameId: 0, url, documentId });
    },
    error(tabId = 1, url = frames.get(tabId)?.url, error) {
      navigationError({ tabId, frameId: 0, url, error });
    },
    close(tabId = 1) { frames.delete(tabId); remove(tabId); },
    resolve(url, phishing = true) { pending.get(url)({ ok: true, isPhishing: phishing, p: .999, threshold: .99 }); },
  };
}
const A = 'https://suspect.example/login', B = 'https://safe.example/';
async function waitPending(s, url) {
  for (let i = 0; i < 20 && !s.pending.has(url); i++) await Promise.resolve();
  assert.ok(s.pending.has(url), 'inference started');
}

test('current prediction redirects matching tab', async () => {
  const s = setup(), done = s.start(A);
  await waitPending(s, A); s.resolve(A); await done;
  assert.equal(s.updates.length, 1);
  assert.equal(new URL(s.updates[0][1]).searchParams.get('url'), A);
});

for (const next of [B, 'http://localhost:3000/', 'about:blank', A]) {
  test(`new navigation invalidates pending prediction: ${next}`, async () => {
    const s = setup(), first = s.start(A);
    await waitPending(s, A);
    const resolveOld = s.pending.get(A), second = s.start(next);
    if (next.startsWith('https:')) {
      // Wait for second inference, including same-URL reload.
      for (let i = 0; i < 20 && (next === A ? s.pending.get(A) === resolveOld : !s.pending.has(next)); i++) await Promise.resolve();
      s.resolve(next, false);
    }
    await second;
    resolveOld({ ok: true, isPhishing: true, p: .999, threshold: .99 });
    await first;
    assert.equal(s.updates.length, 0);
  });
}

for (const state of ['disabled', 'allowed', 'closed', 'frame-changed']) {
  test(`discard prediction when ${state}`, async () => {
    const s = setup(), done = s.start(A);
    await waitPending(s, A);
    if (state === 'disabled') s.setEnabled(false);
    if (state === 'allowed') s.session.allow[A] = Date.now();
    if (state === 'closed') s.close();
    if (state === 'frame-changed') s.frames.set(1, { url: B });
    s.resolve(A); await done;
    assert.equal(s.updates.length, 0);
  });
}

test('fast prediction waits for matching navigation commit', async () => {
  const s = setup(), done = s.start(A, 1, false);
  await waitPending(s, A); s.resolve(A);
  await Promise.resolve(); await Promise.resolve();
  assert.equal(s.updates.length, 0);
  s.commit(A); await done;
  assert.equal(s.updates.length, 1);
});

test('redirect commits different URL and scores final URL', async () => {
  const s = setup(), first = s.start(A, 1, false);
  await waitPending(s, A);
  s.commit(B);
  await waitPending(s, B);
  s.resolve(A); await first;
  assert.equal(s.updates.length, 0);
  s.resolve(B);
  for (let i = 0; i < 30 && !s.updates.length; i++) await Promise.resolve();
  assert.equal(s.updates.length, 1);
  assert.equal(new URL(s.updates[0][1]).searchParams.get('url'), B);
});

test('failed navigation cancels pending warning', async () => {
  const s = setup(), done = s.start(A, 1, false);
  await waitPending(s, A); s.error(); s.resolve(A); await done;
  assert.equal(s.updates.length, 0);
});

for (const [error, commits, count] of [
  ['Error code 2152398850', true, 1],
  ['Error code 2152398850', false, 0],
  ['Error code 2152398878', true, 0],
]) {
  test(`Firefox warnings after duplicate navigation and ${error}, commit=${commits}`, async () => {
    const s = setup({ firefox: true });
    s.chrome.runtime.sendMessage = async () => ({ ok: true, isPhishing: true, p: .999, threshold: .993, ms: 3 });
    const first = s.start(A, 1, false);
    const second = s.start(A, 1, false);
    s.error(1, A, error);
    if (commits) s.commit(A);
    else s.close();
    await Promise.all([first, second]);
    assert.equal(s.updates.length, count);
  });
}

test('missing tab/frame is handled without redirect', async () => {
  const s = setup(), done = s.start(A);
  await waitPending(s, A); s.frames.delete(1); s.resolve(A); await done;
  assert.equal(s.updates.length, 0);
});

test('once applies only to the next navigation in the requesting tab', async () => {
  const s = setup();
  assert.equal((await s.send({ type: 'allow-once', url: A }, 1, B)).ok, false);
  assert.equal((await s.send({ type: 'allow-once', url: A })).ok, true);
  const other = s.start(A, 2);
  await waitPending(s, A); s.resolve(A); await other;
  assert.equal(s.updates[0][0], 2);
  s.pending.clear();
  await s.start(A);
  assert.equal(s.pending.size, 0);
  const again = s.start(A);
  await waitPending(s, A); s.resolve(A); await again;
  assert.equal(s.updates[1][0], 1);
});

test('duplicate navigation starts share the same one-time grant until commit', async () => {
  const s = setup();
  assert.equal((await s.send({ type: 'allow-once', url: A })).ok, true);
  const first = s.start(A, 1, false);
  const duplicate = s.start(A, 1, false);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(s.pending.size, 0);
  s.commit(A);
  await Promise.all([first, duplicate]);

  const reload = s.start(A);
  await waitPending(s, A);
  s.resolve(A);
  await reload;
  assert.equal(s.updates.length, 1);
});

test('another destination consumes the pending one-time exception', async () => {
  const s = setup();
  await s.send({ type: 'allow-once', url: A });
  await s.start('about:blank');
  const done = s.start(A);
  await waitPending(s, A); s.resolve(A); await done;
  assert.equal(s.updates.length, 1);
});

test('a session grant applies across tabs to the exact URL only', async () => {
  const s = setup();
  await s.send({ type: 'allow-session', url: A });
  await s.start(A, 2);
  assert.equal(s.pending.size, 0);
  const done = s.start(B, 2);
  await waitPending(s, B); s.resolve(B); await done;
  assert.equal(s.updates.length, 1);
});

test('concurrent session grants from two tabs preserve both URLs', async () => {
  const s = setup();
  const replies = await Promise.all([
    s.send({ type: 'allow-session', url: A }, 1),
    s.send({ type: 'allow-session', url: B }, 2),
  ]);
  assert.ok(replies.every(reply => reply.ok));
  assert.deepEqual(Object.keys(s.session.allow).sort(), [A, B].sort());
});

test('revocation waits for a pending grant and removes it along with older exceptions', async () => {
  const s = setup();
  s.session.allow[A] = Date.now();
  const get = s.chrome.storage.session.get;
  let releaseRead, entered;
  const reading = new Promise(resolve => { entered = resolve; });
  s.chrome.storage.session.get = async (...args) => {
    const snapshot = await get(...args);
    entered();
    await new Promise(resolve => { releaseRead = resolve; });
    return snapshot;
  };
  const grant = s.send({ type: 'allow-session', url: B });
  await reading;
  const revoke = s.send({ type: 'revoke-session' });
  releaseRead();
  assert.ok((await grant).ok);
  assert.ok((await revoke).ok);
  assert.equal(s.session.allow, undefined);
});

test('a failed session write does not stop later changes', async () => {
  const s = setup();
  s.chrome.storage.session.set = async () => { throw new Error('Storage unavailable'); };
  assert.equal((await s.send({ type: 'allow-session', url: A })).ok, false);
  assert.ok((await s.send({ type: 'revoke-session' })).ok);
  assert.equal(s.session.allow, undefined);
});

test('suspicious badge requires a matching commit and clears on next navigation', async () => {
  const s = setup(), done = s.start(A, 1, false);
  await waitPending(s, A);
  s.pending.get(A)({ ok: true, isPhishing: false, p: .9 });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(s.badges.has(1), false);
  s.commit(A); await done;
  assert.equal(s.badges.get(1), '?');
  assert.equal(s.updates.length, 0);
  await s.start('http://localhost/');
  assert.equal(s.badges.get(1), null);
});

test('warmup retries once, reports a persistent error and supports manual recovery', async () => {
  const s = setup();
  let attempts = 0, resets = 0;
  s.chrome.offscreen.closeDocument = async () => { resets++; };
  s.chrome.runtime.sendMessage = async () => { attempts++; return { ok: false, error: 'missing ONNX' }; };
  await s.installed();
  assert.equal(attempts, 2);
  assert.equal(resets, 1);
  assert.equal(s.session.health, 'degraded');
  assert.equal(s.session.warmup_ms, undefined);
  assert.equal(s.badges.get(undefined), '!');
  await s.start(A);
  assert.equal(attempts, 2);
  assert.equal(s.updates.length, 0);
  s.chrome.runtime.sendMessage = async () => ({ ok: true, p: .1, isPhishing: false });
  assert.equal((await s.send({ type: 'retry-model' })).ok, true);
  assert.equal(resets, 2);
  assert.equal(s.session.health, 'protected');
  assert.ok(Number.isFinite(s.session.warmup_ms));
  assert.equal(s.badges.get(undefined), '');
});

test('transient offscreen transport failure recovers and still warns', async () => {
  const s = setup();
  let attempts = 0;
  s.chrome.runtime.sendMessage = async () => {
    if (!attempts++) throw new Error('No receiver');
    return { ok: true, p: .999, isPhishing: true, threshold: .993 };
  };
  await s.start(A);
  assert.equal(attempts, 2);
  assert.equal(s.session.health, 'protected');
  assert.equal(s.updates.length, 1);
});

test('delayed success cannot restore protection after a replacement model fails', async () => {
  const s = setup();
  const stale = s.start(A, 1);
  await waitPending(s, A);
  let attempts = 0;
  s.chrome.runtime.sendMessage = async () => {
    attempts++;
    return { ok: false, error: 'Missing ONNX' };
  };
  await s.start(B, 2);
  assert.equal(attempts, 2);
  assert.equal(s.session.health, 'degraded');
  s.resolve(A);
  await stale;
  assert.equal(s.session.health, 'degraded');
  assert.equal(s.badges.get(undefined), '!');
  assert.equal(s.updates.length, 0);
});

test('a delayed old retry cannot mark a manually recovered model as degraded', async () => {
  const s = setup();
  let requests = 0, releaseRetry;
  s.chrome.runtime.sendMessage = async ({ url }) => {
    if (url !== A) return { ok: true, p: .1, isPhishing: false };
    if (++requests === 1) return { ok: false, error: 'Cannot load ONNX' };
    return new Promise(resolve => { releaseRetry = resolve; });
  };
  const stale = s.start(A);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(requests, 2);
  assert.ok((await s.send({ type: 'retry-model' })).ok);
  releaseRetry({ ok: false, error: 'Old failure' });
  await stale;
  assert.equal(s.session.health, 'protected');
  assert.equal(s.badges.get(undefined), '');
});

test('a stale navigation cannot replace the degraded badge with a risk badge', async () => {
  const s = setup();
  let releaseFrame, entered;
  const reading = new Promise(resolve => { entered = resolve; });
  s.chrome.webNavigation.getFrame = async () => {
    entered();
    return new Promise(resolve => { releaseFrame = resolve; });
  };
  const stale = s.start(A);
  await waitPending(s, A);
  s.pending.get(A)({ ok: true, isPhishing: false, p: .95 });
  await reading;
  s.chrome.runtime.sendMessage = async () => ({ ok: false, error: 'Missing ONNX' });
  await s.start(B, 2);
  releaseFrame({ url: A });
  await stale;
  assert.equal(s.badges.get(1), null);
  assert.equal(s.badges.get(undefined), '!');
});

test('statistics serialize concurrent checks and keep only numeric totals', async () => {
  const s = setup();
  s.chrome.runtime.sendMessage = async ({ url }) => url === A
    ? { ok: true, p: .999, isPhishing: true, threshold: .993, ms: 3 }
    : { ok: true, p: .95, isPhishing: false, ms: 6 };
  const [, , manual] = await Promise.all([
    s.start(A, 1), s.start(B, 2), s.send({ type: 'scan', url: A, tabId: 3 }),
  ]);
  assert.equal(manual.ok, true);
  assert.equal(s.updates.length, 1);
  assert.equal(s.badges.get(2), '?');
  assert.equal(s.settings.statistics.warnings, 0);
  s.commit(s.updates[0][1]);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(s.settings.statistics, { checks: 3, warnings: 1, badges: 1, timedChecks: 3, totalMs: 12 });
});

test('private, exempt, failed and warmup checks do not persist statistics', async () => {
  const s = setup();
  s.privateTabs.add(1);
  s.chrome.runtime.sendMessage = async () => ({ ok: true, p: .15, isPhishing: false, ms: 3 });
  await s.installed();
  await Promise.all([
    s.start(A, 1), s.send({ type: 'scan', url: A, tabId: 1 }),
    s.start('http://localhost/', 2), s.send({ type: 'scan', url: 'chrome://settings/', tabId: 2 }),
  ]);
  s.session.allow[A] = Date.now();
  await s.start(A, 2);
  s.chrome.runtime.sendMessage = async () => ({ ok: false, error: 'Missing model' });
  assert.equal((await s.send({ type: 'scan', url: B, tabId: 2 })).ok, false);
  assert.equal(s.settings.statistics, undefined);
});

test('reset clears only dashboard statistics', async () => {
  const s = setup();
  s.session.allow[B] = Date.now();
  s.chrome.runtime.sendMessage = async () => ({ ok: true, p: .15, isPhishing: false, ms: 4 });
  await s.start(A);
  assert.equal(s.settings.statistics.checks, 1);
  assert.equal((await s.send({ type: 'reset-statistics' }, 1, '', 'dashboard.html')).ok, true);
  assert.equal(s.settings.statistics, undefined);
  assert.ok(s.session.allow[B]);
  assert.equal(s.session.health, 'protected');
});

test('statistics count a requested warning only when its page commits in the original tab', async () => {
  const s = setup();
  s.chrome.runtime.sendMessage = async () => ({ ok: true, isPhishing: true, p: .999, threshold: .993, ms: 3 });
  await s.start(A);
  const warningUrl = s.updates[0][1];
  s.commit(warningUrl, 2);
  assert.equal(s.settings.statistics.warnings, 0);
  s.commit(warningUrl);
  s.commit(warningUrl);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(s.settings.statistics.warnings, 1);
  assert.equal(s.settings.statistics.checks, 1);
});

test('statistics count a warning restarted after an aborted process transition', async () => {
  const s = setup();
  s.chrome.runtime.sendMessage = async () => ({ ok: true, isPhishing: true, p: .999, threshold: .993, ms: 3 });
  await s.start(A);
  const warningUrl = s.updates[0][1];
  await s.start(warningUrl, 1, false);
  s.error(1, warningUrl);
  assert.equal(s.settings.statistics.warnings, 0);
  await s.start(warningUrl, 1, false);
  s.commit(warningUrl);
  s.commit(warningUrl);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(s.settings.statistics.warnings, 1);
});

test('the loaded warning is counted when a late abort masks the restarted navigation', async () => {
  const s = setup();
  s.chrome.runtime.sendMessage = async () => ({ ok: true, isPhishing: true, p: .999, threshold: .993, ms: 3 });
  await s.start(A);
  const warningUrl = s.updates[0][1];
  await s.start(warningUrl, 1, false);
  await s.start(warningUrl, 1, false);
  s.error(1, warningUrl);
  s.commit(warningUrl);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(s.settings.statistics.warnings, 0);

  s.warningOpened(warningUrl);
  s.warningOpened(warningUrl);
  s.commit(warningUrl);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(s.settings.statistics.warnings, 1);
});

for (const exit of ['navigation', 'tab close']) {
  test(`a restarted Firefox warning is counted before ${exit} even if page confirmation is delayed`, async () => {
    const s = setup({ firefox: true });
    s.chrome.runtime.sendMessage = async () => ({ ok: true, isPhishing: true, p: .999, threshold: .993, ms: 3 });
    await s.start(A);
    const warningUrl = s.updates[0][1];
    await s.start(warningUrl, 1, false);
    await s.start(warningUrl, 1, false);
    s.error(1, warningUrl, 'Error code 2152398850');
    s.commit(warningUrl);

    if (exit === 'tab close') s.close();
    else await s.start('about:blank');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(s.settings.statistics.warnings, 1);

    s.warningOpened(warningUrl);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(s.settings.statistics.warnings, 1);
  });
}

for (const documentId of [undefined, 'source-document']) {
  test(`a commit from the source document does not cancel its warning (documentId=${documentId})`, async () => {
    const s = setup({ firefox: true });
    s.chrome.runtime.sendMessage = async () => ({ ok: true, isPhishing: true, p: .999, threshold: .993, ms: 3 });
    await s.start(A, 1, true, documentId);
    const warningUrl = s.updates[0][1];
    s.commit(A, 1, documentId);
    await s.start(warningUrl, 1, false);
    s.commit(A, 1, documentId);
    s.commit(warningUrl, 1, 'warning-document');
    s.warningOpened(warningUrl);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(s.settings.statistics.warnings, 1);
    assert.equal(s.updates.length, 1);
  });
}

test('a different document at the source URL invalidates the old warning', async () => {
  const s = setup({ firefox: true });
  s.chrome.runtime.sendMessage = async () => ({ ok: true, isPhishing: true, p: .999, threshold: .993, ms: 3 });
  await s.start(A, 1, true, 'source-document');
  const warningUrl = s.updates[0][1];
  s.commit(A, 1, 'replacement-document');
  s.commit(warningUrl, 1, 'warning-document');
  s.warningOpened(warningUrl);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(s.settings.statistics.warnings, 0);
});

test('only the latest warning in its original top-level tab can confirm display', async () => {
  const s = setup();
  s.chrome.runtime.sendMessage = async () => ({ ok: true, isPhishing: true, p: .999, threshold: .993, ms: 3 });
  await s.start(A);
  await s.start(A);
  const previous = s.updates[0][1];
  const warningUrl = s.updates[1][1];
  assert.notEqual(previous, warningUrl);
  s.warningOpened(previous);
  s.warningOpened(warningUrl, 2);
  s.warningOpened(warningUrl, 1, 1);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(s.settings.statistics.warnings, 0);

  s.warningOpened(warningUrl);
  s.commit(warningUrl);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(s.settings.statistics.warnings, 1);
});

for (const interruption of ["failed warning", "another navigation", "closed tab"]) {
  test(`statistics ignore a warning interrupted by ${interruption}`, async () => {
    const s = setup();
    s.chrome.runtime.sendMessage = async () => ({ ok: true, isPhishing: true, p: .999, threshold: .993, ms: 3 });
    await s.start(A);
    const warningUrl = s.updates[0][1];
    if (interruption === "failed warning") s.error(1, warningUrl);
    if (interruption === "another navigation") await s.start("about:blank");
    if (interruption === "closed tab") s.close();
    s.commit(warningUrl);
    if (interruption !== "failed warning") s.warningOpened(warningUrl);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(s.settings.statistics.warnings, 0);
    assert.equal(s.settings.statistics.checks, 1);
  });
}

test('reset discards older checks awaiting tab context and older pending warnings', async () => {
  const s = setup();
  let releaseTab, received;
  const lookup = new Promise(resolve => { received = resolve; });
  const getTab = s.chrome.tabs.get;
  s.chrome.tabs.get = id => id === 2 ? new Promise(resolve => {
    releaseTab = resolve;
    received();
  }) : getTab(id);
  s.chrome.runtime.sendMessage = async () => ({ ok: true, isPhishing: true, p: .999, threshold: .993, ms: 3 });
  await s.start(A);
  const warningUrl = s.updates[0][1];
  const oldScan = s.send({ type: 'scan', url: B, tabId: 2 });
  await lookup;
  assert.ok((await s.send({ type: 'reset-statistics' }, 1, '', 'dashboard.html')).ok);
  s.commit(warningUrl);
  releaseTab({ incognito: false });
  assert.ok((await oldScan).ok);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(s.settings.statistics, undefined);

  await s.start(B);
  assert.equal(s.settings.statistics.checks, 1);
  assert.equal(s.settings.statistics.warnings, 0);
});

test('warning page confirmation respects privacy and the dashboard reset', async () => {
  const s = setup();
  s.chrome.runtime.sendMessage = async () => ({ ok: true, isPhishing: true, p: .999, threshold: .993, ms: 3 });
  s.privateTabs.add(2);
  await s.start(A);
  await s.start(A, 2);
  assert.ok((await s.send({ type: 'reset-statistics' }, 1, '', 'dashboard.html')).ok);
  s.warningOpened(s.updates[0][1]);
  s.warningOpened(s.updates[1][1], 2);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(s.settings.statistics, undefined);
});

test('a completed check keeps its captured tab context if the tab closes during inference', async () => {
  const s = setup();
  for (const incognito of [false, true]) {
    let closed = false;
    s.chrome.tabs.get = async () => {
      if (closed) throw new Error('Tab already closed');
      return { incognito };
    };
    s.pending.clear();
    const scan = s.send({ type: 'scan', url: A, tabId: 1 });
    await waitPending(s, A);
    closed = true;
    s.resolve(A, false);
    assert.ok((await scan).ok);
    assert.equal(s.settings.statistics.checks, 1);
  }
});

test('the private worker ignores regular exceptions and does not write shared session state', async () => {
  const s = setup({ incognito: true });
  s.session.allow[A] = Date.now();
  s.session.health = "degraded";
  s.chrome.runtime.sendMessage = async () => ({ ok: true, isPhishing: true, p: .999, threshold: .993, ms: 3 });
  await s.installed();
  await s.start(A);
  assert.equal(s.updates.length, 1);
  assert.equal((await s.send({ type: 'allow-session', url: B })).ok, false);
  assert.equal((await s.send({ type: 'revoke-session' })).ok, false);
  assert.ok(s.session.allow[A]);
  assert.equal(s.session.allow[B], undefined);
  assert.equal(s.session.warmup_ms, undefined);
  assert.equal(s.session.health, "degraded");
  assert.equal((await s.send({ type: 'model-status' })).health, "protected");
  assert.equal(s.settings.statistics, undefined);
});
