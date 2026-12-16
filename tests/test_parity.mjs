// node tests/test_parity.mjs [đường dẫn feature_parity_cases.json]
import fs from "fs";
import path from "path";
import { urlFeatures, canonicalUrl } from "../extension/url_features.js";

const file = process.argv[2] || "tests/fixtures/feature_parity_cases.json";
const cases = JSON.parse(fs.readFileSync(file, "utf8"));
const spec = process.argv[3] || (process.argv[2] ? path.join(path.dirname(file), "feature_spec.json") : "outputs_export/feature_spec.json");
const names = JSON.parse(fs.readFileSync(spec, "utf8")).features;

let bad = 0;
const perFeature = new Array(names.length).fill(0);
for (const c of cases) {
  const o = canonicalUrl(c.url);
  if (c.origin !== undefined && o !== c.origin) { bad++; console.log("ORIGIN LỆCH:", JSON.stringify(c.url), o, c.origin); continue; }
  const f = urlFeatures(o);
  const mism = [];
  f.forEach((v, i) => {
    const a = Math.fround(v), b = Math.fround(c.features[i]);
    if (a !== b && !(Number.isNaN(a) && Number.isNaN(b))) { mism.push(i); perFeature[i]++; }
  });
  if (mism.length) {
    bad++;
    if (bad <= 15) console.log("LỆCH:", JSON.stringify(c.url), mism.map((i) => `${names[i]} js=${f[i]} py=${c.features[i]}`).join("; "));
  }
}
console.log(`Khớp ${cases.length - bad}/${cases.length} URL (33 đặc trưng, so ở float32)`);
perFeature.forEach((n, i) => { if (n) console.log(`  ${names[i]}: lệch ${n}`); });
process.exit(bad ? 1 : 0);
