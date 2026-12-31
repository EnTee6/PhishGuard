import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import path from "node:path";
import puppeteer from "puppeteer-core";
import { launchEdge } from "./launch_edge.mjs";

const [which = "firefox", directory = "extension", fixturePath = "tests/fixtures/feature_parity_cases.json"] = process.argv.slice(2);
if (!["chrome", "edge", "firefox"].includes(which)) throw new Error("Expected chrome, edge or firefox.");
const extension = path.resolve(directory);
const manifest = JSON.parse(await readFile(path.join(extension, "manifest.json"), "utf8"));
const meta = JSON.parse(await readFile(path.join(extension, "model/meta.json"), "utf8"));
const threshold = meta["threshold_fpr_0.1pct"];
const fixtures = JSON.parse(await readFile(fixturePath, "utf8"));
const sample = fixtures.find(({ url, p_stack }) =>
  /^https?:\/\//.test(url) && URL.parse(url)?.href === url && p_stack > threshold + 1e-4
  && new URL(url).hostname.endsWith(".test"));
const benign = fixtures.find(({ url }) => url === "https://www.wikipedia.org/");
assert.ok(sample && benign, "Expected a synthetic warning fixture and a benign fixture.");

const firefox = which === "firefox";
const geckoId = manifest.browser_specific_settings?.gecko?.id;
if (firefox && !geckoId) throw new Error("Pass the unpacked Firefox package directory.");
const uuid = "995ced28-72bb-4064-bfc0-4849d864d8af";
const chromiumPath = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const executablePath = process.env.PHISHGUARD_BROWSER_PATH || (firefox ? undefined : chromiumPath);
if (!executablePath && firefox) throw new Error("Set PHISHGUARD_BROWSER_PATH to the Firefox executable.");
const edge = which === "edge" ? await launchEdge(extension, process.env.PHISHGUARD_BROWSER_PATH, "en") : null;
const browser = edge?.browser ?? await puppeteer.launch({
  browser: firefox ? "firefox" : "chrome",
  executablePath, headless: true, pipe: !firefox, enableExtensions: true,
  ...(firefox ? {
    // Allow BiDi to open our extension pages in this temporary test profile.
    env: { ...process.env, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: "1" },
    extraPrefsFirefox: {
      "extensions.webextensions.uuids": JSON.stringify({ [geckoId]: uuid }),
    },
  } : { args: ["--disable-background-networking"] }),
});

// Firefox BiDi can miss lifecycle events when switching between web and extension realms.
async function waitForFirefoxDocument(page, matches, description) {
  const deadline = performance.now() + 12000;
  let last;
  do {
    try {
      last = await page.evaluate(() => ({
        url: location.href,
        ready: document.readyState === "complete",
        title: document.title,
        popup: Boolean(document.getElementById("status")),
        warning: Boolean(document.getElementById("back") && document.getElementById("go")),
        target: document.getElementById("url")?.textContent,
      }));
      if (last.ready && matches(last)) return;
    } catch (error) {
      if (!/no such (?:frame|realm)|execution context (?:was destroyed|is not available)|right-hand side of 'in' should be an object, got null/i.test(error.message)) throw error;
      last = error.message;
    }
    await delay(100);
  } while (performance.now() < deadline);
  throw new Error(`Firefox did not reach ${description}. Last observation: ${JSON.stringify(last)}`);
}

try {
  let base;
  if (edge) {
    const worker = await browser.waitForTarget(t =>
      t.type() === "service_worker" && t.url().endsWith("/background.js"), { timeout: 15000 });
    base = new URL("./", worker.url()).href;
  } else {
    const id = await browser.installExtension(extension);
    base = firefox ? `moz-extension://${uuid}/` : `chrome-extension://${id}/`;
  }

  const popup = await browser.newPage();
  const popupUrl = base + "popup.html";
  if (firefox) {
    await popup.mainFrame().browsingContext.navigate(popupUrl, "none");
    await waitForFirefoxDocument(popup, state => state.url === popupUrl && state.popup, "the popup");
  } else {
    await popup.goto(popupUrl, { waitUntil: "domcontentloaded" });
  }
  assert.equal(await popup.evaluate(() => (globalThis.browser ?? globalThis.chrome).runtime.getManifest().version), manifest.version);
  for (const fixture of [benign, sample]) {
    const result = await popup.evaluate(url => (globalThis.browser ?? globalThis.chrome).runtime.sendMessage({
      type: "scan", url,
    }), fixture.url);
    assert.ok(result?.ok, result?.error);
    assert.equal(result.threshold, threshold);
    assert.equal(result.isPhishing, fixture.p_stack >= threshold);
    assert.ok(Math.abs(result.p - fixture.p_stack) < 1e-4, "Browser inference must match the Python fixture.");
  }

  const page = await browser.newPage();
  await page.setRequestInterception(true);
  let interceptionError;
  page.on("request", async req => {
    try {
      if (/^https?:/i.test(req.url())) {
        await req.respond({ status: 200, contentType: "text/html", body: "<title>Offline test</title>" });
      } else {
        await req.continue();
      }
    } catch (error) {
      // Firefox may cancel an intercepted request while the extension redirects the tab.
      if (!(firefox && /no such request/i.test(error.message))) interceptionError ??= error;
    }
  });
  const warningUrl = base + "warning.html?";
  if (firefox) {
    await page.mainFrame().browsingContext.navigate(sample.url, "none");
    await waitForFirefoxDocument(page, state =>
      state.warning && state.target === sample.url && state.url.startsWith(warningUrl)
        && new URL(state.url).searchParams.get("url") === sample.url, "the matching warning");
    await page.evaluate(() => {
      const button = document.getElementById("go");
      if (!button || button.disabled) throw new Error("Continue once is unavailable.");
      button.click();
    });
    await waitForFirefoxDocument(page, state => state.url === sample.url && state.title === "Offline test",
      "the offline destination after Continue once");
    const warnings = await popup.evaluate(async () => {
      const api = globalThis.browser ?? globalThis.chrome;
      const deadline = performance.now() + 3000;
      do {
        const { statistics } = await api.storage.local.get("statistics");
        if (statistics?.warnings) return statistics.warnings;
        await new Promise(resolve => setTimeout(resolve, 50));
      } while (performance.now() < deadline);
      return 0;
    });
    assert.equal(warnings, 1, "The committed warning must be counted exactly once.");
  } else {
    await page.goto(sample.url, { waitUntil: "domcontentloaded" }).catch(error => {
      if (!/abort|interrupt/i.test(error.message)) throw error;
    });
    await page.waitForSelector("#back", { timeout: 10000 });
    assert.ok(page.url().startsWith(warningUrl));
    assert.equal(new URL(page.url()).searchParams.get("url"), sample.url);
    await page.click("#go");
    await page.waitForFunction(url => location.href === url, { timeout: 10000 }, sample.url);
  }
  assert.ifError(interceptionError);

  console.log(`${await browser.version()}: ${meta.model_version ? "v2 candidate" : "default model"} score parity, warning and one-time exception passed`);
} finally {
  if (edge) await edge.close();
  else await browser.close();
}
