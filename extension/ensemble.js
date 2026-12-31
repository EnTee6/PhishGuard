// ensemble.js
// Suy luận stacking: XGBoost + Random Forest (ONNX) + SVM tuyến tính trên char n-gram (JS) -> meta Logistic Regression.
// Dùng chung cho extension (offscreen.js) và kiểm thử Node.
import { urlFeatures, canonicalUrl } from "./url_features.js";
import { ngramProba } from "./ngram.js";

const sigmoid = (z) => 1 / (1 + Math.exp(-z));

export class PhishEnsemble {
  constructor(ort, sessions, meta, ngramWeights) {
    this.ort = ort;
    this.sessions = sessions;       // {xgb, rf}
    this.meta = meta;
    this.ngramWeights = ngramWeights;
  }

  // readBytes(name) -> Promise<Uint8Array | ArrayBuffer>
  static async load(ort, readBytes) {
    const meta = JSON.parse(new TextDecoder().decode(await readBytes("meta.json")));
    const threshold = meta["threshold_fpr_0.1pct"];
    if (!Number.isFinite(threshold) || threshold <= 0 || threshold > 1) throw new Error("Invalid threshold");
    const epsilon = meta.logit_epsilon;
    if ((epsilon !== undefined || meta.model_version === "2.0.0")
        && (!Number.isFinite(epsilon) || epsilon <= 0 || epsilon >= 0.5)) {
      throw new Error("Invalid fusion logit epsilon");
    }
    const inputCount = Array.isArray(meta.models) ? meta.models.length * (epsilon === undefined ? 1 : 2) : 0;
    if (!inputCount || !Array.isArray(meta.coef) || meta.coef.length !== inputCount
        || !meta.coef.every(Number.isFinite) || !Number.isFinite(meta.intercept)) {
      throw new Error("Invalid fusion coefficients or intercept");
    }
    const sessions = {};
    for (const name of meta.onnx_models) {
      const bytes = new Uint8Array(await readBytes(`${name}.onnx`));
      sessions[name] = await ort.InferenceSession.create(bytes, { executionProviders: ["wasm"] });
    }
    const raw = new Uint8Array(await readBytes(meta.ngram.weights_file));
    if (raw.byteLength !== meta.ngram.n_features * Float32Array.BYTES_PER_ELEMENT) {
      throw new Error("Invalid n-gram weights");
    }
    const ngramWeights = new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength));
    return new PhishEnsemble(ort, sessions, meta, ngramWeights);
  }

  async _onnxProba(name, features) {
    const s = this.sessions[name];
    const input = new this.ort.Tensor("float32", Float32Array.from(features), [1, features.length]);
    const out = await s.run({ [s.inputNames[0]]: input });
    const t = out.probabilities ?? out[s.outputNames.find((n) => out[n].dims.length === 2 && out[n].dims[1] === 2)];
    return Number(t.data[1]);
  }

  // Trả về {p, isPhishing, base:{xgb,rf,svm}}
  async predict(url) {
    const full = canonicalUrl(url);
    const features = urlFeatures(full);
    const base = {};
    for (const name of this.meta.models) {
      base[name] = name === "svm"
        ? ngramProba(full, this.ngramWeights, this.meta.ngram)
        : await this._onnxProba(name, features);
    }
    const inputs = this.meta.models.map(name => base[name]);
    const epsilon = this.meta.logit_epsilon;
    if (epsilon !== undefined) {
      const logits = inputs.map(score => {
        const clipped = Math.min(1 - epsilon, Math.max(epsilon, score));
        return Math.log(clipped / (1 - clipped));
      });
      inputs.push(...logits);
    }
    let z = this.meta.intercept;
    inputs.forEach((value, i) => { z += this.meta.coef[i] * value; });
    const p = sigmoid(z);
    if (!Number.isFinite(p)) throw new Error("Invalid model score");
    return { p, isPhishing: p >= this.meta["threshold_fpr_0.1pct"], base };
  }
}
