// Lớp giải mã DỰ PHÒNG bằng ZXing (@zxing/library — bản port JS thuần từ
// thư viện ZXing gốc của Google, KHÔNG phụ thuộc DOM nên chạy được cả
// trong Web Worker).
//
// TẠI SAO CẦN THÊM ZXING BÊN CẠNH jsQR:
// Qua kiểm thử trên nhiều ảnh CCCD thật (đặc biệt ảnh có nền hoạ tiết dày
// như vân gỗ bàn chụp cùng khung hình, hoặc QR mật độ module rất cao),
// phát hiện jsQR có độ nhạy BẤT THƯỜNG với tỉ lệ phóng to chính xác của
// vùng cắt — cùng 1 vùng QR đã định vị ĐÚNG, chỉ đổi kích thước đích từ
// 1200px sang 1500px (khác biệt rất nhỏ) có thể quyết định đọc được hay
// hỏng hoàn toàn, giống hiệu ứng Moiré khi lưới module gần trùng bội số
// với lưới pixel lấy mẫu. Thử nghiệm cho thấy ZXing (thuật toán trưởng
// thành hơn, dùng HybridBinarizer thích ứng theo block + giải mã chịu
// lỗi tốt hơn nhờ tận dụng đúng khả năng sửa lỗi Reed-Solomon của QR)
// đọc được NGAY LẬP TỨC nhiều trường hợp mà jsQR thất bại ở MỌI kích
// thước/biến thể tiền xử lý đã thử — mà không cần tinh chỉnh gì thêm.
//
// Không dùng ZXing THAY THẾ jsQR hoàn toàn vì: (1) jsQR nhẹ hơn nhiều,
// đã đủ nhanh & chính xác cho phần lớn ảnh dễ (QR rõ, sáng đều) — dùng
// ZXing cho mọi trường hợp sẽ tốn CPU không cần thiết; (2) jsQR đã được
// tích hợp sâu vào toàn bộ pipeline nhiều lớp hiện có, thay hẳn rủi ro
// hồi quy cao hơn nhiều so với lợi ích. Chiến lược an toàn hơn: thử jsQR
// trước (rẻ), chỉ gọi ZXing khi jsQR đã thất bại trên đúng ảnh đó.
import { RGBLuminanceSource, BinaryBitmap, HybridBinarizer, QRCodeReader, DecodeHintType, NotFoundException } from '@zxing/library'

let cachedReader = null
function getReader() {
  if (!cachedReader) {
    cachedReader = new QRCodeReader()
  }
  return cachedReader
}

/**
 * Thử giải mã QR từ 1 ImageData bằng ZXing. Trả về chuỗi dữ liệu giải mã
 * được, hoặc null nếu không đọc được (KHÔNG throw — mọi lỗi/exception nội
 * bộ của ZXing khi không tìm thấy mã đều được nuốt và quy về null, giống
 * hành vi trả về của jsQR, để gọi ở call-site không cần try/catch riêng).
 */
export function tryZXing(imageData) {
  const { data, width, height } = imageData

  // ZXing cần nguồn "luminance" (độ sáng xám hoá, 1 byte/pixel) — tự tính
  // từ RGBA bằng công thức chuẩn NTSC, giống cách toBinary() trong
  // qrLocator.js đang làm để nhất quán trong toàn bộ codebase.
  const luminances = new Uint8ClampedArray(width * height)
  for (let i = 0, p = 0; i < data.length; i += 4, p++) {
    luminances[p] = (data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114) | 0
  }

  try {
    const source = new RGBLuminanceSource(luminances, width, height)
    const bitmap = new BinaryBitmap(new HybridBinarizer(source))
    const result = getReader().decode(bitmap, new Map([[DecodeHintType.TRY_HARDER, true]]))
    return result.getText()
  } catch (err) {
    // NotFoundException/ChecksumException/FormatException đều là các
    // trường hợp "không đọc được" bình thường (không phải lỗi hệ thống)
    // — ZXing dùng exception để báo hiệu điều này thay vì trả về null,
    // nên phải nuốt lỗi ở đây. Chỉ log cảnh báo nếu KHÔNG phải
    // NotFoundException (tức có thể là lỗi thực sự đáng chú ý), tránh
    // spam console với hàng chục "not found" bình thường trong quá trình
    // thử nhiều vùng/kích thước khác nhau.
    if (!(err instanceof NotFoundException)) {
      // eslint-disable-next-line no-console
      console.warn('ZXing decode error (không phải "not found" thông thường):', err)
    }
    return null
  }
}
