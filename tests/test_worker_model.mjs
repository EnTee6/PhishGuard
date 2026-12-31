import assert from "node:assert/strict";
import { test } from "node:test";
import { predict, reset } from "../extension/worker_model.js";

test("the Firefox inference client correlates requests and recreates a failed worker", async t => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "Worker");
  const workers = [];
  t.after(() => {
    reset();
    if (previous) Object.defineProperty(globalThis, "Worker", previous);
    else delete globalThis.Worker;
  });
  globalThis.Worker = class {
    messages = [];
    constructor(url, options) {
      assert.equal(url.pathname.endsWith("/inference_worker.js"), true);
      assert.equal(options.type, "module");
      workers.push(this);
    }
    postMessage(message) { this.messages.push(message); }
    terminate() { this.terminated = true; }
    reply(message, result) { this.onmessage({ data: { id: message.id, result } }); }
  };

  const first = predict("https://first.example.test/");
  const second = predict("https://second.example.test/");
  const [old] = workers;
  assert.equal(workers.length, 1);
  old.reply(old.messages[1], "second result");
  old.reply(old.messages[0], "first result");
  assert.deepEqual(await Promise.all([first, second]), ["first result", "second result"]);

  const interrupted = predict("https://third.example.test/");
  old.onerror({ message: "test worker failure" });
  await assert.rejects(interrupted, /test worker failure/);
  assert.equal(old.terminated, true);

  const resumed = predict("https://fourth.example.test/");
  assert.equal(workers.length, 2);
  old.onerror({ message: "stale failure" });
  workers[1].reply(workers[1].messages[0], "new result");
  assert.equal(await resumed, "new result");

  const resetDuringCheck = predict("https://fifth.example.test/");
  reset();
  await assert.rejects(resetDuringCheck, /Inference worker restarted/);
  assert.equal(workers[1].terminated, true);
});
