import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('../extension/popup.js', import.meta.url), 'utf8');
const localization = fs.readFileSync(new URL('../extension/i18n.js', import.meta.url), 'utf8');
const urlSignals = fs.readFileSync(new URL('../extension/url_signals.js', import.meta.url), 'utf8');
const meta = JSON.parse(fs.readFileSync(new URL('../outputs_export/meta.json', import.meta.url)));
const threshold = meta['threshold_fpr_0.1pct'];
const locales = ['en', 'vi'];
const catalogs = Object.fromEntries(locales.map(locale => [locale,
  JSON.parse(fs.readFileSync(new URL(`../extension/_locales/${locale}/messages.json`, import.meta.url))),
]));

test('both locale catalogs cover the manifest and UI message keys', () => {
  const manifest = fs.readFileSync(new URL('../extension/manifest.json', import.meta.url), 'utf8');
  const referenced = new Set(['ui_language']);
  for (const [, key] of manifest.matchAll(/__MSG_(\w+)__/g)) referenced.add(key);
  for (const name of ['popup', 'warning', 'dashboard']) {
    const file = ext => fs.readFileSync(new URL(`../extension/${name}.${ext}`, import.meta.url), 'utf8');
    for (const [, key] of file('html').matchAll(/data-i18n(?:-[a-z-]+)?="(\w+)"/g)) referenced.add(key);
    for (const [, key] of file('js').matchAll(/\bt\("(\w+)"\)/g)) referenced.add(key);
  }
  const background = fs.readFileSync(new URL('../extension/background.js', import.meta.url), 'utf8');
  for (const [, key] of background.matchAll(/\bgetMessage\("(\w+)"\)/g)) referenced.add(key);
  const settings = fs.readFileSync(new URL('../extension/protection_settings.js', import.meta.url), 'utf8');
  for (const [, key] of settings.matchAll(/\bt\("(\w+)"\)/g)) referenced.add(key);
  const formGuard = fs.readFileSync(new URL('../extension/form_guard.js', import.meta.url), 'utf8');
  for (const [, key] of formGuard.matchAll(/"(form_guard_\w+)"/g)) referenced.add(key);
  for (const [, key] of urlSignals.matchAll(/signals\.push\("(\w+)"\)/g)) referenced.add(key);
  assert.equal(JSON.parse(manifest).default_locale, 'en');
  for (const locale of locales) {
    const catalog = catalogs[locale];
    assert.deepEqual(Object.keys(catalog).sort(), [...referenced].sort());
    assert.equal(catalog.ui_language.message, locale);
    assert.ok(catalog.badge_off.message.length <= 4);
    for (const { message } of Object.values(catalog)) assert.ok(message.trim());
    assert.ok(catalog.extension_description.message.length <= 132);
  }
});

const cases = [
  [0.1, 'safe', '10.0%'], [0.49999, 'safe', '< 50.0%'],
  [0.5, 'caution', '50.0%'], [0.8, 'caution', '80.0%'],
  [0.89999, 'caution', '< 90.0%'], [0.9, 'suspect', '90.0%'],
  [0.99, 'suspect', '99.0%'], [threshold - 1e-8, 'suspect', '< 99.324%'],
  [threshold, 'danger', '99.324%'], [0.995, 'danger', '99.5%'],
];

test('URL signals describe structure without exposing credentials or treating IPv4 as domain labels', () => {
  const signals = vm.runInNewContext(urlSignals + '\nurlSignalKeys', { URL });
  const keys = url => Array.from(signals(url));
  assert.deepEqual(keys('https://example.test/'), []);
  assert.deepEqual(keys('chrome://settings/'), []);
  assert.deepEqual(keys('not a URL'), []);
  assert.deepEqual(keys('https://192.0.2.1/'), ['signal_ip']);
  assert.deepEqual(keys('https://[2001:db8::1]:8443/'), ['signal_ip', 'signal_port']);
  assert.deepEqual(keys('https://test:placeholder@xn--bcher-kva.example.test/path?q=%20'), [
    'signal_userinfo', 'signal_idn', 'signal_encoding',
  ]);
  assert.deepEqual(keys('https://a.b.c.d.example.test./'), ['signal_host_labels']);
  assert.deepEqual(keys('https://a..b..test/'), []);
  assert.deepEqual(keys('https://' + 'a'.repeat(48) + '.test/'), ['signal_long_host']);
});

function popup({ locale = 'en', getTab, getScore }) {
  const elements = {};
  const document = {
    documentElement: {},
    querySelectorAll: () => [],
    getElementById(id) {
      return elements[id] ??= {
        style: {}, hidden: true, classList: { add() {}, remove() {} },
        replaceChildren(...children) { this.children = children; },
      };
    },
    createElement: () => ({}),
    addEventListener() {},
  };
  const chrome = {
    i18n: { getMessage: key => catalogs[locale][key].message },
    tabs: { query: async () => [getTab()] },
    runtime: { sendMessage: getScore },
  };
  const scan = vm.runInNewContext(localization + '\n' + urlSignals + '\n' + source
    + '\nscan;', { chrome, document, URL });
  return { elements, document, scan };
}

for (const locale of locales) {
  for (const [p, expected, score] of cases) {
    test(`${locale} popup score ${p} uses ${expected}`, async () => {
      const { elements, document, scan } = popup({
        locale,
        getTab: () => ({ id: 1, url: 'https://192.0.2.1/' }),
        getScore: async () => ({ ok: true, p, threshold, isPhishing: p >= threshold }),
      });
      await scan();
      assert.equal(document.documentElement.lang, locale);
      for (const id of ['pill', 'verdict', 'score']) assert.equal(elements[id].className, `${id} ${expected}`);
      assert.equal(elements.bar.className, expected);
      assert.equal(elements.pill.textContent, catalogs[locale][`risk_${expected}_label`].message);
      assert.equal(elements.score.textContent, locale === 'vi' ? score.replace('.', ',') : score);
      assert.equal(elements.threshold.textContent, locale === 'vi' ? '99,324%' : '99.324%');
      const showSignals = expected === 'suspect' || expected === 'danger';
      assert.equal(elements.signals.hidden, !showSignals);
      if (showSignals) assert.equal(elements['signals-list'].children[0].textContent, catalogs[locale].signal_ip.message);
    });
  }
}

test('popup discards a result from an earlier URL and reads the current tab on rescan', async () => {
  let url = 'https://example.test/';
  const scanned = [];
  const { elements, scan } = popup({
    getTab: () => ({ id: 1, url }),
    getScore: async request => {
      scanned.push(request.url);
      url = 'https://example.test/help';
      return { ok: true, p: .1, threshold, isPhishing: false };
    },
  });
  await scan();
  assert.equal(elements.pill.textContent, catalogs.en.popup_tab_changed.message);
  assert.equal(elements.score.textContent, '--');

  await scan();
  assert.deepEqual(scanned, ['https://example.test/', 'https://example.test/help']);
  assert.equal(elements.host.title, url);
  assert.equal(elements.pill.textContent, catalogs.en.risk_safe_label.message);
});
