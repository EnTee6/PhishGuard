// Test opt-in incognito support in a temporary profile with local website responses.
import assert from "node:assert/strict";
import path from "node:path";
import puppeteer from "puppeteer-core";
import { launchEdge } from "./launch_edge.mjs";

const which = process.argv[2] || "chrome";
const extension = path.resolve(process.argv[3] || "extension");
const executables = {
  chrome: "C:/Program Files/Google/Chrome/Application/chrome.exe",
  edge: "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
};
if (!Object.hasOwn(executables, which)) throw new Error("Browser must be chrome or edge");
const executablePath = process.env.PHISHGUARD_BROWSER_PATH || executables[which];
const edge = which === "edge" ? await launchEdge(extension, process.env.PHISHGUARD_BROWSER_PATH, "en") : null;
const browser = edge?.browser ?? await puppeteer.launch({
  executablePath, headless: true, pipe: true, enableExtensions: true,
  args: ["--no-first-run", "--disable-background-networking"],
});

async function enableInPrivate() {
  const worker = await browser.waitForTarget(target =>
    target.type() === "service_worker" && target.url().endsWith("/background.js"), { timeout: 15000 });
  const id = new URL(worker.url()).hostname;
  const settings = await browser.newPage();
  try {
    await settings.goto(`edge://extensions/?id=${id}`);
    // Use the named control in WebDriver's disposable profile. Its numeric ID varies.
    const access = await settings.waitForSelector("pierce/access-section", { timeout: 10000 });
    const toggle = await settings.waitForFunction(section => {
      const rows = section.shadowRoot?.querySelectorAll("standard-row") ?? [];
      const row = [...rows].find(item => item.querySelector('[slot="title"]')?.textContent.trim() === "Allow in InPrivate");
      return row?.querySelector("fluent-switch");
    }, { timeout: 10000 }, access);
    if (!await toggle.evaluate(element => element.checked)) await toggle.asElement().click();
    await settings.waitForFunction(element => element.checked, { timeout: 5000 }, toggle);
    return id;
  } finally {
    await settings.close();
  }
}

try {
  const id = edge ? await enableInPrivate() : await browser.installExtension(extension, { enabledInIncognito: true });
  const base = `chrome-extension://${id}/`;
  const dashboard = await browser.newPage();
  await dashboard.goto(base + "dashboard.html");
  assert.equal(await dashboard.evaluate(() => chrome.extension.isAllowedIncognitoAccess()), true);
  const fixture = "https://payment.account-check.example.ru.test/verify/login";
  const readStatistics = () => dashboard.evaluate(async () =>
    (await chrome.storage.local.get("statistics")).statistics);
  const regularCheck = await dashboard.evaluate(async url => {
    const tab = await chrome.tabs.getCurrent();
    return chrome.runtime.sendMessage({ type: "scan", url, tabId: tab.id });
  }, fixture);
  assert.equal(regularCheck.ok, true);
  const regularStatistics = await readStatistics();
  assert.equal(regularStatistics.checks, 1);
  assert.equal(regularStatistics.warnings, 0);

  const privateContext = await browser.createBrowserContext();
  const popup = await privateContext.newPage();
  await popup.goto(base + "popup.html");
  assert.equal(await popup.evaluate(() => chrome.extension.inIncognitoContext), true);
  await popup.waitForSelector("#dashboard-access", { hidden: true, timeout: 5000 });
  // Wait for the split worker to register in a newly created DevTools profile.
  await popup.waitForFunction(async () => (await chrome.runtime.getContexts({ contextTypes: ["BACKGROUND"] }))
    .some(context => context.incognito), { timeout: 7000 });
  const page = await privateContext.newPage();
  await page.setRequestInterception(true);
  page.on("request", request => /^https?:/i.test(request.url())
    ? request.respond({ status: 200, contentType: "text/html", body: "<title>Offline test</title>" })
    : request.continue());
  await page.goto(fixture, { waitUntil: "domcontentloaded" });
  await page.waitForSelector("#back", { timeout: 10000 });
  assert.ok(page.url().startsWith(base + "warning.html?"));
  const privateTab = await page.evaluate(async () => {
    const tab = await chrome.tabs.getCurrent();
    return { id: tab.id, incognito: tab.incognito, context: chrome.extension.inIncognitoContext };
  });
  assert.equal(privateTab.incognito, true);
  assert.equal(privateTab.context, true);
  assert.deepEqual(await readStatistics(), regularStatistics);
  assert.equal(await page.$eval("#session-option", element => element.hidden), true);

  const manual = await popup.evaluate(({ url, tabId }) =>
    chrome.runtime.sendMessage({ type: "scan", url, tabId }), { url: fixture, tabId: privateTab.id });
  assert.equal(manual.ok, true);
  assert.equal(manual.isPhishing, true);
  assert.deepEqual(await readStatistics(), regularStatistics);

  const grant = await page.evaluate(url => chrome.runtime.sendMessage({ type: "allow-session", url }), fixture);
  assert.equal(grant.ok, false);
  const readRegularException = () => dashboard.evaluate(async url =>
    Boolean((await chrome.storage.session.get("allow")).allow?.[url]), fixture);
  assert.equal(await readRegularException(), false);

  // A regular exception for the same URL must not carry over to incognito.
  const regularPage = await browser.newPage();
  await regularPage.setRequestInterception(true);
  regularPage.on("request", request => /^https?:/i.test(request.url())
    ? request.respond({ status: 200, contentType: "text/html", body: "<title>Offline test</title>" })
    : request.continue());
  await regularPage.goto(fixture, { waitUntil: "domcontentloaded" });
  await regularPage.waitForSelector("#back", { timeout: 10000 });
  assert.equal((await regularPage.evaluate(url =>
    chrome.runtime.sendMessage({ type: "allow-session", url }), fixture)).ok, true);
  assert.equal(await readRegularException(), true);
  await dashboard.waitForFunction(async () => {
    const { statistics } = await chrome.storage.local.get("statistics");
    return statistics?.checks === 2 && statistics?.warnings === 1;
  }, { timeout: 5000, polling: 50 });
  const beforeContinue = await readStatistics();

  await page.bringToFront();
  await page.click("#go");
  await page.waitForFunction(url => location.href === url, { timeout: 5000 }, fixture);
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForSelector("#back", { timeout: 10000 });
  assert.ok(page.url().startsWith(base + "warning.html?"));
  assert.deepEqual(await readStatistics(), beforeContinue);

  await popup.goto(base + "dashboard.html");
  await popup.waitForSelector("#dashboard-private", { visible: true, timeout: 5000 });
  assert.equal(await popup.$eval("#dashboard-content", element => element.hidden), true);
  const reset = await popup.evaluate(() => chrome.runtime.sendMessage({ type: "reset-statistics" }).catch(() => undefined));
  assert.notEqual(reset?.ok, true);
  assert.deepEqual(await readStatistics(), beforeContinue);
  await privateContext.close();
  assert.equal(await readRegularException(), true);
  console.log(`${await browser.version()}: private warnings and one-time exception passed, statistics and session exceptions stayed separate`);
} finally {
  if (edge) await edge.close();
  else await browser.close();
}
