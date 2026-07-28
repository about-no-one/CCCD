// Web Worker chạy các lớp giải mã QR "nặng" (resize đa mức, định vị,
// tile-scan — xem qrDecodeCore.js) trong luồng riêng, tách khỏi main
// thread để không làm treo/giật giao diện khi xử lý ảnh khó (QR nhỏ/mờ/
// bạc màu cần thử nhiều biến thể tiền xử lý).
//
// Nhận vào 1 File ảnh, tự giải mã (createImageBitmap — dùng được trong
// Worker, không cần document/<img>), chạy decodeHeavyLayers, rồi trả kết
// quả về qua postMessage.
import { decodeHeavyLayers } from './qrDecodeCore'

self.onmessage = async (event) => {
  const { id, file } = event.data
  try {
    // Xem giải thích 'from-image' trong qrReader.js — giữ nhất quán giữa
    // main thread và Worker để cùng 1 file luôn được đọc theo đúng hướng.
    const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
    let result = null
    try {
      result = decodeHeavyLayers(bitmap, bitmap.width, bitmap.height)
    } finally {
      bitmap.close()
    }
    self.postMessage({ id, result })
  } catch (err) {
    self.postMessage({ id, error: (err && err.message) || String(err) })
  }
}
