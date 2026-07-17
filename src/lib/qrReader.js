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

// ---------------------------------------------------------------------
// Lớp quét "tile phóng to cục bộ" — dành riêng cho trường hợp ảnh chụp
// nguyên tấm CCCD, trong đó vùng QR chỉ chiếm một phần rất nhỏ (vài %)
// diện tích ảnh. QR mặt trước của CCCD 2021 vừa nhỏ về kích thước vật lý
// vừa mã hoá nhiều dữ liệu hơn (version QR cao hơn, module dày đặc hơn),
// nên khi quét cả tấm ảnh lớn, số pixel thực rơi vào mỗi module QR có
// thể chỉ còn 1-2px — dưới ngưỡng cả jsQR lẫn ZXing đọc được.
//
// Cách xử lý: cắt ảnh gốc (độ phân giải KHÔNG đổi, không downscale)
// thành các vùng chồng lấn quanh 4 góc + giữa (QR trên CCCD luôn nằm ở
// một góc), rồi phóng to riêng từng vùng đó lên. Việc này không "tạo ra"
// chi tiết mới, nhưng dồn toàn bộ ngân sách pixel của canvas vào đúng
// khu vực có khả năng chứa QR, thay vì rải đều ra cả tấm ảnh không liên
// quan (nền, chữ, ảnh chân dung...).
const TILE_REGIONS = [
  { x: 0.55, y: 0, w: 0.45, h: 0.45 }, // góc trên-phải — vị trí QR phổ biến nhất (CCCD 2021 mặt trước)
  { x: 0, y: 0, w: 0.45, h: 0.45 }, // góc trên-trái
  { x: 0.55, y: 0.55, w: 0.45, h: 0.45 }, // góc dưới-phải
  { x: 0, y: 0.55, w: 0.45, h: 0.45 }, // góc dưới-trái
  { x: 0.25, y: 0.25, w: 0.5, h: 0.5 }, // giữa ảnh (đề phòng ảnh đã được crop sẵn quanh QR)
]
const TILE_UPSCALE = 3

function drawTileUpscaled(img, naturalWidth, naturalHeight, region, upscale) {
  const sx = Math.round(region.x * naturalWidth)
  const sy = Math.round(region.y * naturalHeight)
  const sw = Math.max(1, Math.round(region.w * naturalWidth))
  const sh = Math.max(1, Math.round(region.h * naturalHeight))
  const dw = Math.max(1, Math.round(sw * upscale))
  const dh = Math.max(1, Math.round(sh * upscale))

  const canvas = document.createElement('canvas')
  canvas.width = dw
  canvas.height = dh
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(img, sx, sy, sw, sh, 0, 0, dw, dh)
  return { canvas, imageData: ctx.getImageData(0, 0, dw, dh) }
}

function canvasToFile(canvas) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob) {
        reject(new Error('Không tạo được ảnh từ vùng cắt'))
        return
      }
      resolve(new File([blob], 'tile.png', { type: 'image/png' }))
    }, 'image/png')
  })
}

async function tryTiledScan(img, naturalWidth, naturalHeight) {
  for (const region of TILE_REGIONS) {
    const { canvas, imageData } = drawTileUpscaled(img, naturalWidth, naturalHeight, region, TILE_UPSCALE)

    // Thử jsQR trước (rẻ, không cần round-trip qua Blob/File).
    let result = tryJsQR(imageData, imageData.width, imageData.height)
    if (result) return result

    const enhanced = new ImageData(
      new Uint8ClampedArray(imageData.data),
      imageData.width,
      imageData.height,
    )
    enhanceContrast(enhanced)
    result = tryJsQR(enhanced, enhanced.width, enhanced.height)
    if (result) return result

    // Vẫn thất bại -> đưa đúng vùng đã phóng to này qua ZXing (mạnh hơn
    // jsQR với module mờ/nhiễu), chấp nhận chi phí round-trip Blob vì
    // đây đã là lượt cuối cùng, chỉ chạy khi mọi phương án khác đều fail.
    try {
      const tileFile = await canvasToFile(canvas)
      const text = await getFileScanner().scanFile(tileFile, false)
      if (text) return text
    } catch {
      // Vùng này không có QR hoặc ZXing cũng không đọc được -> thử vùng kế.
    }
  }
  return null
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
 *     tương phản.
 *  4. Quét theo "tile" (cắt vùng góc/giữa + phóng to cục bộ) — cứu các
 *     trường hợp QR chiếm tỉ lệ rất nhỏ trong ảnh (chụp nguyên tấm thẻ
 *     CCCD 2021 có QR mặt trước nhỏ), khi cả 3 bước trên đều không đủ
 *     "mật độ pixel" trên vùng QR để giải mã.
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

    const tiledResult = await tryTiledScan(img, naturalWidth, naturalHeight)
    if (tiledResult) return tiledResult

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
