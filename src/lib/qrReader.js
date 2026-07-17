import jsQR from 'jsqr'
import { Html5Qrcode, Html5QrcodeSupportedFormats } from 'html5-qrcode'
import { getQRBarcodeDetector } from './barcodeDetector'
import { enhanceContrast } from './imageEnhance'

// Nhiều mức kích thước (cạnh dài nhất) được thử lần lượt khi giải mã bằng
// jsQR (phương án dự phòng cuối cùng). Ảnh QR nhỏ/mờ đôi khi đọc được ở
// độ phân giải gốc (giữ chi tiết) nhưng không đọc được sau khi resize
// xuống quá nhỏ, và ngược lại — ảnh chụp rung/nhiễu đôi khi lại dễ đọc
// hơn khi downscale (giảm nhiễu). Vì vậy ta thử vài mức thay vì một mức
// cố định.
const RESIZE_LEVELS = [2400, 1800, 1200, 900]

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

function drawToCanvas(img, width, height) {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  ctx.drawImage(img, 0, 0, width, height)
  return ctx.getImageData(0, 0, width, height)
}

function tryJsQR(imageData, width, height) {
  // 'attemptBoth' giúp đọc được cả QR có nền tối/đảo màu (ảnh chụp lóa,
  // scan ngược sáng...), không chỉ QR đen-trên-trắng chuẩn.
  const code = jsQR(imageData.data, width, height, { inversionAttempts: 'attemptBoth' })
  return code ? code.data : null
}

// ---------------------------------------------------------------------
// Lớp giải mã bằng html5-qrcode (dùng bộ decode ZXing bên dưới) — nhạy
// và bền hơn jsQR đáng kể với QR nhỏ, mờ, nghiêng hoặc thiếu sáng, vì
// ZXing áp dụng nhiều kỹ thuật "cố gắng hết sức" (thử nhiều ngưỡng nhị
// phân hoá, xoay, và các biến thể mã hoá) mà jsQR không có.
//
// html5-qrcode yêu cầu một phần tử DOM tồn tại làm container, kể cả khi
// chỉ dùng để quét file (không hiển thị camera) — nên ta tạo sẵn 1 div
// ẩn, tái sử dụng cho toàn bộ các lượt quét file/folder trong phiên làm
// việc thay vì tạo/xoá liên tục.
// ---------------------------------------------------------------------
let fileScannerInstance = null

function getHiddenContainerId() {
  const id = 'cccd-hidden-file-scan-container'
  let el = document.getElementById(id)
  if (!el) {
    el = document.createElement('div')
    el.id = id
    el.style.position = 'fixed'
    el.style.left = '-9999px'
    el.style.top = '-9999px'
    el.style.width = '1px'
    el.style.height = '1px'
    el.style.overflow = 'hidden'
    document.body.appendChild(el)
  }
  return id
}

function getFileScanner() {
  if (fileScannerInstance) return fileScannerInstance
  fileScannerInstance = new Html5Qrcode(getHiddenContainerId(), {
    verbose: false,
    formatsToSupport: [Html5QrcodeSupportedFormats.QR_CODE],
  })
  return fileScannerInstance
}

async function tryHtml5Qrcode(file) {
  try {
    const text = await getFileScanner().scanFile(file, false)
    return text || null
  } catch {
    // html5-qrcode ném lỗi khi không tìm thấy QR (không phải chỉ khi lỗi
    // đọc file) — coi như "không tìm thấy", để rơi xuống phương án jsQR.
    return null
  }
}

/**
 * Giải mã QR code từ một file ảnh.
 * Trả về chuỗi nội dung QR, hoặc null nếu không tìm thấy QR nào trong ảnh.
 *
 * Thứ tự thử (dừng ngay khi thành công):
 *  1. BarcodeDetector gốc của trình duyệt (nhanh, dùng bộ giải mã hệ
 *     điều hành — nhạy với QR nhỏ/mờ trên các trình duyệt Chromium).
 *  2. html5-qrcode / ZXing — bộ decode "cố gắng hết sức", mạnh hơn jsQR
 *     đáng kể, xử lý tốt QR mờ, nghiêng, thiếu sáng hoặc tương phản thấp
 *     (thường gặp ở CCCD cũ hoặc ảnh chụp qua lớp nhựa phản quang).
 *  3. jsQR ở nhiều mức resize khác nhau, cả bản gốc lẫn bản đã tăng
 *     tương phản — phương án cuối cùng, gần như không bao giờ cần tới
 *     nếu bước 2 hoạt động tốt, nhưng giữ lại để không "thụt lùi" so
 *     với trước.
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
        // Rơi xuống các bước dưới nếu BarcodeDetector gặp lỗi với ảnh này.
      }
    }

    const html5Result = await tryHtml5Qrcode(file)
    if (html5Result) return html5Result

    const { naturalWidth, naturalHeight } = img
    if (!naturalWidth || !naturalHeight) {
      throw new Error('Ảnh không có kích thước hợp lệ')
    }
    const longestSide = Math.max(naturalWidth, naturalHeight)

    // Danh sách kích thước sẽ thử, không vượt quá kích thước gốc và không
    // trùng lặp (giữ thứ tự từ lớn đến nhỏ để ưu tiên giữ chi tiết trước).
    const sizesToTry = [...new Set([longestSide, ...RESIZE_LEVELS])]
      .filter((s) => s <= longestSide)
      .sort((a, b) => b - a)

    const rawImageDataBySize = new Map()
    const getImageData = (targetLongest) => {
      if (rawImageDataBySize.has(targetLongest)) return rawImageDataBySize.get(targetLongest)
      const scale = targetLongest / longestSide
      const width = Math.max(1, Math.round(naturalWidth * scale))
      const height = Math.max(1, Math.round(naturalHeight * scale))
      const data = drawToCanvas(img, width, height)
      rawImageDataBySize.set(targetLongest, data)
      return data
    }

    // Vòng 1: thử jsQR trực tiếp trên từng mức resize.
    for (const size of sizesToTry) {
      const imageData = getImageData(size)
      const result = tryJsQR(imageData, imageData.width, imageData.height)
      if (result) return result
    }

    // Vòng 2: QR mờ/phai màu/tương phản thấp -> tăng tương phản rồi thử lại.
    for (const size of sizesToTry) {
      const original = getImageData(size)
      const enhanced = new ImageData(
        new Uint8ClampedArray(original.data),
        original.width,
        original.height,
      )
      enhanceContrast(enhanced)
      const result = tryJsQR(enhanced, enhanced.width, enhanced.height)
      if (result) return result
    }

    return null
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
