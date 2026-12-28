import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('../extension/popup.js', import.meta.url), 'utf8');
const localization = fs.readFileSync(new URL('../extension/i18n.js', import.meta.url), 'utf8');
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
  for (const name of ['popup', 'warning']) {
    const file = ext => fs.readFileSync(new URL(`../extension/${name}.${ext}`, import.meta.url), 'utf8');
    for (const [, key] of file('html').matchAll(/data-i18n(?:-[a-z-]+)?="(\w+)"/g)) referenced.add(key);
    for (const [, key] of file('js').matchAll(/\bt\("(\w+)"\)/g)) referenced.add(key);
  }
  const background = fs.readFileSync(new URL('../extension/background.js', import.meta.url), 'utf8');
  for (const [, key] of background.matchAll(/\bgetMessage\("(\w+)"\)/g)) referenced.add(key);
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

for (const locale of locales) {
  for (const [p, expected, score] of cases) {
    test(`${locale} popup score ${p} uses ${expected}`, async () => {
      const elements = {};
      const document = {
        documentElement: {},
        querySelectorAll: () => [],
        getElementById(id) { return elements[id] ??= { style: {} }; },
        addEventListener() {},
      };
      const chrome = {
        i18n: { getMessage: key => catalogs[locale][key].message },
        runtime: { sendMessage: async () => ({ ok: true, p, threshold, isPhishing: p >= threshold }) },
      };
      await vm.runInNewContext(localization + '\n' + source + '\ncurrentUrl = "https://example.test/"; scan();', { chrome, document });
      assert.equal(document.documentElement.lang, locale);
      for (const id of ['pill', 'verdict', 'score']) assert.equal(elements[id].className, `${id} ${expected}`);
      assert.equal(elements.bar.className, expected);
      assert.equal(elements.pill.textContent, catalogs[locale][`risk_${expected}_label`].message);
      assert.equal(elements.score.textContent, locale === 'vi' ? score.replace('.', ',') : score);
      assert.equal(elements.threshold.textContent, locale === 'vi' ? '99,324%' : '99.324%');
    });
  }
}
