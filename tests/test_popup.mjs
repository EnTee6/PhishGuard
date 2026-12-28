import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('../extension/popup.js', import.meta.url), 'utf8');
const meta = JSON.parse(fs.readFileSync(new URL('../outputs_export/meta.json', import.meta.url)));
const threshold = meta['threshold_fpr_0.1pct'];

for (const [p, expected, score] of [
  [0.1, 'safe', '10.0%'], [0.49999, 'safe', '< 50.0%'],
  [0.5, 'caution', '50.0%'], [0.8, 'caution', '80.0%'],
  [0.89999, 'caution', '< 90.0%'], [0.9, 'suspect', '90.0%'],
  [0.99, 'suspect', '99.0%'], [threshold - 1e-8, 'suspect', '< 99.324%'],
  [threshold, 'danger', '99.324%'], [0.995, 'danger', '99.5%'],
]) {
  test(`popup score ${p} uses ${expected}`, async () => {
    const elements = {};
    const document = {
      getElementById(id) { return elements[id] ??= { style: {} }; },
      addEventListener() {},
    };
    const chrome = { runtime: {
      sendMessage: async () => ({ ok: true, p, threshold, isPhishing: p >= threshold }),
    } };
    await vm.runInNewContext(source + '\ncurrentUrl = "https://example.test/"; scan();', { chrome, document });
    for (const id of ['pill', 'verdict', 'score']) assert.equal(elements[id].className, `${id} ${expected}`);
    assert.equal(elements.bar.className, expected);
    assert.equal(elements.score.textContent, score);
    assert.equal(elements.threshold.textContent, '99.324%');
  });
}
