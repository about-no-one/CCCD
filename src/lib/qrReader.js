import jsQR from 'jsqr'
import { getQRBarcodeDetector } from './barcodeDetector'

// Kích thước tối đa (cạnh dài nhất) đưa vào canvas trước khi giải mã bằng
// jsQR (phương án dự phòng). Ảnh chụp từ điện thoại thường rất lớn; giảm
// kích thước giúp giải mã nhanh hơn nhiều mà không ảnh hưởng khả năng đọc QR.
const MAX_DIMENSION = 1800

function loadImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file)
    const img = new Image()
    img.onload = () => resolve({ img, url })
    img.onerror = () => {
      URL.revokeObjectURL(url)
      reject(new Error('Không đọc được ảnh (định dạng có thể không được trình duyệt hỗ trợ)'))
    }
    img.src = url
  })
}

/**
 * Giải mã QR code từ một file ảnh.
 * Trả về chuỗi nội dung QR, hoặc null nếu không tìm thấy QR nào trong ảnh.
 * Ưu tiên dùng BarcodeDetector gốc của trình duyệt (nhạy hơn), nếu không hỗ
 * trợ hoặc không tìm thấy mã thì thử lại bằng jsQR.
 */
export async function decodeQRFromFile(file) {
  const { img, url } = await loadImage(file)
  try {
    const detector = await getQRBarcodeDetector()
    if (detector) {
      try {
        const barcodes = await detector.detect(img)
        if (barcodes.length > 0) return barcodes[0].rawValue
      } catch {
        // Rơi xuống dùng jsQR bên dưới nếu BarcodeDetector gặp lỗi với ảnh này.
      }
    }

    let { naturalWidth: width, naturalHeight: height } = img
    if (!width || !height) {
      throw new Error('Ảnh không có kích thước hợp lệ')
    }
    if (Math.max(width, height) > MAX_DIMENSION) {
      const scale = MAX_DIMENSION / Math.max(width, height)
      width = Math.round(width * scale)
      height = Math.round(height * scale)
    }

    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    ctx.drawImage(img, 0, 0, width, height)
    const imageData = ctx.getImageData(0, 0, width, height)

    const code = jsQR(imageData.data, width, height, {
      inversionAttempts: 'attemptBoth',
    })
    return code ? code.data : null
  } finally {
    URL.revokeObjectURL(url)
  }
}

// Các đuôi file ảnh mà trình duyệt có thể giải mã trực tiếp qua thẻ <img>.
// Lưu ý: HEIC/HEIF (ảnh mặc định của iPhone) KHÔNG được hầu hết trình
// duyệt hỗ trợ giải mã — cần chuyển sang JPG/PNG trước khi tải lên.
export const SUPPORTED_EXTENSIONS = ['jpg', 'jpeg', 'png', 'webp', 'bmp', 'gif']

export function isSupportedImage(file) {
  const ext = file.name.split('.').pop()?.toLowerCase()
  return SUPPORTED_EXTENSIONS.includes(ext) || file.type.startsWith('image/')
}
