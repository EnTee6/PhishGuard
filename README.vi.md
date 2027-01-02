# PhishGuard

[English](README.md) · **Tiếng Việt**

[![CI](https://github.com/EnTee6/PhishGuard/actions/workflows/ci.yml/badge.svg)](https://github.com/EnTee6/PhishGuard/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/EnTee6/PhishGuard)](https://github.com/EnTee6/PhishGuard/releases/latest)
[![License](https://img.shields.io/github/license/EnTee6/PhishGuard)](LICENSE)
![Manifest V3](https://img.shields.io/badge/Manifest-V3-4285F4?logo=googlechrome&logoColor=white)
![ONNX Runtime Web](https://img.shields.io/badge/ONNX_Runtime-Web_WASM-005CED?logo=onnx&logoColor=white)
![Python](https://img.shields.io/badge/Python-3.14-3776AB?logo=python&logoColor=white)
![Node.js](https://img.shields.io/badge/Node.js-24-339933?logo=nodedotjs&logoColor=white)

**PhishGuard** là tiện ích **Manifest V3** thử nghiệm cho Chrome, Edge và Firefox. Tiện ích chấm điểm URL và cảnh báo nguy cơ phishing **cục bộ trên thiết bị**, không gửi lịch sử duyệt web ra máy chủ bên ngoài.

Hệ thống kết hợp **Stacking Ensemble** gồm **XGBoost** + **Random Forest** (33 đặc trưng từ vựng URL, chạy qua **ONNX Runtime Web / WASM**) và **Linear SVM** (char 3–5 gram băm 65.536 chiều, chạy bằng **JavaScript**), tổng hợp qua meta-learner **Logistic Regression**.

> [!NOTE]
> Service worker kiểm tra URL của tab chính và chuyển hướng sang trang cảnh báo sau khi điều hướng được xác nhận. Trang đích có thể đã nhận yêu cầu mạng đầu tiên trước khi trang cảnh báo xuất hiện; tiện ích đóng vai trò lớp cảnh báo bổ sung, không thay thế bộ lọc tầng mạng/DNS.

---

## Giao diện

Tiện ích dùng tiếng Việt khi trình duyệt đặt tiếng Việt. Giao diện dùng tiếng Anh với các ngôn ngữ khác.

<table>
  <tr>
    <td align="center" width="38%">
      <img src="docs/screenshots/popup-v1.2.0-vi.png" alt="Popup PhishGuard đánh dấu URL có điểm 99% là đáng ngờ" width="260" /><br />
      <sub>Popup hiển thị mức rủi ro của tab hiện tại</sub>
    </td>
    <td align="center" width="62%">
      <img src="docs/screenshots/warning-v1.2.0-vi.png" alt="Trang cảnh báo PhishGuard hiển thị URL giả lập và lựa chọn ngoại lệ" width="520" /><br />
      <sub>Trang cảnh báo hiển thị điểm rủi ro và phạm vi ngoại lệ</sub>
    </td>
  </tr>
</table>

Ảnh chụp giao diện v1.2.0.

Điểm mô hình giúp xếp hạng rủi ro. Điểm 99% chưa cho biết xác suất phishing trong lưu lượng thực tế. Khi bật cảnh báo tự động, tiện ích áp dụng các mức sau cho URL đủ điều kiện.

| Điểm mô hình | Mức hiển thị | Hành động |
| --- | --- | --- |
| Dưới 50% | Điểm URL thấp | Hiển thị trong popup |
| Từ 50% đến dưới 90% | Cần lưu ý | Hiển thị trong popup |
| Từ 90% đến dưới ngưỡng cảnh báo | Đáng ngờ | Thêm dấu `?` trên biểu tượng của tab |
| Đạt ngưỡng cảnh báo (xấp xỉ 99,324%) | Rủi ro cao | Chuyển sang trang cảnh báo |

**Rời trang này** mở một tab trống mới và đóng tab cảnh báo. Lịch sử của tab mới bắt đầu từ trang trống. **Tiếp tục một lần** chỉ áp dụng cho lượt mở URL đó trong tab hiện tại. Ngoại lệ trong phiên ở v2.1.0 áp dụng cho đúng URL trên mọi tab trong 30 phút và có thể xóa trong popup. Quét thủ công áp dụng được cho cả URL có ngoại lệ và URL nội bộ.

Dấu `!` báo lượt kiểm tra lỗi hoặc hết thời gian. Bạn có thể mở popup và chọn **Tải lại mô hình**. Luồng tự động thử phục hồi mô hình sau một khoảng nghỉ. Nhãn `TẮT` cho biết người dùng đã tắt cảnh báo tự động.

### Dấu hiệu URL và thống kê cục bộ trong v1.3.0

- Khi URL bị đánh giá đáng ngờ hoặc rủi ro cao, tiện ích mô tả các dấu hiệu quan sát được, chẳng hạn dùng địa chỉ IP làm máy chủ hoặc mã hóa ký tự trong đường dẫn hay truy vấn. Các dấu hiệu này mô tả cấu trúc URL và không định lượng đóng góp của từng dấu hiệu vào điểm mô hình.
- Mở **Bảng thống kê cục bộ** từ popup để xem tổng lượt kiểm tra thành công, số trang cảnh báo đã mở và số lần hiện dấu đáng ngờ. Bảng còn hiển thị thời gian suy luận trung bình, trạng thái bảo vệ, mã mô hình và số ngoại lệ đang dùng trong phiên.

Số liệu tính theo lượt chấm điểm, gồm kiểm tra tự động và thủ công. Một URL có thể được kiểm tra nhiều lần. Cảnh báo chỉ được đếm khi trình duyệt xác nhận đã chuyển sang trang cảnh báo. Tiện ích giữ số liệu tổng hợp qua các lần khởi động và bỏ qua cửa sổ ẩn danh. **Xóa số liệu thống kê** đặt lại bộ đếm và loại bỏ các lượt kiểm tra đang chạy. Xem [chính sách riêng tư](PRIVACY.md#tiếng-việt).

Khi bạn cho phép PhishGuard chạy trong Chrome Ẩn danh hoặc Edge InPrivate, tiện ích hỗ trợ kiểm tra thủ công và cảnh báo tự động tại đó. Cửa sổ ẩn danh chỉ có lựa chọn **Tiếp tục một lần**. Ngoại lệ cả phiên và bảng thống kê chỉ có ở cửa sổ thông thường.

### Bảo vệ tùy chọn trong v2.1.0

- Mở bảng thống kê và dùng **Chặn trước khi kết nối** để thêm tên máy chủ. Trình duyệt dùng quyền chặn yêu cầu khai báo lúc cài đặt để chặn tên đó và các tên miền con trong tab lẫn trang nhúng. Danh sách ban đầu trống và hoạt động độc lập với cảnh báo tự động.
- Dùng **Bảo vệ biểu mẫu đăng nhập** để chọn từng trang web, cấp quyền rồi tải lại trang. PhishGuard kiểm tra cấu trúc biểu mẫu cục bộ, báo khi đích đăng nhập khác nguồn và chặn lượt gửi biểu mẫu mật khẩu thông thường qua kết nối thiếu an toàn. Khung nhúng được kiểm tra ở các trang đã cấp quyền. Các lượt truyền dữ liệu do mã trang tự quản lý nằm ngoài phạm vi này.
- Bảng thống kê hiển thị lượt kiểm tra tự động bắt đầu, lượt bỏ qua, lỗi, timeout và thời gian trung bình từ sự kiện điều hướng đến lúc hiện cảnh báo. PhishGuard dành tối đa 15 giây để ra quyết định và yêu cầu mở cảnh báo.

---

## Tải và cài đặt nhanh

Bạn có thể cài miễn phí PhishGuard v2.2.0 từ GitHub. Chọn gói mặc định dành cho trình duyệt của bạn để dùng hằng ngày.

| Trình duyệt | ZIP mặc định | ZIP candidate chỉ để thử nghiệm |
| --- | --- | --- |
| Chrome và Edge | [phishguard-2.2.0.zip](https://github.com/EnTee6/PhishGuard/releases/download/v2.2.0/phishguard-2.2.0.zip) | [phishguard-2.2.0-candidate.zip](https://github.com/EnTee6/PhishGuard/releases/download/v2.2.0/phishguard-2.2.0-candidate.zip) |
| Firefox 140+ | [phishguard-2.2.0-firefox.zip](https://github.com/EnTee6/PhishGuard/releases/download/v2.2.0/phishguard-2.2.0-firefox.zip) | [phishguard-2.2.0-firefox-candidate.zip](https://github.com/EnTee6/PhishGuard/releases/download/v2.2.0/phishguard-2.2.0-firefox-candidate.zip) |

Cả hai gói có đuôi `-candidate.zip` đều dùng mô hình thử nghiệm và **chỉ dành cho việc kiểm thử**. [Kết quả đối chiếu mô hình](MODEL_CARD.md#v220-experimental-candidate)

### Chrome và Edge

1. Tải ZIP dành cho Chrome và Edge ở bảng trên rồi giải nén vào một thư mục cố định.
2. Mở trang quản lý tiện ích. Trên **Chrome**, nhập `chrome://extensions`. Trên **Edge**, nhập `edge://extensions`.
3. Bật **Chế độ nhà phát triển** (**Developer mode**), bấm **Tải tiện ích đã giải nén** (**Load unpacked**), rồi chọn đúng thư mục chứa trực tiếp tệp `manifest.json`.
4. Mở menu **Tiện ích** của trình duyệt và ghim PhishGuard để mở nhanh.

Giữ nguyên thư mục đã giải nén để trình duyệt tiếp tục nạp tiện ích. Xem hướng dẫn chính thức của [Chrome](https://developer.chrome.com/docs/extensions/get-started/tutorial/hello-world#load-unpacked) và [Edge](https://learn.microsoft.com/en-us/microsoft-edge/extensions-chromium/getting-started/extension-sideloading#locally-installing-and-running-an-extension).

### Firefox

1. Tải ZIP dành cho Firefox ở bảng trên.
2. Mở `about:debugging#/runtime/this-firefox` rồi chọn **Load Temporary Add-on**.
3. Chọn tệp ZIP vừa tải.

Bản Firefox chỉ chạy trong cửa sổ thông thường. Sau khi khởi động lại Firefox, bạn cần nạp lại ZIP. [Hướng dẫn cài tạm trên Firefox](https://extensionworkshop.com/documentation/develop/temporary-installation-in-firefox/)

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
* **Kiểm chứng v1.1.3** đạt 25 kiểm thử nền, 10 kiểm thử popup và 7 kiểm thử cache. Có 417/417 mẫu khớp đặc trưng (float32), sai lệch điểm Python–JS lớn nhất `1.80e-7`, 0 quyết định thay đổi và 0/47 tên miền phổ biến đạt ngưỡng chuyển trang. Xem [báo cáo kiểm thử](docs/REPORT.md).

---

## Cấu trúc dự án

```text
PhishGuard/
├── extension/              # Mã nguồn tiện ích Manifest V3 (background, offscreen, popup, warning, JS features/SVM)
├── sdk/                    # SDK JavaScript chạy cục bộ
├── cli/                    # Công cụ dòng lệnh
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
python -I tests/test_export_cache.py
npm audit
```

Kiểm thử cache cần môi trường Python có các gói trong `requirements.txt`. Sau khi chạy `npm run build`, có thể nạp trực tiếp thư mục `extension/` qua **Load unpacked** trên Chrome/Edge, hoặc đóng gói ZIP bằng `python package_extension.py`.

### Kiểm thử End-to-End trên trình duyệt

```sh
npm run test:e2e -- chrome extension en
npm run test:e2e -- chrome extension vi
npm run test:e2e -- edge extension en
npm run test:e2e -- edge extension vi
npm run test:e2e:incognito -- chrome extension
npm run test:e2e:incognito -- edge extension
```

* E2E sử dụng profile tạm và đáp ứng yêu cầu của tab bằng HTML cục bộ (không tải trang đích).
* Cả hai bộ E2E trên **Edge** cần [Microsoft Edge WebDriver](https://developer.microsoft.com/en-us/microsoft-edge/tools/webdriver/) khớp phiên bản trình duyệt trên `PATH` hoặc trong `PHISHGUARD_EDGE_DRIVER`. Bài kiểm thử ẩn danh bật quyền trong hồ sơ tạm và xác minh các lượt kiểm tra riêng tư không làm thay đổi thống kê hay ngoại lệ của cửa sổ thường.
* Đặt `PHISHGUARD_BROWSER_PATH` nếu trình duyệt cài ở đường dẫn khác. Các mẫu parity công khai do nhóm tạo cùng một số trang chủ công cộng.

### Đóng gói tiện ích từ mã nguồn

```sh
npm run build
python package_extension.py
python package_extension.py --browser firefox
python package_extension.py --candidate
python package_extension.py --browser firefox --candidate
```

## SDK JavaScript và CLI

Mã nguồn v1.4.0 có SDK và CLI cho Node.js 24. Sau khi chạy `npm ci`, bạn có thể chạy CLI từ thư mục dự án hoặc dùng SDK trong một mô-đun ES tại đó.

```sh
node cli/scan.mjs "https://example.test/"
```

```js
import { PhishGuard } from "phishguard";

const detector = await PhishGuard.load();
const { score, threshold, isPhishing } = await detector.scan("https://example.test/");
```

Đầu vào là URL HTTP(S) tuyệt đối. SDK chuẩn hóa URL theo cùng quy tắc với trình duyệt rồi chấm điểm ngay trên thiết bị, không truy cập trang đích. CLI in cùng các trường ở định dạng JSON và nhận một URL qua đầu vào chuẩn khi dùng `--stdin`. Lượt kiểm tra thành công trả mã thoát 0 với cả hai kết quả phân loại. Nếu có lỗi, mã thoát khác 0.

### Benchmark theo tháng

Sau khi cài các gói Python, chạy `python download_phreshphish.py` để lấy bản dữ liệu cố định, rồi chạy `python benchmark_temporal.py --data phreshphish_urls.parquet`. Lệnh dùng điểm đã lưu của tập kiểm thử để tính kết quả chung và theo từng tháng ở ngưỡng cảnh báo đang dùng. Xem [kết quả và giới hạn trong model card](MODEL_CARD.md#monthly-test-cohorts).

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

* [Chính sách riêng tư](PRIVACY.md#tiếng-việt) · [Đóng góp](CONTRIBUTING.md) · [Báo lỗi bảo mật](SECURITY.md) · [Model Card](MODEL_CARD.md) · [Changelog](CHANGELOG.md) · [Chuẩn bị Chrome Web Store](docs/CHROME_WEB_STORE.md)

* **Tài liệu:** [Báo cáo kỹ thuật & sơ đồ](docs/REPORT.md) · [Chỉ số PhreshPhish](outputs_export/phresh_metrics.json) · [Biên bản kiểm chứng](docs/verification.json)
* **Mã nguồn PhishGuard:** phát hành theo [giấy phép MIT](LICENSE), có kèm bản sao trong gói ZIP.
* **Dữ liệu tham chiếu:** PhiUSIIL và PhreshPhish được ghi nhận theo **CC BY 4.0** tại nguồn tương ứng; repo chỉ lưu hướng dẫn tải và kết quả tổng hợp.
* **Thư viện bên thứ ba:** ONNX Runtime Web 1.31.1 do Microsoft phát hành theo **MIT**; bước build tự động chép [giấy phép và thông báo bên thứ ba](licenses/onnxruntime-web/) vào gói tiện ích.
