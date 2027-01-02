// node tests/e2e_extension.mjs [chrome|edge] [extension directory] [en|vi]
// PHISHGUARD_BROWSER_PATH có thể trỏ tới Chrome hoặc Edge ở vị trí khác.
// Nạp tiện ích vào trình duyệt thật; mọi yêu cầu HTTP(S) của tab dùng nội dung cục bộ.
// Kết quả lưu riêng trong test-results/, không ghi đè số đo báo cáo cũ.
import fs from "fs";
import path from "path";
import puppeteer from "puppeteer-core";
import { PhishGuard } from "phishguard";
import { launchEdge } from "./launch_edge.mjs";

const which = process.argv[2] || "chrome";
if (!["chrome", "edge"].includes(which)) throw new Error("Browser phải là chrome hoặc edge");
const locale = process.argv[4] || "en";
const labels = {
  en: { rescan: 'Scan again', toggle: 'Automatic phishing warnings', suspect: 'Suspicious',
    score: '99.0%', warning: 'This page may be phishing', leave: 'Leave this page',
    once: 'Continue once', session: 'Continue for this session', badgeOff: 'OFF', dashboard: 'Local activity dashboard',
    signalIp: 'The address uses an IP address, so there is no domain name to verify.' },
  vi: { rescan: 'Quét lại', toggle: 'Cảnh báo phishing tự động', suspect: 'Đáng ngờ',
    score: '99,0%', warning: 'Trang này có thể là phishing', leave: 'Rời trang này',
    once: 'Tiếp tục một lần', session: 'Tiếp tục trong phiên', badgeOff: 'TẮT', dashboard: 'Bảng thống kê cục bộ',
    signalIp: 'Địa chỉ dùng IP nên không có tên miền để đối chiếu.' },
}[locale];
if (!labels) throw new Error("Locale must be en or vi");
const outDir = path.resolve("test-results", `e2e-${which}-${new Date().toISOString().replace(/[:.]/g, "-")}`);
fs.mkdirSync(outDir, { recursive: true });
const offlinePage = async (browser) => {
  const page = await browser.newPage();
  await page.setRequestInterception(true);
  page.on("request", req => /^https?:/i.test(req.url())
    ? req.respond({ status: 200, contentType: "text/html", body: "<!doctype html><title>Offline test</title><p>Local test content</p>" })
    : req.continue());
  return page;
};
const validPrediction = r => r?.ok === true && Number.isFinite(r.p) && r.p >= 0 && r.p <= 1
  && Number.isFinite(r.ms) && r.ms >= 0 && typeof r.isPhishing === "boolean";

async function checkTextContrast(page, textSelector, backgroundSelector) {
  const ratios = {};
  try {
    for (const scheme of ["light", "dark"]) {
      await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: scheme }]);
      ratios[scheme] = await page.evaluate((text, background) => {
        function luminance(rgb) {
          const channels = rgb.match(/\d+/g).map(value => Number(value) / 255);
          if (channels.length !== 3) throw new Error(`Expected an opaque RGB color, got ${rgb}`);
          const [r, g, b] = channels.map(channel =>
            channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4);
          return 0.2126 * r + 0.7152 * g + 0.0722 * b;
        }
        const foreground = luminance(getComputedStyle(document.querySelector(text)).color);
        const backdrop = luminance(getComputedStyle(document.querySelector(background)).backgroundColor);
        return (Math.max(foreground, backdrop) + 0.05) / (Math.min(foreground, backdrop) + 0.05);
      }, textSelector, backgroundSelector);
      if (ratios[scheme] < 4.5) throw new Error(`Low contrast for ${textSelector} in ${scheme} mode: ${ratios[scheme]}`);
    }
    return ratios;
  } finally {
    await page.emulateMediaFeatures([]);
  }
}

