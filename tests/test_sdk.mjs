import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { PhishGuard } from "phishguard";

const cases = JSON.parse(readFileSync(new URL("fixtures/feature_parity_cases.json", import.meta.url)));
const cli = fileURLToPath(new URL("../cli/scan.mjs", import.meta.url));
const runNode = (args, input) => spawnSync(process.execPath, args, {
  cwd: fileURLToPath(new URL("..", import.meta.url)), encoding: "utf8", input, timeout: 15000,
});
const scan = (...args) => runNode([cli, ...args]);
const canonicalUrl = "https://example.test/readme";
const equivalentUrl = "https://EXAMPLE.test:443/docs/../readme";

test("SDK shares its load and preserves the model scores and warning decisions", async () => {
  const load = PhishGuard.load();
  assert.equal(PhishGuard.load(), load);
  const detector = await load;
  const passing = cases.find(({ url }) => url === "https://www.wikipedia.org/");
  const warning = cases.find(({ url, p_stack }) => URL.parse(url)?.href === url && p_stack >= detector.threshold + 1e-4);
  const samples = [passing, warning];
  const results = await Promise.all(samples.map(({ url }) => detector.scan(url)));
  for (const [i, result] of results.entries()) {
    assert.ok(Math.abs(result.score - samples[i].p_stack) < 1e-4);
    assert.equal(result.threshold, detector.threshold);
    assert.equal(result.isPhishing, samples[i].p_stack >= detector.threshold);
  }
  for (const input of [null, "", "example.test", "http:///", "http://exa mple.test/", "file:///tmp/example", "https://example.test/\nhttps://other.test/"]) {
    await assert.rejects(detector.scan(input), { name: "TypeError", message: "Expected an absolute HTTP(S) URL." });
  }
});

test("SDK scores the browser-normalized URL", async () => {
  const detector = await PhishGuard.load();
  assert.deepEqual(await detector.scan(equivalentUrl), await detector.scan(canonicalUrl));
  assert.deepEqual(await detector.scan("https://example.test/a b"), await detector.scan("https://example.test/a%20b"));
});

test("SDK loads from Node ESM on standard input", async () => {
  const result = runNode(["--input-type=module"], `
    import { PhishGuard } from "phishguard";
    const detector = await PhishGuard.load();
    console.log(JSON.stringify(await detector.scan(${JSON.stringify(equivalentUrl)})));
  `);
  assert.equal(result.status, 0, result.stderr || String(result.error));
  const detector = await PhishGuard.load();
  assert.deepEqual(JSON.parse(result.stdout), await detector.scan(canonicalUrl));
});

test("CLI normalizes positional and stdin URLs and emits JSON without echoing input", async () => {
  const result = runNode([cli, "--stdin"], equivalentUrl + "\n");
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stdout, /example\.test/);
  const parsed = JSON.parse(result.stdout);
  assert.ok(Number.isFinite(parsed.score) && Number.isFinite(parsed.threshold));
  assert.equal(parsed.isPhishing, parsed.score >= parsed.threshold);
  const detector = await PhishGuard.load();
  assert.deepEqual(parsed, await detector.scan(canonicalUrl));
  const positional = scan(equivalentUrl);
  assert.equal(positional.status, 0, positional.stderr);
  assert.deepEqual(JSON.parse(positional.stdout), parsed);

  const invalid = scan("chrome://settings/");
  assert.equal(invalid.status, 1);
  assert.equal(invalid.stdout, "");
  assert.match(invalid.stderr, /Expected an absolute HTTP\(S\) URL/);
  assert.equal(scan().status, 2);
  assert.equal(scan("--help").status, 0);
});
