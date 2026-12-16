// ngram.js - SVM tuyến tính trên char n-gram băm, khớp sklearn HashingVectorizer
// (analyzer="char", alternate_sign=False, norm="l2", lowercase=False) + export_onnx.ngram_text().
import { canonicalUrl } from "./url_features.js";

const enc = new TextEncoder();

export function murmur3_32(bytes, seed = 0) {
  let h = seed | 0;
  const len = bytes.length;
  const nb = len >> 2;
  for (let i = 0; i < nb; i++) {
    let k = bytes[4 * i] | (bytes[4 * i + 1] << 8) | (bytes[4 * i + 2] << 16) | (bytes[4 * i + 3] << 24);
    k = Math.imul(k, 0xcc9e2d51); k = (k << 15) | (k >>> 17); k = Math.imul(k, 0x1b873593);
    h ^= k; h = (h << 13) | (h >>> 19); h = (Math.imul(h, 5) + 0xe6546b64) | 0;
  }
  let k = 0;
  const t = nb * 4;
  switch (len & 3) {
    case 3: k ^= bytes[t + 2] << 16; // falls through
    case 2: k ^= bytes[t + 1] << 8;  // falls through
    case 1:
      k ^= bytes[t];
      k = Math.imul(k, 0xcc9e2d51); k = (k << 15) | (k >>> 17); k = Math.imul(k, 0x1b873593);
      h ^= k;
  }
  h ^= len;
  h ^= h >>> 16; h = Math.imul(h, 0x85ebca6b); h ^= h >>> 13; h = Math.imul(h, 0xc2b2ae35); h ^= h >>> 16;
  return h | 0;
}

export function ngramText(url) {
  return canonicalUrl(url).toLowerCase();
}

// Trả về Map(chỉ số -> số lần), đã chuẩn hóa khoảng trắng như sklearn (\s\s+ -> " ").
export function hashedCounts(text, nFeatures, [lo, hi]) {
  const chars = Array.from(text.replace(/\s\s+/g, " "));
  const counts = new Map();
  for (let n = lo; n <= hi; n++) {
    for (let i = 0; i + n <= chars.length; i++) {
      const h = murmur3_32(enc.encode(chars.slice(i, i + n).join("")), 0);
      const idx = Math.abs(h) % nFeatures;
      counts.set(idx, (counts.get(idx) || 0) + 1);
    }
  }
  return counts;
}

// Xác suất phishing từ SVM n-gram: sigmoid(w . x / ||x||_2 + bias)
export function ngramProba(url, weights, cfg) {
  const counts = hashedCounts(ngramText(url), cfg.n_features, cfg.ngram_range);
  let dot = 0, sq = 0;
  for (const [i, c] of counts) { dot += weights[i] * c; sq += c * c; }
  const z = (sq > 0 ? dot / Math.sqrt(sq) : 0) + cfg.bias;
  return 1 / (1 + Math.exp(-z));
}