const windowsExe = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const exe = process.env.PHISHGUARD_BROWSER_PATH || (process.platform === "win32" ? windowsExe : undefined);
if (which === "chrome" && !exe) throw new Error("Đặt PHISHGUARD_BROWSER_PATH tới tệp thực thi Chrome.");
const extPath = path.resolve(process.argv[3] || "extension");

const cases = JSON.parse(fs.readFileSync("tests/fixtures/feature_parity_cases.json", "utf8"))
  .filter((c) => /^https?:/i.test(c.url));
const threshold = JSON.parse(fs.readFileSync("outputs_export/meta.json", "utf8"))["threshold_fpr_0.1pct"];
// Dùng ca HTTP(S) hợp lệ ngoài host nội bộ để kiểm tra cảnh báo tự động.
const isRemoteCase = (u) => {
  try {
    const h = new URL(u).hostname.toLowerCase();
    return !/^(localhost|.*\.localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|0x7f|0\.0\.0\.0|\[?::1\]?$|.*\.local$)/.test(h);
  } catch { return false; }
};
const phish = cases.filter((c) => c.p_stack > threshold + 1e-4 && isRemoteCase(c.url)).slice(0, 5);
const legit = cases.filter((c) => c.p_stack < 0.01 && isRemoteCase(c.url)).slice(0, 5);
if (phish.length < 3 || legit.length < 3) throw new Error("Không đủ ca kiểm thử trong feature_parity_cases.json");

