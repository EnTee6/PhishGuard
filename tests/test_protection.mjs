import assert from "node:assert/strict";
import { test } from "node:test";
import { blockedHostname, blockRule, guardSitePattern } from "../extension/protection_settings.js";

test("the local blocklist accepts hostnames and scopes early blocks to navigation", () => {
  const host = blockedHostname(" Example.test. ");
  assert.equal(host, "example.test");
  assert.equal(blockedHostname("127.0.0.1"), "127.0.0.1");
  for (const invalid of ["https://example.test/", "*.example.test", "example.test:8080", "test"]) {
    assert.throws(() => blockedHostname(invalid), TypeError);
  }
  assert.deepEqual(blockRule([host]), {
    id: 1,
    priority: 1,
    action: { type: "block" },
    condition: { requestDomains: [host], resourceTypes: ["main_frame", "sub_frame"] },
  });
});

test("form protection requests only the selected site's scheme and hostname", () => {
  assert.equal(guardSitePattern("https://Example.test:8443/sign-in"), "https://example.test/*");
  assert.equal(guardSitePattern("http://127.0.0.1:8080/"), "http://127.0.0.1/*");
  for (const invalid of ["https://user@example.test/", "file:///tmp/index.html", "https://*.example.test/"]) {
    assert.throws(() => guardSitePattern(invalid), TypeError);
  }
});
