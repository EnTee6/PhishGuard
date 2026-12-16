// node --test tests/test_background.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

function setup() {
  let navigate, remove, commit, navigationError, enabled = true;
  const frames = new Map(), pending = new Map(), updates = [], allow = {};
  const event = { addListener() {} };
  const chrome = {
    runtime: {
      id: 'test', getURL: p => `chrome-extension://test/${p}`,
      getContexts: async () => [{}],
      sendMessage: ({ url }) => new Promise(resolve => pending.set(url, resolve)),
      onInstalled: event, onStartup: event, onMessage: event,
    },
    storage: {
      local: { get: async () => ({ enabled }) },
      session: { get: async () => ({ allow }) }, onChanged: event,
    },
    tabs: {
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
    { chrome, console: { warn() {} }, URL, URLSearchParams });
  return {
    pending, updates, allow, frames,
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
    if (state === 'allowed') s.allow[A] = Date.now();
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
