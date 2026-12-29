// node build_extension.mjs [thư mục export, mặc định outputs_export]
// Chép mô hình ONNX và runtime ONNX Runtime Web (chỉ backend WASM) vào extension/.
import fs from "fs";
import path from "node:path";
import { createHash } from "node:crypto";

const exp = process.argv[2] || "outputs_export";
const groups = [
  [exp, "extension/model", ["xgb.onnx", "rf.onnx", "ngram_w.bin", "meta.json", "feature_spec.json"]],
  ["node_modules/onnxruntime-web/dist", "extension/ort",
    ["ort.wasm.min.mjs", "ort-wasm-simd-threaded.mjs", "ort-wasm-simd-threaded.wasm"]],
  ["licenses/onnxruntime-web", "extension/ort", ["LICENSE", "ThirdPartyNotices.txt"]],
];
for (const [from, , files] of groups) {
  for (const file of files) fs.accessSync(path.join(from, file), fs.constants.R_OK);
}
for (const [from, to, files] of groups) {
  fs.mkdirSync(to, { recursive: true });
  for (const file of files) fs.copyFileSync(path.join(from, file), path.join(to, file));
}
// A stable identifier for the bundled model files, independent of extension version.
const modelHash = createHash("sha256");
for (const file of groups[0][2]) {
  modelHash.update(createHash("sha256").update(fs.readFileSync(path.join("extension/model", file))).digest());
}
fs.writeFileSync("extension/model/info.json", JSON.stringify({ id: modelHash.digest("hex").slice(0, 12) }) + "\n");
console.log("Đã chép mô hình và ONNX Runtime Web kèm giấy phép vào extension/");
