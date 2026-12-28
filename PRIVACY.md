# PhishGuard privacy policy

**English** · [Tiếng Việt](#tiếng-việt)

This policy describes how the PhishGuard v1.2.0 browser extension handles data. Its single purpose is to score URLs on your device and warn about possible phishing.

## Data used by the extension

| Data | How PhishGuard uses it |
| --- | --- |
| HTTP(S) URL of a top-level navigation or the active tab you scan | Extracts URL features and calculates a risk score locally. The URL can include a path and query string. The extension does not read the page body, form inputs, cookies, or passwords. |
| Warning details | Shows the URL and score on a local extension page. Its address contains the flagged URL and score, so your browser may retain them in local navigation or recently closed tab history. |
| Automatic warning setting | Saves the setting in the browser's local extension storage. |
| User-approved exceptions and model status | Keeps one-time exceptions in worker memory. Session exceptions store the exact URL in session storage. Session storage also holds model status and warmup timing. |
| Clipboard | Copies the flagged URL only when you press **Copy URL**. |

The extension does not transmit scanned URLs, scores, exceptions, or settings to the developer, analytics services, or third parties. It runs bundled models and code without an account, ads, tracking, or an external scoring API. Websites still receive normal requests from your browser when you navigate to them.

## Chrome Web Store Limited Use

PhishGuard's use of data accessed through Chrome APIs complies with the [Chrome Web Store User Data Policy](https://developer.chrome.com/docs/webstore/program-policies/policies#limited-use), including its Limited Use requirements. PhishGuard uses the data on your device to score URLs, display warnings, and apply the exceptions you choose.

## Retention and controls

- A one-time exception is valid for up to 10 seconds and applies to the next qualifying navigation in that tab.
- Session exceptions are cleared when the browser restarts or the extension is reloaded, updated, disabled, or removed. Use **Clear session exceptions** in the popup to remove them during the session.
- The automatic warning setting remains in the browser profile until you clear extension data or uninstall PhishGuard. Browser history and clipboard contents are managed separately by the browser and operating system.

For privacy questions, contact the maintainer through the [PhishGuard repository](https://github.com/EnTee6/PhishGuard/issues). Avoid including private URLs, query strings, or screenshots with personal information.

## Tiếng Việt

Chính sách này mô tả cách tiện ích PhishGuard v1.2.0 xử lý dữ liệu. Tiện ích có một mục đích là chấm điểm URL trên thiết bị và cảnh báo nguy cơ phishing.

| Dữ liệu | Cách sử dụng |
| --- | --- |
| URL HTTP(S) của điều hướng tab chính hoặc của tab đang quét | Trích xuất đặc trưng URL và chấm điểm cục bộ. URL có thể chứa đường dẫn và chuỗi truy vấn. Tiện ích không đọc nội dung trang, dữ liệu biểu mẫu, cookie hay mật khẩu. |
| Chi tiết cảnh báo | Hiển thị URL và điểm trên trang nội bộ của tiện ích. Địa chỉ trang cảnh báo chứa URL và điểm, nên trình duyệt có thể giữ chúng trong lịch sử điều hướng cục bộ hoặc danh sách tab đã đóng. |
| Cài đặt cảnh báo tự động | Lưu trong bộ nhớ cục bộ của tiện ích trên trình duyệt. |
| Ngoại lệ do người dùng cấp và trạng thái mô hình | Ngoại lệ một lần nằm trong bộ nhớ của service worker. Ngoại lệ cả phiên lưu đúng URL trong bộ nhớ phiên. Bộ nhớ phiên còn lưu trạng thái mô hình và thời gian khởi tạo. |
| Clipboard | Chỉ sao chép URL cảnh báo khi bạn bấm **Sao chép URL**. |

Tiện ích không gửi URL đã quét, điểm, ngoại lệ hay cài đặt đến nhà phát triển, dịch vụ phân tích hoặc bên thứ ba. Mô hình và mã được đóng gói sẵn. Tiện ích không cần tài khoản, quảng cáo, theo dõi hay máy chủ chấm điểm. Website vẫn nhận các yêu cầu thông thường từ trình duyệt khi bạn truy cập.

### Giới hạn sử dụng dữ liệu của Chrome Web Store

PhishGuard sử dụng dữ liệu truy cập qua API của Chrome theo [Chính sách dữ liệu người dùng của Chrome Web Store](https://developer.chrome.com/docs/webstore/program-policies/policies#limited-use), bao gồm các yêu cầu Giới hạn sử dụng (Limited Use). PhishGuard chỉ dùng dữ liệu trên thiết bị để chấm điểm URL, hiển thị cảnh báo và áp dụng các ngoại lệ bạn chọn.

Ngoại lệ một lần có hiệu lực tối đa 10 giây và chỉ áp dụng cho lượt điều hướng phù hợp kế tiếp trong tab đó. Ngoại lệ cả phiên bị xóa khi trình duyệt khởi động lại hoặc tiện ích được tải lại, cập nhật, tắt hay gỡ cài đặt. Bạn có thể bấm **Xóa ngoại lệ trong phiên** ngay trong popup. Cài đặt cảnh báo tự động lưu trong hồ sơ trình duyệt cho đến khi bạn xóa dữ liệu tiện ích hoặc gỡ PhishGuard. Lịch sử và clipboard do trình duyệt và hệ điều hành quản lý riêng.

Bạn có thể gửi câu hỏi về quyền riêng tư qua [kho mã PhishGuard](https://github.com/EnTee6/PhishGuard/issues). Vui lòng che URL riêng tư, chuỗi truy vấn và thông tin cá nhân trong ảnh chụp.
