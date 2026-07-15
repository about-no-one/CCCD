// Trình duyệt Chromium (Chrome, Edge, và Chrome trên Android) có sẵn API
// BarcodeDetector — dùng chính bộ giải mã QR gốc của hệ điều hành/trình
// duyệt (giống cơ chế mà Google Lens, camera Android hay các app như Momo,
// ZaloPay dùng), nhạy hơn đáng kể so với thư viện JS thuần như jsQR, đặc
// biệt với mã QR nhỏ hoặc chụp không thật rõ nét.
//
// Không phải trình duyệt nào cũng hỗ trợ (Firefox, và Safari ở nhiều phiên
// bản không có) — nên toàn bộ ứng dụng vẫn giữ jsQR làm phương án dự phòng.

let cachedDetector
let cachedSupport

/**
 * Trả về một BarcodeDetector đã cấu hình sẵn để tìm mã QR, hoặc null nếu
 * trình duyệt hiện tại không hỗ trợ API này.
 */
export async function getQRBarcodeDetector() {
  if (cachedSupport === false) return null
  if (cachedDetector) return cachedDetector

  if (typeof window === 'undefined' || !('BarcodeDetector' in window)) {
    cachedSupport = false
    return null
  }

  try {
    if (window.BarcodeDetector.getSupportedFormats) {
      const formats = await window.BarcodeDetector.getSupportedFormats()
      if (!formats.includes('qr_code')) {
        cachedSupport = false
        return null
      }
    }
    cachedDetector = new window.BarcodeDetector({ formats: ['qr_code'] })
    cachedSupport = true
    return cachedDetector
  } catch {
    cachedSupport = false
    return null
  }
}
