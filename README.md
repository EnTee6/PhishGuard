# PhishGuard

[![CI](https://github.com/EnTee6/PhishGuard/actions/workflows/ci.yml/badge.svg)](https://github.com/EnTee6/PhishGuard/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/EnTee6/PhishGuard)](https://github.com/EnTee6/PhishGuard/releases/latest)
[![License](https://img.shields.io/github/license/EnTee6/PhishGuard)](LICENSE)
![Manifest V3](https://img.shields.io/badge/Manifest-V3-4285F4?logo=googlechrome&logoColor=white)
![ONNX Runtime Web](https://img.shields.io/badge/ONNX_Runtime-Web_WASM-005CED?logo=onnx&logoColor=white)
![Python](https://img.shields.io/badge/Python-3.14-3776AB?logo=python&logoColor=white)
![Node.js](https://img.shields.io/badge/Node.js-24-339933?logo=nodedotjs&logoColor=white)

**PhishGuard** là tiện ích trình duyệt **Manifest V3** (Chrome / Edge) thử nghiệm giúp chấm điểm URL và cảnh báo website Phishing **hoàn toàn cục bộ trên thiết bị** — không gửi lịch sử duyệt web ra máy chủ bên ngoài.

Hệ thống kết hợp **Stacking Ensemble** gồm **XGBoost** + **Random Forest** (33 đặc trưng từ vựng URL, chạy qua **ONNX Runtime Web / WASM**) và **Linear SVM** (char 3–5 gram băm 65.536 chiều, chạy bằng **JavaScript**), tổng hợp qua meta-learner **Logistic Regression**.

> [!NOTE]
> Service worker kiểm tra URL của tab chính và chuyển hướng sang trang cảnh báo sau khi điều hướng được xác nhận. Trang đích có thể đã nhận yêu cầu mạng đầu tiên trước khi trang cảnh báo xuất hiện; tiện ích đóng vai trò lớp cảnh báo bổ sung, không thay thế bộ lọc tầng mạng/DNS.

---

## Giao diện (v1.1.2)

<table>
  <tr>
    <td align="center" width="38%">
      <img src="docs/screenshots/popup-v1.1.2.png" alt="Popup PhishGuard hiển thị kết quả quét URL" width="260" /><br />
      <sub><b>Popup:</b> kết quả quét tab hiện tại và điểm từng mô hình</sub>
    </td>
    <td align="center" width="62%">
      <img src="docs/screenshots/warning-v1.1.2.png" alt="Trang cảnh báo PhishGuard hiển thị URL giả lập và điểm cảnh báo" width="520" /><br />
      <sub><b>Trang cảnh báo:</b> hiển thị URL giả lập và xác suất khi đạt ngưỡng</sub>
    </td>
  </tr>
</table>

---

## Tải và cài đặt nhanh (v1.1.2)

Gói ZIP đã đóng gói sẵn mô hình ONNX và runtime WASM để cài trực tiếp:

1. Tải **[phishguard-1.1.2.zip](https://github.com/EnTee6/PhishGuard/releases/download/v1.1.2/phishguard-1.1.2.zip)** và giải nén vào một thư mục cố định.
2. Mở trang quản lý tiện ích: `chrome://extensions` (**Chrome**) hoặc `edge://extensions` (**Edge**).
3. Bật **Chế độ nhà phát triển** (**Developer mode**) → chọn **Tải tiện ích đã giải nén** (**Load unpacked**).
4. Chọn thư mục vừa giải nén (chứa tệp `manifest.json`), sau đó ghim biểu tượng PhishGuard lên thanh công cụ nếu cần.

*(Giữ nguyên thư mục đã giải nén tại vị trí đã chọn để trình duyệt tiếp tục nạp tiện ích. Tham khảo thêm hướng dẫn của [Chrome](https://developer.chrome.com/docs/extensions/get-started/tutorial/hello-world#load-unpacked) và [Edge](https://learn.microsoft.com/en-us/microsoft-edge/extensions-chromium/getting-started/extension-sideloading#locally-installing-and-running-an-extension).)*

---

## Kiến trúc & Hiệu năng

![Kiến trúc huấn luyện và suy luận của PhishGuard](docs/figures/kien_truc.png)

### Kết quả trên tập kiểm thử PhreshPhish (`168.060` URL, chia theo thời gian)

| Mô hình | Accuracy | Precision | Recall | F1-Score | ROC-AUC | AP (PR-AUC) | MCC |
|---|---:|---:|---:|---:|---:|---:|---:|
| XGBoost (33 đặc trưng URL) | 0.9186 | 0.9480 | 0.8696 | 0.9071 | 0.9662 | 0.9699 | 0.8374 |
| Random Forest (33 đặc trưng URL) | 0.8982 | 0.9195 | 0.8519 | 0.8844 | 0.9552 | 0.9554 | 0.7956 |
| Linear SVM (char 3–5 gram) | 0.9359 | 0.9554 | 0.9019 | 0.9279 | **0.9765** | 0.9786 | 0.8715 |
| Soft Voting (XGB + RF + SVM) | 0.9335 | **0.9587** | 0.8930 | 0.9246 | 0.9764 | **0.9790** | 0.8670 |
| **Stacking (XGB + RF + SVM → LR)** | **0.9419** | 0.9583 | **0.9127** | **0.9349** | 0.9754 | 0.9790 | **0.8834** |

* **Tại ngưỡng triển khai `0.993241`** (chọn trên tập validation theo mục tiêu FPR `0.1%`): **Recall `60.64%`** (`TP = 46.569`, `FN = 30.231`), **FPR `0.1074%`** (`FP = 98`, `TN = 91.162`), **Precision `99.79%`**, **Accuracy `81.95%`**.
* **Kiểm chứng triển khai v1.1.2:** khớp `417/417` mẫu parity đặc trưng (float32), sai lệch xác suất Python–JS lớn nhất `1.80e-7` (`0` đổi quyết định), `0/47` tên miền phổ biến bị chặn nhầm, đạt `13` unit test điều hướng và `7` unit test cache. Chi tiết xem [docs/REPORT.md](docs/REPORT.md) và [docs/verification.json](docs/verification.json).

---

## Cấu trúc dự án

```text
PhishGuard/
├── extension/              # Mã nguồn tiện ích Manifest V3 (background, offscreen, popup, warning, JS features/SVM)
├── outputs_export/         # Mô hình ONNX (xgb, rf), trọng số SVM n-gram, meta.json, metrics phát hành
├── tests/                  # Unit test điều hướng, parity Python-JS, ONNX Web, E2E Chrome/Edge, cache test
├── docs/                   # Báo cáo kỹ thuật, sơ đồ, ảnh chụp màn hình, chỉ số đối chiếu
├── licenses/               # Giấy phép bên thứ ba (ONNX Runtime Web)
├── phishing_stacking.py    # Benchmark stacking 3 seed trên PhiUSIIL
├── export_onnx.py          # Huấn luyện trên PhreshPhish và xuất ONNX / trọng số cho extension
├── build_extension.mjs     # Chép mô hình, WASM runtime và giấy phép vào extension/
└── package_extension.py    # Đóng gói ZIP phát hành cho GitHub Releases
```

---

## Build & Kiểm thử từ mã nguồn

Yêu cầu **Node.js 24** và **npm 11**. Mô hình đã xuất nằm sẵn trong `outputs_export/`.

```sh
npm ci
npm run build
npm test
npm audit
```

Sau khi chạy `npm run build`, có thể nạp trực tiếp thư mục `extension/` qua **Load unpacked** trên Chrome/Edge, hoặc đóng gói ZIP bằng `python package_extension.py`.

### Kiểm thử End-to-End trên trình duyệt

```sh
npm run test:e2e -- chrome
npm run test:e2e -- edge
```

* E2E sử dụng profile tạm và đáp ứng yêu cầu của tab bằng HTML cục bộ (không tải trang đích).
* Với **Edge**, cài [Microsoft Edge WebDriver](https://developer.microsoft.com/en-us/microsoft-edge/tools/webdriver/) khớp phiên bản trình duyệt rồi thêm vào `PATH` hoặc đặt biến môi trường `PHISHGUARD_EDGE_DRIVER`.
* Đặt `PHISHGUARD_BROWSER_PATH` nếu trình duyệt cài ở đường dẫn khác. Các mẫu parity công khai do nhóm tạo cùng một số trang chủ công cộng.

---

## Tái lập phần huấn luyện (Python)

Môi trường đối chiếu sử dụng **Python 3.14.3**.

```sh
python -m pip install -r requirements.txt
npm run test:cache
```

<details>
<summary><b>Xem hướng dẫn tải dữ liệu và chạy huấn luyện đầy đủ</b></summary>

1. Tải `PhiUSIIL_Phishing_URL_Dataset.csv` từ [UCI Machine Learning Repository](https://archive.ics.uci.edu/dataset/967/phiusiil+phishing+url+dataset) và đặt ở thư mục gốc.
2. Chạy `python download_phreshphish.py` để tải các cột URL từ [revision PhreshPhish đã ghim](https://huggingface.co/datasets/phreshphish/phreshphish/tree/dd3e82ce0bc80d30715e8bde350895e780a5416c).
3. Huấn luyện vào thư mục `reproduction/` để giữ nguyên mô hình phát hành trong `outputs_export/`:

```sh
python phishing_stacking.py --out reproduction/outputs_phiusiil --seeds 42 7 123 --a-seeds 42
python export_onnx.py --out reproduction/outputs_phresh
node tests/test_parity.mjs reproduction/outputs_phresh/feature_parity_cases.json
node tests/test_onnx_web.mjs reproduction/outputs_phresh
```

* Hai cache v2 được tạo tự động, lưu chuỗi URL dạng UTF-8 và dùng SHA-256 để xác minh dữ liệu nguồn, định dạng và thứ tự hàng. Nếu có cache cũ, truyền đường dẫn mới qua `--cache` và `--cache-ngram`.
* Các script `build_allowlist.py`, `eval_allowlist.py` và `probe_ngram.py` chạy trên Parquet và cache v2 qua `--data` và `--cache`. Thử nghiệm Tranco (chỉ phục vụ phân tích) cần snapshot ngoài repo đặt tại `top-1m.csv`.

</details>

---

## Tài liệu & Giấy phép

* **Tài liệu:** [Báo cáo kỹ thuật & sơ đồ](docs/REPORT.md) · [Chỉ số PhreshPhish](outputs_export/phresh_metrics.json) · [Biên bản kiểm chứng](docs/verification.json)
* **Mã nguồn PhishGuard:** phát hành theo [MIT License](LICENSE).
* **Dữ liệu tham chiếu:** PhiUSIIL và PhreshPhish được ghi nhận theo **CC BY 4.0** tại nguồn tương ứng; repo chỉ lưu hướng dẫn tải và kết quả tổng hợp.
* **Thư viện bên thứ ba:** ONNX Runtime Web 1.31.1 do Microsoft phát hành theo **MIT**; bước build tự động chép [giấy phép và thông báo bên thứ ba](licenses/onnxruntime-web/) vào gói tiện ích.
