# Báo cáo kỹ thuật PhishGuard

PhishGuard 1.1.2 chấm điểm URL cục bộ bằng XGBoost, Random Forest và SVM tuyến tính. Logistic Regression kết hợp ba xác suất. Bản 1.1.2 đóng gói bản quyền ONNX Runtime Web và dùng lại mô hình, ngưỡng và luồng cảnh báo của 1.1.1.

## Dữ liệu và mô hình

| Nhánh | Dữ liệu | Cách kiểm tra |
| --- | --- | --- |
| PhiUSIIL | 235.370 URL sau loại trùng | Chia theo Domain. So sánh B_own bằng seed 42, 7, 123. A_all chỉ dùng để tham chiếu. |
| PhreshPhish | 666.315 URL sau loại trùng | Train 372.381, validation 125.874, test 168.060. Chia theo thời gian. GroupKFold theo hostname trong tập train. |

![Hai nhánh thực nghiệm và bản triển khai](figures/quy_trinh_du_an.png)

Hai mô hình cây nhận 33 đặc trưng float32. SVM nhận char n-gram 3–5 băm vào 65.536 chiều, chuẩn hóa L2. Đầu ra SVM được hiệu chuẩn sigmoid. Ngưỡng được chọn trên validation PhreshPhish để hướng tới FPR 0,1%.

![Hai dạng biểu diễn URL](figures/trich_xuat.png)

## Luồng cảnh báo

Service worker kiểm tra điều hướng HTTP(S) của tab chính và gửi URL đủ điều kiện sang offscreen document. Offscreen trả kết quả cho service worker. Popup cũng dùng tuyến suy luận này khi quét theo yêu cầu.

![Kiến trúc huấn luyện và suy luận](figures/kien_truc.png)

URL nội bộ, bảo vệ đã tắt và ngoại lệ theo URL trong phiên đều được bỏ qua. Điểm đạt ngưỡng chỉ dẫn đến cảnh báo sau khi service worker xác nhận commit, lượt điều hướng, URL hiện tại và trạng thái bảo vệ. Điều hướng mới, URL đổi hoặc lỗi suy luận có thể làm lượt cũ kết thúc mà không hiện cảnh báo. Trang đích có thể đã nhận yêu cầu trước thời điểm tiện ích chuyển tab.

![Luồng cảnh báo và ngoại lệ](figures/luong_canh_bao.png)

## Kết quả mô hình phát hành

| Phép đo trên tập test PhreshPhish | Giá trị |
| --- | ---: |
| ROC-AUC của stacking | 0,9754 |
| Average Precision của stacking | 0,9790 |
| F1 tại ngưỡng 0,5 | 0,9349 |
| Ngưỡng vận hành | 0,993241 |
| Recall tại ngưỡng vận hành | 60,64% |
| FPR tại ngưỡng vận hành | 0,1074% |
| TP / FP / FN / TN tại ngưỡng vận hành | 46.569 / 98 / 30.231 / 91.162 |

Các tỷ lệ trên được đo trên tập test có 45,70% URL Phishing. Cách chia theo thời gian có thể giữ cùng hostname ở các tập khác nhau. Hiệu chuẩn sigmoid hiện dùng toàn bộ dự đoán ngoài fold trong tập train. Tập test được giữ riêng. Hiệu quả trên lưu lượng thật và trước các đợt thay đổi phân phối cần được đánh giá thêm.

## Tái lập và kiểm thử

Hướng dẫn chạy lại từ hai nguồn dữ liệu thật nằm trong [README](../README.md). Lần chạy lại PhiUSIIL khớp các chỉ số trên cả ba seed của B_own và seed 42 của A_all trong sai số dấu phẩy động. Trên PhreshPhish, lần chạy lại giữ nguyên ngưỡng và cả 168.060 quyết định. Bộ kiểm tra chuyển đổi ONNX đạt 0 quyết định sai khác trên 2.000 mẫu.

Bộ kiểm tra công khai đạt 417/417 ca parity. Gói ZIP 1.1.2 vượt qua E2E trên Chrome 159 và Edge 159. Mỗi trình duyệt chạy 108 lượt đối chiếu điểm cùng các ca điều hướng, popup và ngoại lệ trên nội dung HTML cục bộ. Hiệu quả phát hiện được đo riêng trên tập test có nhãn.

Kết quả thực nghiệm và kiểm thử của bản dựng nằm trong [biên bản xác minh](verification.json).
