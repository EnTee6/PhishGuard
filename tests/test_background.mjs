// node --test tests/test_background.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

function setup() {
  let navigate, remove, commit, navigationError, message, installed, enabled = true;
  const session = { allow: {} }, badges = new Map();
  const frames = new Map(), pending = new Map(), updates = [];
  const event = { addListener() {} };
  const chrome = {
    i18n: { getMessage: key => key },
    runtime: {
      id: 'test', getURL: p => `chrome-extension://test/${p}`,
      getContexts: async () => [{}],
      sendMessage: ({ url }) => new Promise(resolve => pending.set(url, resolve)),
      onInstalled: { addListener(fn) { installed = fn; } }, onStartup: event,
      onMessage: { addListener(fn) { message = fn; } },
    },
    storage: {
      local: { get: async () => ({ enabled }) },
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
    { chrome, console: { warn() {} }, URL, URLSearchParams, performance, setTimeout, clearTimeout });
  return {
    pending, updates, frames, chrome, badges, session, installed,
    send(msg, tabId = 1, target = msg.url) {
      const url = chrome.runtime.getURL("warning.html?url=" + encodeURIComponent(target));
      return new Promise(resolve => message(msg, { id: 'test', tab: { id: tabId }, url, frameId: 0 }, resolve));
    },
    setEnabled(v) { enabled = v; },
    start(url, tabId = 1, committed = true) {
      frames.set(tabId, { url });
      const result = navigate({ tabId, frameId: 0, url });
      if (committed) commit({ tabId, frameId: 0, url });
      return result;
    },
    commit(url, tabId = 1) { frames.set(tabId, { url }); commit({ tabId, frameId: 0, url }); },
    error(tabId = 1) { navigationError({ tabId, frameId: 0, url: frames.get(tabId)?.url }); },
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
