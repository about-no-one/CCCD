// Tiện ích tiền xử lý ảnh để tăng khả năng đọc QR mờ, thiếu sáng, hoặc
// tương phản thấp (thường gặp ở CCCD cũ, ảnh chụp qua lớp nhựa phản
// quang, hoặc QR nhỏ chụp từ xa).
//
// Kỹ thuật dùng: chuyển ảnh xám (luminance) rồi kéo giãn histogram
// (contrast stretch) về toàn dải 0-255. jsQR nội bộ vẫn tự nhị phân hoá
// (adaptive threshold) trên từng ảnh đưa vào, nhưng nếu ảnh gốc có dải
// tương phản hẹp (VD: 80-180 thay vì 0-255) thì bước threshold nội bộ
// của jsQR dễ nhầm module đen/trắng ở vùng mờ. Kéo giãn tương phản trước
// giúp jsQR "nhìn" rõ hơn mà không cần đổi thư viện.

/**
 * Kéo giãn tương phản của một ImageData (chỉnh sửa tại chỗ - in place).
 * Trả về cùng object imageData đã đã được sau khi enhance.
 */
export function enhanceContrast(imageData) {
  const { data } = imageData
  const len = data.length

  // 1) Tính min/max độ sáng (luminance) toàn ảnh
  let min = 255
  let max = 0
  for (let i = 0; i < len; i += 4) {
    // Trọng số chuẩn cho luminance (giống chuyển đổi grayscale ITU-R BT.601)
    const lum = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]
    if (lum < min) min = lum
    if (lum > max) max = lum
  }

  const range = max - min
  // Ảnh đã có tương phản tốt (gần toàn dải) hoặc ảnh phẳng tuyệt đối
  // (range quá nhỏ, có thể là ảnh lỗi) -> bỏ qua để tránh khuếch đại nhiễu.
  if (range < 10 || range > 240) return imageData

  const scale = 255 / range

  // 2) Áp dụng kéo giãn + chuyển xám cho từng pixel (giữ alpha nguyên)
  for (let i = 0; i < len; i += 4) {
    const lum = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]
    let v = (lum - min) * scale
    if (v < 0) v = 0
    else if (v > 255) v = 255
    data[i] = v
    data[i + 1] = v
    data[i + 2] = v
  }

  return imageData
}

/**
 * Tạo bản sao ImageData đã enhance (không sửa ảnh gốc) - dùng khi cần
 * giữ lại ảnh gốc để thử lại phương án khác.
 */
export function withEnhancedCopy(imageData) {
  const clone = new ImageData(
    new Uint8ClampedArray(imageData.data),
    imageData.width,
    imageData.height,
  )
  return enhanceContrast(clone)
}
