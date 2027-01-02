import assert from "node:assert/strict";
import { once } from "node:events";
import { cp, mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

// Pregrant loopback in a disposable copy for the form permission prompt.
// Blocklist tests also run against the unchanged package with no host grants.
export async function withLoopbackPermission(extension, manifest) {
  const root = path.resolve("test-results");
  await mkdir(root, { recursive: true });
  const copy = await mkdtemp(path.join(root, "local-protection-"));
  await cp(extension, copy, { recursive: true });
  await writeFile(path.join(copy, "manifest.json"), JSON.stringify({
    ...manifest,
    host_permissions: ["http://127.0.0.1/*"],
  }), "utf8");
  return copy;
}

export async function verifyLocalProtection(browser, { dashboardUrl, testForms, navigate }) {
  const requests = [];
  const server = createServer((request, response) => {
    requests.push({ url: request.url, method: request.method });
    request.resume();
    response.writeHead(200, { "Content-Type": "text/html" });
    response.end("<title>Local protection test</title>");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = `http://127.0.0.1:${server.address().port}`;
  let dashboard, website;
  async function waitForElement(page, selector, visible = true) {
    const deadline = performance.now() + 5000;
    do {
      const found = await page.evaluate(query => Boolean(document.querySelector(query)), selector);
      if (found === visible) return;
      await delay(80);
    } while (performance.now() < deadline);
    throw new Error(`Timed out waiting for ${selector} to be ${visible ? "present" : "absent"}`);
  }

  async function click(page, selector) {
    await page.bringToFront();
    const point = await page.evaluate(query => {
      const target = document.querySelector(query);
      target.scrollIntoView({ block: "center" });
      const { x, y, width, height } = target.getBoundingClientRect();
      return [x + width / 2, y + height / 2];
    }, selector);
    await page.mouse.click(...point);
  }

  try {
    dashboard = await browser.newPage();
    await navigate(dashboard, dashboardUrl);
    await waitForElement(dashboard, "#blocklist-form button");
    const permissions = await dashboard.evaluate(() => (globalThis.browser ?? globalThis.chrome).permissions.getAll());
    assert.ok(permissions.permissions.includes("declarativeNetRequest"));
    assert.deepEqual(permissions.origins ?? [], testForms ? ["http://127.0.0.1/*"] : []);
    await dashboard.evaluate(() => {
      document.getElementById("blocked-host").value = "127.0.0.1";
    });
    await click(dashboard, "#blocklist-form button");
    await waitForElement(dashboard, "#blocklist-items li button");

    website = await browser.newPage();
    const blockedUrl = origin + "/preconnection-check";
    await dashboard.evaluate(url => {
      const event = (globalThis.browser ?? globalThis.chrome).webNavigation.onErrorOccurred;
      const watch = details => {
        if (details.frameId !== 0 || details.url !== url) return;
        globalThis.blocklistNavigationError = details.error;
        event.removeListener(watch);
      };
      event.addListener(watch);
    }, blockedUrl);
    try {
      await navigate(website, blockedUrl, true);
    } catch (error) {
      if (!/blocked|NS_ERROR|navigation aborted|failed to load/i.test(error.message)) throw error;
    }
    let navigationError;
    for (let i = 0; i < 50 && !navigationError; i++) {
      navigationError = await dashboard.evaluate(() => globalThis.blocklistNavigationError);
      if (!navigationError) await delay(80);
    }
    assert.ok(navigationError, "The browser must report a failed navigation to the blocked address");
    assert.equal(requests.some(({ url }) => url === "/preconnection-check"), false,
      "The server must never receive a blocked navigation");

    await click(dashboard, "#blocklist-items button");
    await waitForElement(dashboard, "#blocklist-items li", false);
    await navigate(website, blockedUrl);
    assert.ok(requests.some(({ url }) => url === "/preconnection-check"), "Removing a block restores navigation");
    console.log("Local blocklist passed");
    if (!testForms) return;

    await dashboard.evaluate(url => {
      document.getElementById("form-guard-site").value = url;
    }, origin);
    await click(dashboard, "#form-guard-form button");
    await waitForElement(dashboard, "#form-guard-sites li button");

    await navigate(website, origin + "/form");
    await website.evaluate(() => {
      const form = document.createElement("form");
      form.method = "post";
      form.action = "/submission";
      const field = document.createElement("input");
      field.type = "password";
      const submit = document.createElement("button");
      submit.id = "submit-test";
      submit.textContent = "Submit local test";
      form.append(field, submit);
      document.body.append(form);
    });
    await waitForElement(website, ".phishguard-form-notice");
    await click(website, "#submit-test");
    assert.equal(await website.evaluate(() => {
      const event = new SubmitEvent("submit", { bubbles: true, cancelable: true });
      return !document.querySelector("form").dispatchEvent(event);
    }), true, "Form protection must cancel the HTTP submit event");
    assert.equal(requests.some(({ url }) => url === "/submission"), false,
      "The protected form must not submit");

    await click(dashboard, "#form-guard-sites button");
    await waitForElement(website, ".phishguard-form-notice", false);
    await click(website, "#submit-test");
    for (let i = 0; i < 50 && !requests.some(({ url }) => url === "/submission"); i++) await delay(50);
    assert.ok(requests.some(({ url, method }) => url === "/submission" && method === "POST"),
      "Disabling form protection must stop enforcing it in an open tab");
    console.log("Opt-in form protection passed");
  } finally {
    try {
      await website?.close();
      await dashboard?.close();
    } finally {
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    }
  }
}
