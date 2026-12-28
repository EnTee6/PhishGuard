# Báo cáo kỹ thuật PhishGuard

PhishGuard 1.1.3 chấm điểm URL cục bộ bằng XGBoost, Random Forest và SVM tuyến tính. Logistic Regression kết hợp đầu ra của ba mô hình. Bản 1.1.3 giữ nguyên mô hình và ngưỡng chuyển trang của 1.1.2.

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

Tiện ích bỏ qua kiểm tra tự động cho URL nội bộ, khi người dùng tắt bảo vệ hoặc khi có ngoại lệ hợp lệ. Điểm đạt ngưỡng chỉ dẫn đến cảnh báo sau khi service worker xác nhận commit, lượt điều hướng, URL hiện tại và trạng thái bảo vệ. Điều hướng mới, URL đổi hoặc lỗi suy luận có thể làm lượt cũ kết thúc mà không hiện cảnh báo. Trang đích có thể đã nhận yêu cầu trước thời điểm tiện ích chuyển tab.

Popup dùng hai mốc hiển thị thử nghiệm 0,5 và 0,9. Trong tập validation, tỷ lệ URL có nhãn phishing lần lượt là 6,67% dưới 0,5, 64,28% từ 0,5 đến dưới 0,9 và 92,87% từ 0,9 đến dưới ngưỡng chuyển trang. Nhóm cuối được đánh dấu `?` theo tab. Các tỷ lệ này phụ thuộc vào tập dữ liệu.

Nút rời trang mở tab mới tại `about:blank` trước khi đóng tab cảnh báo. Tab mới có lịch sử riêng. Quyền tiếp tục một lần hết hiệu lực sau 10 giây nếu chưa dùng và chỉ áp dụng cho lượt điều hướng chính kế tiếp đến đúng URL trong cùng tab. Chỉ khi người dùng chọn rõ phạm vi phiên, tiện ích mới lưu ngoại lệ theo URL vào `chrome.storage.session`. Service worker tuần tự hóa việc cấp và thu hồi ngoại lệ toàn phiên.

Khi yêu cầu suy luận thất bại, service worker tạo lại offscreen document và thử lại một lần. Nếu vẫn lỗi, tiện ích hiển thị `!` và cho phép tải lại mô hình qua popup. Trong lúc lỗi, điều hướng tiếp tục mà không có kết quả chấm điểm. Kết quả từ phiên bản offscreen document đã thay thế không được dùng để cập nhật trạng thái hoặc cảnh báo.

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

Hướng dẫn chạy lại từ hai nguồn dữ liệu thật nằm trong [README tiếng Việt](../README.vi.md#tái-lập-phần-huấn-luyện-python). Lần chạy lại PhiUSIIL khớp các chỉ số trên cả ba seed của B_own và seed 42 của A_all trong sai số dấu phẩy động. Trên PhreshPhish, lần chạy lại giữ nguyên ngưỡng và cả 168.060 quyết định. Bộ kiểm tra chuyển đổi ONNX đạt 0 quyết định sai khác trên 2.000 mẫu.

Bộ kiểm tra công khai đạt 417/417 ca parity. Gói ZIP 1.1.3 sau giải nén vượt qua E2E trên Chrome 159 và Edge 159. Mỗi trình duyệt chạy 108 lượt đối chiếu điểm, không có quyết định thay đổi. Các ca kiểm thử dùng HTML cục bộ, gồm điểm 99% trên popup, dấu hỏi theo tab, rời trang cảnh báo, ngoại lệ một lần và cả phiên, thu hồi ngoại lệ, lỗi suy luận và tải lại mô hình. Hiệu quả phát hiện được đo riêng trên tập test có nhãn.

[Biên bản xác minh 1.1.2](verification.json) lưu kết quả thực nghiệm trước đó của cùng mô hình.
