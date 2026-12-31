let worker;
let nextId = 0;
const pending = new Map();

export function reset(error = new Error("Inference worker restarted")) {
  worker?.terminate();
  worker = undefined;
  for (const { reject } of pending.values()) reject(error);
  pending.clear();
}

export function predict(url) {
  if (!worker) {
    const instance = new Worker(new URL("./inference_worker.js", import.meta.url), { type: "module" });
    worker = instance;
    instance.onmessage = ({ data: { id, result } }) => {
      pending.get(id)?.resolve(result);
      pending.delete(id);
    };
    instance.onerror = event => {
      if (worker === instance) reset(new Error(event.message || "Inference worker failed"));
    };
  }
  const id = ++nextId;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    try {
      worker.postMessage({ id, url });
    } catch (error) {
      pending.delete(id);
      reject(error);
    }
  });
}