const edge = which === "edge" ? await launchEdge(extPath, process.env.PHISHGUARD_BROWSER_PATH, locale) : null;
const browser = edge?.browser ?? await puppeteer.launch({
  executablePath: exe, headless: true, pipe: true, enableExtensions: true,
  args: ["--no-first-run", "--no-default-browser-check", "--disable-background-networking", `--lang=${locale}`],
});
let fail = 0;
const report = {
  browser: await browser.version(),
  locale,
  extension_version: null,
  extension_path: extPath,
  network: "Tab HTTP(S) requests intercepted and served local HTML",
  first_call_ms: null,
  first_inference_ms: null,
  cold_load_ms: null,
  n_predictions: 0,
  max_abs_diff: 0,
  decision_flips: 0,
  p50_ms: null, p95_ms: null, p99_ms: null,
  phish_blocked: 0, phish_total: 0,
  legit_allowed: 0, legit_total: 0,
  local_allowed: false,
  allow_once: false,
  warning_page: null,
  popup_ui: null,
  popup_toggle: false,
};
try {
  let id;
  if (edge) {
    const worker = await browser.waitForTarget(
      (target) => target.type() === "service_worker" && /^chrome-extension:\/\//.test(target.url())
        && target.url().endsWith("/background.js"),
      { timeout: 15000 },
    );
    id = new URL(worker.url()).hostname;
  } else {
    id = await browser.installExtension(extPath);
  }
  console.log(`[${which}] extension id: ${id}`);
  const swTarget = await browser.waitForTarget((t) => t.type() === "service_worker" && t.url().includes(id), { timeout: 15000 });
  const sw = await swTarget.worker();
  report.extension_version = await sw.evaluate(() => chrome.runtime.getManifest().version);
  if (report.extension_version !== JSON.parse(fs.readFileSync(path.join(extPath, "manifest.json"), "utf8")).version) {
    throw new Error("Phiên bản extension đang chạy không khớp gói kiểm thử.");
  }

  // UI popup: hiển thị, bật/tắt bảo vệ và badge
  const popup = await offlinePage(browser);
  await popup.setViewport({ width: 360, height: 620 });
  await popup.bringToFront();
  await popup.goto(`chrome-extension://${id}/popup.html`, { waitUntil: "domcontentloaded", timeout: 15000 });
  await popup.waitForSelector("#status", { timeout: 5000 });
  report.popup_ui = await popup.evaluate(() => ({
    title: document.querySelector("h1")?.textContent || "",
    lang: document.documentElement.lang,
    toggle: document.querySelector("#enabled")?.getAttribute("aria-label"),
    rescan: document.querySelector("#rescan")?.textContent,
    verdict: document.querySelector("#verdict")?.textContent || "",
  }));
  if (!report.popup_ui.title || report.popup_ui.lang !== locale
      || report.popup_ui.toggle !== labels.toggle || report.popup_ui.rescan !== labels.rescan) fail++;
  report.popup_contrast = await checkTextContrast(popup, '#pill.muted', '#pill.muted');
  await popup.click(".switch");
  await new Promise((r) => setTimeout(r, 300));
  const off = await sw.evaluate(async () => ({
    enabled: (await chrome.storage.local.get("enabled")).enabled,
    badge: await chrome.action.getBadgeText({}),
  }));
  await popup.screenshot({ path: path.join(outDir, "popup_page.png") });
  await popup.click(".switch");
  await new Promise((r) => setTimeout(r, 300));
  const on = await sw.evaluate(async () => (await chrome.storage.local.get("enabled")).enabled);
  report.popup_toggle = off.enabled === false && off.badge === labels.badgeOff && on === true;
  console.log(report.popup_toggle ? "POPUP UI ✔" : "POPUP UI ✘", JSON.stringify(report.popup_ui));
  if (!report.popup_toggle) fail++;
  await popup.close();

  // warmup chạy nền lúc cài; đọc thời gian nạp mô hình thật
  for (let i = 0; i < 40; i++) {
    const { warmup_ms } = await sw.evaluate(() => chrome.storage.session.get("warmup_ms"));
    if (Number.isFinite(warmup_ms)) { report.cold_load_ms = warmup_ms; break; }
    await new Promise((r) => setTimeout(r, 150));
  }
  console.log(`Nạp mô hình nền (cold): ${report.cold_load_ms == null ? "KHÔNG ĐO ĐƯỢC" : report.cold_load_ms.toFixed(0) + " ms"}`);
  if (report.cold_load_ms == null) fail++;

  // gọi trực tiếp offscreen để đo độ trễ và thời gian nạp lần đầu
  const t0 = Date.now();
  const first = await sw.evaluate(async (u) => {
    await chrome.offscreen.createDocument({ url: "offscreen.html", reasons: ["WORKERS"], justification: "test" })
      .catch(() => {});
    return chrome.runtime.sendMessage({ target: "offscreen", type: "predict", url: u });
  }, phish[0].url);
  report.first_call_ms = Date.now() - t0;
  if (!validPrediction(first)) throw new Error(`First prediction invalid: ${JSON.stringify(first)}`);
  report.first_inference_ms = first.ms;
  console.log(`Lần đầu sau warmup: ${report.first_call_ms} ms ->`, JSON.stringify(first));

  const ms = [];
  const check = async (c) => {
    const r = await sw.evaluate((u) => chrome.runtime.sendMessage({ target: "offscreen", type: "predict", url: u }), c.url);
    if (!validPrediction(r) || !Number.isFinite(c.p_stack)) { fail++; console.log("LỖI", c.url, r); return; }
    report.n_predictions++;
    const d = Math.abs(r.p - c.p_stack);
    report.max_abs_diff = Math.max(report.max_abs_diff, d);
    if ((r.p >= threshold) !== (c.p_stack >= threshold) || r.isPhishing !== (r.p >= threshold)) {
      report.decision_flips++; fail++;
    }
    if (d > 1e-4) { fail++; console.log("LỆCH", c.url, r, c.p_stack); }
    ms.push(r.ms);
  };
  for (const c of [...phish, ...legit, ...cases.slice(0, 100)]) await check(c);
  ms.sort((a, b) => a - b);
  const q = (x) => ms[Math.min(ms.length - 1, Math.floor(x * ms.length))];
  report.p50_ms = q(0.5);
  report.p95_ms = q(0.95);
  report.p99_ms = q(0.99);
  console.log(`Suy luận trong offscreen (ms): p50=${report.p50_ms.toFixed(2)} p95=${report.p95_ms.toFixed(2)}`);

  const variant = "https://EXAMPLE.test:443/docs/../readme";
  const normalizedUrl = new URL(variant).href;
  const sdk = await PhishGuard.load();
  const sdkResult = await sdk.scan(variant);
  const browserResult = await sw.evaluate(url =>
    chrome.runtime.sendMessage({ target: "offscreen", type: "predict", url }), normalizedUrl);
  report.sdk_url_parity = validPrediction(browserResult)
    && Math.abs(sdkResult.score - browserResult.p) < 1e-4
    && sdkResult.threshold === browserResult.threshold && sdkResult.isPhishing === browserResult.isPhishing;
  if (!report.sdk_url_parity) fail++;

  // Complete each benign navigation and observe its automatic check before opening the next tab.
  const readChecks = () => sw.evaluate(async () =>
    (await chrome.storage.local.get("statistics")).statistics?.checks ?? 0);
  let expectedChecks = await readChecks();
  for (const c of legit.slice(0, 3)) {
    const page = await offlinePage(browser);
    const destination = new URL(c.url).href;
    const response = await page.goto(destination, { waitUntil: "domcontentloaded", timeout: 15000 });
    if (!response?.ok() || response.url() !== destination) {
      throw new Error(`Không tải được trang kiểm thử ${destination}`);
    }
    expectedChecks++;
    const deadline = performance.now() + 5000;
    let checks = await readChecks();
    while (checks < expectedChecks && performance.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 50));
      checks = await readChecks();
    }
    const allowed = checks === expectedChecks && page.url() === destination;
    console.log(allowed ? "CHO QUA ✔" : "KIỂM TRA TRANG LÀNH THẤT BẠI ✘", destination, "->", page.url());
    if (allowed) report.legit_allowed++; else fail++;
    await page.close();
  }
  report.legit_total = 3;

  // điều hướng thật
  for (const c of phish.slice(0, 3)) {
    const page = await offlinePage(browser);
    await page.goto(c.url, { waitUntil: "domcontentloaded", timeout: 15000 }).catch(() => {});
    await page.waitForSelector("#back", { timeout: 5000 });
    const blocked = page.url().startsWith(`chrome-extension://${id}/warning.html`);
    console.log(blocked ? "CHẶN ✔" : "KHÔNG CHẶN ✘", c.url.slice(0, 80));
    if (blocked) report.phish_blocked++; else fail++;
    await page.close();
  }
  report.phish_total = 3;

  // host nội bộ không bị cảnh báo
  const localPage = await offlinePage(browser);
  const localUrl = "http://localhost:3000/";
  const localResponse = await localPage.goto(localUrl, { waitUntil: "domcontentloaded", timeout: 5000 });
  await new Promise((r) => setTimeout(r, 300));
  report.local_allowed = localResponse?.ok() === true && localPage.url() === localUrl;
  console.log(report.local_allowed ? "CHO QUA LOCAL ✔" : "KIỂM TRA LOCAL THẤT BẠI ✘", localPage.url());
  if (!report.local_allowed) fail++;
  await localPage.close();

  // Giữ kết quả suy luận A, chuyển sang trang nội bộ B rồi mới trả A.
  const racePage = await offlinePage(browser);
  const raceUrl = phish.find(c => c.url.startsWith('https:')).url;
  await sw.evaluate(url => {
    const original = chrome.runtime.sendMessage.bind(chrome.runtime);
    globalThis.raceOriginal = original;
    globalThis.raceWaiting = false;
    chrome.runtime.sendMessage = async msg => {
      const result = await original(msg);
      if (msg.target === 'offscreen' && msg.url === url) {
        globalThis.raceWaiting = true;
        await new Promise(resolve => { globalThis.releaseRace = resolve; });
      }
      return result;
    };
  }, raceUrl);
  try {
    await racePage.goto(raceUrl, { waitUntil: 'domcontentloaded' });
    for (let i = 0; i < 100 && !(await sw.evaluate(() => globalThis.raceWaiting)); i++) {
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    if (!(await sw.evaluate(() => globalThis.raceWaiting))) throw new Error('Không giữ được suy luận chậm');
    await racePage.goto('http://localhost:3000/race-safe', { waitUntil: 'domcontentloaded' });
    await sw.evaluate(() => globalThis.releaseRace());
    await new Promise(resolve => setTimeout(resolve, 300));
    report.stale_prediction_ignored = racePage.url() === 'http://localhost:3000/race-safe';
    if (!report.stale_prediction_ignored) fail++;
  } finally {
    await sw.evaluate(() => {
      globalThis.releaseRace?.();
      chrome.runtime.sendMessage = globalThis.raceOriginal;
    });
    await racePage.close();
  }

  // The popup is opened as a tab in E2E. Supply the active URL, keeping real inference.
  const popupUrl = `chrome-extension://${id}/popup.html`;
  const warningUrl = `chrome-extension://${id}/warning.html`;
  const suspect = cases.find(c => c.url.startsWith('https:') && c.p_stack >= .9895 && c.p_stack < .9905);
  const riskPage = await offlinePage(browser);
  await riskPage.goto(suspect.url);
  const tabId = await sw.evaluate(async () => (await chrome.tabs.query({ active: true, currentWindow: true }))[0].id);
  const badge = () => sw.evaluate(id => chrome.action.getBadgeText({ tabId: id }), tabId);
  for (let i = 0; i < 50 && await badge() !== '?'; i++) await new Promise(resolve => setTimeout(resolve, 50));
  report.suspect_badge = (await badge()) === '?' && riskPage.url() === suspect.url;
  if (!report.suspect_badge) fail++;
  await riskPage.setViewport({ width: 344, height: 420 });
  await riskPage.evaluateOnNewDocument((url, id) => {
    chrome.tabs.query = async () => [{ url, id }];
  }, suspect.url, tabId);
  await riskPage.goto(popupUrl);
  await riskPage.waitForSelector('#pill.suspect', { timeout: 5000 });
  report.risk_popup = await riskPage.evaluate(() => {
    const pill = document.getElementById('pill');
    return { kind: pill.className, label: pill.textContent, score: document.getElementById('score').textContent };
  });
  if (report.risk_popup.kind !== 'pill suspect' || report.risk_popup.label !== labels.suspect
      || report.risk_popup.score !== labels.score || await badge() !== '') fail++;
  report.popup_signals = await riskPage.$eval('#signals', panel =>
    !panel.hidden && Boolean(panel.querySelector('#signals-list li') || !panel.querySelector('#signals-empty').hidden));
  if (!report.popup_signals) fail++;
  await new Promise(resolve => setTimeout(resolve, 300));
  await (await riskPage.$('main')).screenshot({ path: path.join(outDir, 'popup_suspect.png') });
  await riskPage.close();

  // Make the warning the only tab. Leaving must replace it without inheriting its history.
  const exitPage = await offlinePage(browser);
  for (const oldPage of await browser.pages()) {
    if (oldPage !== exitPage) await oldPage.close();
  }
  await exitPage.goto(legit[0].url);
  await exitPage.goto(raceUrl, { waitUntil: 'domcontentloaded' });
  await exitPage.waitForSelector('#back', { timeout: 5000 });
  const afterExit = [];
  exitPage.on('framenavigated', frame => {
    if (frame === exitPage.mainFrame()) afterExit.push(frame.url());
  });
  const closed = new Promise(resolve => exitPage.once('close', resolve));
  const replacement = browser.waitForTarget(target => target.type() === 'page'
    && target !== exitPage.target() && target.url() === 'about:blank', { timeout: 5000 });
  await exitPage.click('#back');
  const replacementPage = await (await replacement).page();
  await replacementPage.waitForFunction(() => document.readyState === 'complete', { timeout: 5000 });
  const exitHistory = await (await replacementPage.createCDPSession()).send('Page.getNavigationHistory');
  await Promise.race([closed, new Promise(resolve => setTimeout(resolve, 5000))]);
  report.safe_exit = exitPage.isClosed() && exitHistory.entries.length === 1
    && exitHistory.entries[0].url === 'about:blank' && !afterExit.some(url => /^https?:/.test(url));
  console.log('Safe exit', report.safe_exit, 'Risk UI', report.risk_popup, 'Badge', report.suspect_badge);
  if (!report.safe_exit) fail++;

  // Verify one-time and explicit session exceptions independently.
  const page = await offlinePage(browser);
  await page.setViewport({ width: 1280, height: 800 });
  await page.goto(phish[0].url, { waitUntil: "domcontentloaded", timeout: 15000 }).catch(() => {});
  await page.waitForSelector("#back", { timeout: 5000 });
  const warning = await page.evaluate(() => ({
    url: document.getElementById("url")?.textContent,
    prob: document.getElementById("prob")?.textContent,
    lang: document.documentElement.lang,
    heading: document.querySelector("h1")?.textContent,
    leave: document.getElementById("back")?.textContent,
    once: document.getElementById("go")?.textContent,
    signals: Array.from(document.querySelectorAll('#signals-list li'), item => item.textContent),
  }));
  const inspectedUrl = new URL(page.url()).searchParams.get('url');
  const original = new URL(phish[0].url), inspected = inspectedUrl && new URL(inspectedUrl);
  const sameTarget = inspected && original.hostname === inspected.hostname && original.pathname === inspected.pathname
    && original.search === inspected.search && (original.protocol === inspected.protocol
      || (original.protocol === 'http:' && inspected.protocol === 'https:'));
  report.warning_page = sameTarget && warning.url === inspectedUrl ? warning : null;
  console.log("Trang cảnh báo:", JSON.stringify(warning));
  if (!report.warning_page || warning.lang !== locale || warning.heading !== labels.warning
      || warning.leave !== labels.leave || warning.once !== labels.once || !warning.signals.includes(labels.signalIp)) fail++;
  report.warning_contrast = await checkTextContrast(page, '.target .label', '.target');
  await page.screenshot({ path: path.join(outDir, "warning_page.png"), fullPage: true });

  await page.click("#go");
  await page.waitForFunction(url => location.href === url, { timeout: 5000 }, inspectedUrl);
  report.allow_once = page.url() === inspectedUrl &&
    !(await sw.evaluate(async () => (await chrome.storage.session.get('allow')).allow));
  if (!report.allow_once) fail++;
  const other = await offlinePage(browser);
  await other.goto(inspectedUrl, { waitUntil: 'domcontentloaded' });
  await other.waitForSelector('#go', { timeout: 5000 });
  if (!other.url().startsWith(warningUrl)) fail++;
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#go', { timeout: 5000 });
  if (!page.url().startsWith(warningUrl)) fail++;
  await other.goto(raceUrl, { waitUntil: 'domcontentloaded' });
  await other.waitForSelector('#go', { timeout: 5000 });
  const grants = await Promise.all([page, other].map(warningPage => warningPage.evaluate(() =>
    chrome.runtime.sendMessage({ type: 'allow-session', url: document.getElementById('url').textContent }))));
  report.concurrent_grants = grants.every(grant => grant?.ok) && await sw.evaluate(async (first, second) => {
    const { allow = {} } = await chrome.storage.session.get('allow');
    return Object.keys(allow).length === 2 && Boolean(allow[first]) && Boolean(allow[second]);
  }, inspectedUrl, new URL(other.url()).searchParams.get('url'));
  const revoked = await other.evaluate(() => chrome.runtime.sendMessage({ type: 'revoke-session' }));
  if (!report.concurrent_grants || !revoked?.ok) fail++;
  await other.close();
  await page.bringToFront();
  await page.click('#session');
  if (await page.$eval('#go', button => button.textContent) !== labels.session) fail++;
  await page.click('#go');
  await page.waitForFunction(url => location.href === url, { timeout: 5000 }, inspectedUrl);
  const allow = await sw.evaluate(async () => (await chrome.storage.session.get("allow")).allow || {});
  report.allow_session = Boolean(allow[inspectedUrl]) && page.url() === inspectedUrl;
  if (!report.allow_session) fail++;
  const page2 = await offlinePage(browser);
  await page2.goto(inspectedUrl, { waitUntil: "domcontentloaded", timeout: 15000 }).catch(() => {});
  await new Promise((r) => setTimeout(r, 500));
  const blockedAgain = page2.url().startsWith(`chrome-extension://${id}/warning.html`);
  console.log('Once', report.allow_once, 'Session', report.allow_session, 'Blocked again', blockedAgain);
  if (blockedAgain || page2.url() !== inspectedUrl) fail++;
  // Visibility checks use requestAnimationFrame, which pauses in background tabs.
  await page.bringToFront();
  await page.goto(popupUrl, { waitUntil: 'domcontentloaded', timeout: 5000 });
  await page.waitForSelector('#revoke', { visible: true, timeout: 5000 });
  await page.click('#revoke');
  await page.waitForSelector('#revoke', { hidden: true, timeout: 5000 });
  await page2.bringToFront();
  await page2.reload({ waitUntil: 'domcontentloaded' });
  await page2.waitForSelector('#go', { timeout: 5000 });
  report.revoked = page2.url().startsWith(warningUrl);
  console.log('Revoked', report.revoked);
  if (!report.revoked) fail++;
  await page2.close();
  await page.bringToFront();

  // Hold a real success while a later request fails, then exercise manual reload.
  await sw.evaluate(heldUrl => {
    globalThis.originalSend = chrome.runtime.sendMessage.bind(chrome.runtime);
    globalThis.failedCalls = 0;
    globalThis.releaseOld = null;
    chrome.runtime.sendMessage = async msg => {
      if (msg.target !== 'offscreen') return globalThis.originalSend(msg);
      if (msg.url === heldUrl) {
        const result = await globalThis.originalSend(msg);
        await new Promise(resolve => { globalThis.releaseOld = resolve; });
        return result;
      }
      globalThis.failedCalls++;
      return { ok: false, error: 'Missing test model' };
    };
  }, legit[1].url);
  const oldResult = page.evaluate(url => chrome.runtime.sendMessage({ type: 'scan', url }), legit[1].url);
  try {
    for (let i = 0; i < 100 && !await sw.evaluate(() => Boolean(globalThis.releaseOld)); i++) {
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    if (!await sw.evaluate(() => Boolean(globalThis.releaseOld))) throw new Error('Could not hold the old prediction');
    await page.evaluate(async url => {
      chrome.tabs.query = async () => [{ url, id: (await chrome.tabs.getCurrent()).id }];
      await scan();
    }, legit[0].url);
    await page.waitForSelector('#retry', { visible: true, timeout: 5000 });
    report.degraded = await sw.evaluate(async () =>
      globalThis.failedCalls === 2 && await chrome.action.getBadgeText({}) === '!');
    if (!report.degraded) fail++;
    await sw.evaluate(() => globalThis.releaseOld());
    report.stale_health_ignored = (await oldResult)?.ok === false && await sw.evaluate(async () =>
      (await chrome.storage.session.get('health')).health === 'degraded' && await chrome.action.getBadgeText({}) === '!');
    if (!report.stale_health_ignored) fail++;
    console.log('Degraded', report.degraded, 'Ignored stale result', report.stale_health_ignored);
  } finally {
    await sw.evaluate(() => {
      globalThis.releaseOld?.();
      chrome.runtime.sendMessage = globalThis.originalSend;
    });
    await oldResult;
  }
  await page.click('#retry');
  await page.waitForSelector('#pill.safe', { timeout: 15000 });
  report.recovered = await sw.evaluate(async () =>
    (await chrome.storage.session.get('health')).health === 'protected' && await chrome.action.getBadgeText({}) === '');
  if (!report.recovered) fail++;
  console.log('Recovered', report.recovered);

  const dashboardTarget = browser.waitForTarget(target =>
    target.url() === `chrome-extension://${id}/dashboard.html`, { timeout: 5000 });
  await page.click('#dashboard-link');
  const dashboard = await (await dashboardTarget).page();
  await dashboard.bringToFront();
  await dashboard.setViewport({ width: 940, height: 720 });
  await dashboard.waitForFunction(() => {
    const model = document.getElementById('model');
    return /^[a-f0-9]{12}$/.test(model?.textContent) && !document.getElementById('reset').disabled;
  }, { timeout: 5000 });
  const statistics = await sw.evaluate(async () => (await chrome.storage.local.get('statistics')).statistics);
  report.dashboard = await dashboard.evaluate(() => ({
    title: document.querySelector('h2').textContent,
    checks: Number(document.getElementById('checks').textContent),
    warnings: Number(document.getElementById('warnings').textContent),
    badges: Number(document.getElementById('badges').textContent),
    attempts: Number(document.getElementById('automaticAttempts').textContent),
    skipped: Number(document.getElementById('automaticSkipped').textContent),
    failures: Number(document.getElementById('automaticFailures').textContent),
    timeouts: Number(document.getElementById('automaticTimeouts').textContent),
    average: document.getElementById('average').textContent,
    warningAverage: document.getElementById('warning-average').textContent,
  }));
  if (report.dashboard.title !== labels.dashboard || report.dashboard.checks !== statistics.checks
      || report.dashboard.warnings !== statistics.warnings || report.dashboard.badges !== statistics.badges
      || report.dashboard.checks < 3 || !report.dashboard.warnings || !report.dashboard.badges
      || !report.dashboard.average.endsWith(' ms')
      || !report.dashboard.warningAverage.endsWith(' ms')
      || report.dashboard.attempts !== statistics.automaticAttempts || !report.dashboard.attempts
      || report.dashboard.skipped !== statistics.automaticSkipped || !report.dashboard.skipped
      || report.dashboard.failures !== statistics.automaticFailures
      || report.dashboard.timeouts !== statistics.automaticTimeouts
      || Object.keys(statistics).sort().join(',') !== [
        'automaticAttempts', 'automaticFailures', 'automaticSkipped', 'automaticTimeouts', 'badges',
        'checks', 'timedChecks', 'timedWarnings', 'totalMs', 'totalWarningMs', 'warnings',
      ].join(',')
      || !Object.values(statistics).every(Number.isFinite)) fail++;
  await dashboard.screenshot({ path: path.join(outDir, 'dashboard.png'), fullPage: true });
  dashboard.once('dialog', dialog => dialog.accept());
  await dashboard.click('#reset');
  await dashboard.waitForFunction(() => document.getElementById('checks').textContent === '0'
    && document.getElementById('reset').disabled, { timeout: 5000 });
  report.dashboard_reset = await sw.evaluate(async () => !(await chrome.storage.local.get('statistics')).statistics);
  if (!report.dashboard_reset) fail++;
  console.log('Dashboard', report.dashboard, 'Reset', report.dashboard_reset);
  await dashboard.close();
  await page.close();
} finally {
  if (edge) await edge.close();
  else await browser.close();
}
fs.writeFileSync(path.join(outDir, `extension_check_${which}.json`), JSON.stringify(report, null, 1));
console.log(`Kết quả: ${outDir}`);
console.log(fail ? `THẤT BẠI (${fail} lỗi)` : "THÀNH CÔNG");
process.exitCode = fail ? 1 : 0;
