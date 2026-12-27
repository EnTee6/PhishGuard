# PhishGuard

[![CI](https://github.com/EnTee6/PhishGuard/actions/workflows/ci.yml/badge.svg)](https://github.com/EnTee6/PhishGuard/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/EnTee6/PhishGuard)](https://github.com/EnTee6/PhishGuard/releases/latest)
[![License](https://img.shields.io/github/license/EnTee6/PhishGuard)](LICENSE)
![Manifest V3](https://img.shields.io/badge/Manifest-V3-4285F4?logo=googlechrome&logoColor=white)
![ONNX Runtime Web](https://img.shields.io/badge/ONNX_Runtime-Web_WASM-005CED?logo=onnx&logoColor=white)
![Python](https://img.shields.io/badge/Python-3.14-3776AB?logo=python&logoColor=white)
![Node.js](https://img.shields.io/badge/Node.js-24-339933?logo=nodedotjs&logoColor=white)

PhishGuard là tiện ích Manifest V3 thử nghiệm để chấm điểm URL và cảnh báo Phishing trên trình duyệt Chromium. XGBoost và Random Forest chạy qua ONNX Runtime Web. SVM tuyến tính xử lý char n-gram bằng JavaScript. Logistic Regression kết hợp ba đầu ra. Suy luận diễn ra trên thiết bị.

Service worker kiểm tra URL tab chính và chuyển hướng sang trang cảnh báo sau khi điều hướng được xác nhận. Trang đích có thể đã nhận yêu cầu trước khi trang cảnh báo xuất hiện.

## Tải và cài PhishGuard v1.1.2

1. [Tải trực tiếp phishguard-1.1.2.zip](https://github.com/EnTee6/PhishGuard/releases/download/v1.1.2/phishguard-1.1.2.zip) và giải nén vào một thư mục.
2. Trên **Chrome**, mở `chrome://extensions`. Trên **Edge**, mở `edge://extensions`.
3. Bật **Chế độ nhà phát triển** (**Developer mode**) rồi chọn **Tải tiện ích đã giải nén** (**Load unpacked**).
4. Chọn thư mục đã giải nén chứa tệp `manifest.json`. Sau khi PhishGuard xuất hiện trong danh sách tiện ích, mở menu **Tiện ích** để sử dụng hoặc ghim biểu tượng lên thanh công cụ.

Gói ZIP đã có mô hình và runtime để cài trực tiếp. Giữ thư mục đã giải nén tại vị trí đã chọn để trình duyệt có thể tiếp tục nạp tiện ích.

Xem thêm hướng dẫn nạp tiện ích cục bộ của [Chrome](https://developer.chrome.com/docs/extensions/get-started/tutorial/hello-world#load-unpacked) và [Edge](https://learn.microsoft.com/en-us/microsoft-edge/extensions-chromium/getting-started/extension-sideloading#locally-installing-and-running-an-extension).

## Giao diện PhishGuard v1.1.2

**Popup** hiển thị kết quả quét URL của tab hiện tại và điểm của từng mô hình.

![Popup PhishGuard hiển thị kết quả quét URL](docs/screenshots/popup-v1.1.2.png)

**Trang cảnh báo** hiển thị URL và điểm khi kết quả quét đạt ngưỡng cảnh báo. Ảnh dùng URL giả lập.

![Trang cảnh báo PhishGuard hiển thị URL giả lập và điểm cảnh báo](docs/screenshots/warning-v1.1.2.png)

## Build từ mã nguồn

Yêu cầu Node.js 24 và npm 11. Mô hình đã xuất được lưu trong `outputs_export/`.

```sh
npm ci
npm run build
npm test
npm audit
```

Mở `chrome://extensions` hoặc `edge://extensions`, bật chế độ nhà phát triển, chọn **Load unpacked** và mở thư mục `extension/`. Để tạo ZIP dùng cho GitHub Release, chạy `python package_extension.py` sau khi build.

```sh
npm run test:e2e -- chrome
npm run test:e2e -- edge
```

E2E sử dụng profile tạm và đáp ứng yêu cầu của tab bằng HTML cục bộ. Với Edge, cài [Microsoft Edge WebDriver](https://developer.microsoft.com/en-us/microsoft-edge/tools/webdriver/) cùng phiên bản trình duyệt, rồi thêm driver vào PATH hoặc đặt `PHISHGUARD_EDGE_DRIVER`. Đặt `PHISHGUARD_BROWSER_PATH` nếu trình duyệt ở vị trí khác. Các mẫu parity công khai do nhóm tạo cùng một số trang chủ công cộng.

## Tái lập phần huấn luyện

Môi trường đối chiếu dùng Python 3.14.3. Cài thư viện và chạy kiểm thử cache.

```sh
python -m pip install -r requirements.txt
npm run test:cache
```

1. Tải `PhiUSIIL_Phishing_URL_Dataset.csv` từ [UCI](https://archive.ics.uci.edu/dataset/967/phiusiil+phishing+url+dataset) và đặt ở thư mục gốc.
2. Chạy `python download_phreshphish.py` để lấy các cột URL từ [revision PhreshPhish đã ghim](https://huggingface.co/datasets/phreshphish/phreshphish/tree/dd3e82ce0bc80d30715e8bde350895e780a5416c). Lệnh chỉ yêu cầu các cột dùng trong thực nghiệm.
3. Huấn luyện vào `reproduction/` để giữ các mô hình phát hành trong `outputs_export/`.

```sh
python phishing_stacking.py --out reproduction/outputs_phiusiil --seeds 42 7 123 --a-seeds 42
python export_onnx.py --out reproduction/outputs_phresh
node tests/test_parity.mjs reproduction/outputs_phresh/feature_parity_cases.json
node tests/test_onnx_web.mjs reproduction/outputs_phresh
```

Hai cache v2 được tạo tự động. Cache lưu chuỗi URL dưới dạng UTF-8 và dùng SHA-256 để xác minh dữ liệu nguồn, định dạng và thứ tự hàng. Nếu có cache cũ, dùng đường dẫn mới qua `--cache` và `--cache-ngram`. Dữ liệu nguồn, cache và đầu ra huấn luyện có URL thật được giữ cục bộ.

Các script `build_allowlist.py`, `eval_allowlist.py` và `probe_ngram.py` chạy trên Parquet và cache v2 qua `--data` và `--cache`. Thử nghiệm Tranco cần snapshot ngoài repo đặt tại `top-1m.csv`. Danh sách này chỉ phục vụ phân tích.

## Kết quả và nguồn

- [Báo cáo kỹ thuật và sơ đồ](docs/REPORT.md)
- [Kết quả đánh giá PhreshPhish của mô hình phát hành](outputs_export/phresh_metrics.json)
- PhiUSIIL và PhreshPhish được ghi nhận là CC BY 4.0 tại nguồn tương ứng. Bộ tệp này cung cấp hướng dẫn lấy dữ liệu và các kết quả tổng hợp.
- ONNX Runtime Web 1.31.1 do Microsoft phát hành theo MIT. Build chép [giấy phép và thông báo bên thứ ba](licenses/onnxruntime-web/) vào tiện ích.
