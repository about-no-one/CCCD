# QR CCCD → Excel

Ứng dụng React (frontend thuần, không cần server/backend) đọc mã QR từ ảnh
CCCD gắn chip, gộp dữ liệu lại và xuất ra một file Excel.

Toàn bộ xử lý (đọc ảnh, giải mã QR, tạo file Excel) diễn ra ngay trên trình
duyệt của bạn bằng JavaScript — không có ảnh hay dữ liệu nào được gửi lên bất
kỳ máy chủ nào.

## Cài đặt và chạy

Yêu cầu: đã cài [Node.js](https://nodejs.org) (bản 18 trở lên).

```bash
npm install
npm run dev
```

Sau đó mở địa chỉ hiện ra trong terminal (thường là `http://localhost:5173`).

Để đóng gói bản chạy tĩnh (có thể mở trực tiếp bằng trình duyệt, không cần
`npm run dev`):

```bash
npm run build
```

File kết quả nằm trong thư mục `dist/`.

## Cách dùng

Ứng dụng có hai chế độ, chọn qua hai nút tab ở đầu trang.

### 1. Tải ảnh từ thư mục

1. Bấm **Chọn thư mục** để chọn cả một folder ảnh cùng lúc (Chrome/Edge hỗ
   trợ chọn thư mục), hoặc **Chọn nhiều ảnh** / kéo-thả để chọn từng file.
2. Ứng dụng sẽ tự động quét từng ảnh tìm mã QR.
3. Với những ảnh có QR đúng định dạng CCCD, dữ liệu sẽ hiện trong bảng kết
   quả. Ảnh không có QR hoặc QR không đúng định dạng sẽ hiện ở mục "Chưa
   nhận dạng được" để bạn kiểm tra lại.

### 2. Quét trực tiếp bằng camera (di động)

1. Chuyển sang tab **Quét trực tiếp bằng camera**. Trình duyệt sẽ hỏi quyền
   dùng camera — bấm cho phép.
2. Đưa mã QR trên mặt sau CCCD vào giữa khung vuông. Khi quét được, ứng
   dụng tự động thêm người đó vào danh sách, rung nhẹ và phát tiếng "bíp"
   xác nhận (giống quét QR chuyển khoản ngân hàng).
   - Không cần canh giữa chính xác: hệ thống giải mã toàn bộ khung hình ở
     độ phân giải cao (không chỉ vùng trong khung vuông), nên chỉ cần lia
     camera lướt qua khu vực có QR là bắt được, kể cả khi QR khá nhỏ.
   - Ứng dụng ưu tiên dùng **BarcodeDetector** — bộ giải mã QR gốc của
     trình duyệt/hệ điều hành (cùng cơ chế mà Google Lens, camera Android
     hay các app quét QR thanh toán dùng), nhạy hơn hẳn thư viện JS thuần.
     Trình duyệt nào không hỗ trợ (ví dụ Firefox, một số phiên bản Safari)
     sẽ tự động dùng jsQR làm phương án dự phòng. Dòng chữ nhỏ dưới khung
     camera cho biết đang dùng bộ giải mã nào.
   - Nếu quét được một mã QR nhưng không đúng định dạng CCCD, ứng dụng báo
     "không đúng định dạng CCCD" và lưu lại nội dung thô vào mục **"Nội
     dung mã vừa quét"** (bấm để mở) ngay dưới khung camera — hữu ích để
     kiểm tra xem có thực sự quét trúng mã trên thẻ hay không, hoặc để gửi
     lại cho người phát triển đối chiếu nếu định dạng thực tế khác với dự
     kiến.
   - Nếu thiết bị hỗ trợ, có thể bấm **Bật đèn flash** khi ánh sáng yếu, và
     **Đổi camera** nếu cần dùng camera trước.
3. Nếu quét lại đúng thẻ vừa thêm, ứng dụng nhận biết trùng và báo "đã có
   trong danh sách" thay vì thêm trùng lặp.
4. Cứ tiếp tục quét cho từng người — danh sách hiện ngay bên dưới, có thể
   xoá từng dòng nếu quét nhầm.
5. Khi quét xong (vài chục người), bấm **Hoàn tất, xuất Excel** để tải file
   `.xlsx` về thiết bị.

**Quan trọng — chạy trên điện thoại:** camera của trình duyệt (API
`getUserMedia`) chỉ hoạt động khi trang được mở qua **HTTPS** hoặc
`localhost`, không hoạt động qua `http://` thường. Có hai cách:

- **Test nhanh trong mạng nội bộ:** chạy `npm run dev` (đã cấu hình sẵn
  HTTPS tự ký trong `vite.config.js`), sau đó mở bằng địa chỉ IP máy tính
  trên điện thoại, ví dụ `https://192.168.1.5:5173` (cùng Wi-Fi). Trình
  duyệt sẽ cảnh báo "không an toàn" vì chứng chỉ tự ký — chọn "Tiếp tục
  truy cập" là dùng được. Lệnh `npm run dev` sẽ in ra địa chỉ IP mạng LAN
  để bạn copy.
- **Dùng thật, không cảnh báo:** build bằng `npm run build` rồi deploy thư
  mục `dist/` lên một dịch vụ hosting tĩnh có HTTPS miễn phí như Vercel,
  Netlify, hoặc Cloudflare Pages — khi đó mở bằng link đó trên điện thoại
  sẽ vào thẳng, không cần bỏ qua cảnh báo.

Ngoài ra, nên dùng **Chrome (Android)** hoặc **Safari (iPhone)** — đây là
hai trình duyệt hỗ trợ camera ổn định nhất trên di động.

### 3. Xuất Excel

Ở cả hai chế độ, bấm **Xuất file Excel** để tải file `.xlsx` gồm dòng đầu
là tên các trường, các dòng sau là dữ liệu từng người. Trên điện thoại,
file sẽ được lưu vào thư mục tải xuống mặc định (Android: "Tải xuống"; hoặc
iPhone: ứng dụng "Tệp"/Files) — tuỳ trình duyệt, có thể sẽ có hộp thoại hỏi
nơi lưu.

## Về định dạng QR trên CCCD

QR trên thẻ CCCD gắn chip Việt Nam (từ 2021) chứa một chuỗi text với các
trường phân tách bởi dấu `|`, theo thứ tự: số CCCD, số CMND cũ, họ tên, ngày
sinh, giới tính, nơi thường trú, ngày cấp. File `src/lib/parseCCCD.js` xử lý
việc tách các trường này — bạn có thể chỉnh sửa file này nếu cần thêm/bớt
trường hoặc gặp mẫu QR có cấu trúc khác.

## Lưu ý về định dạng ảnh

- Hỗ trợ tốt: JPG, PNG, WEBP, BMP, GIF (các định dạng trình duyệt đọc được
  trực tiếp).
- **HEIC/HEIF** (định dạng mặc định của ảnh chụp từ iPhone) **không** được
  trình duyệt hỗ trợ giải mã trực tiếp — cần chuyển sang JPG/PNG trước khi
  tải lên (ví dụ bằng ứng dụng Ảnh trên máy, hoặc công cụ chuyển đổi khác).
- Với ảnh rất lớn, ứng dụng tự động giảm kích thước trước khi quét để tăng
  tốc độ mà không ảnh hưởng khả năng đọc QR.

## Công nghệ sử dụng

- [React](https://react.dev) + [Vite](https://vitejs.dev)
- [jsQR](https://github.com/cozmo/jsQR) — giải mã QR code trên canvas, dùng
  làm phương án dự phòng khi trình duyệt không hỗ trợ BarcodeDetector
- **Shape Detection API / `BarcodeDetector`** (API chuẩn của trình duyệt,
  không cần cài thư viện) — bộ giải mã QR gốc, ưu tiên dùng khi có hỗ trợ vì
  nhạy hơn đáng kể với QR nhỏ hoặc mờ
- `getUserMedia` (Web API chuẩn của trình duyệt) — mở camera thiết bị
- [SheetJS (xlsx)](https://sheetjs.com) — tạo file Excel
- `@vitejs/plugin-basic-ssl` — chỉ dùng khi phát triển (`npm run dev`), tạo
  HTTPS tự ký để test camera từ điện thoại trong mạng nội bộ
