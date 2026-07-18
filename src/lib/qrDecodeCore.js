// Toàn bộ logic giải mã "nặng" (tốn CPU) — tách riêng khỏi qrReader.js để
// module này có thể chạy được ở CẢ 2 nơi:
//  1. Main thread (dùng trực tiếp khi trình duyệt không hỗ trợ Web Worker
//     — xem qrWorkerPool.js).
//  2. Bên trong Web Worker (qrWorker.js import module này) — nơi các
//     vòng lặp pixel nặng (jsQR, tăng tương phản, làm nét, nhị phân hoá
//     thích ứng, dò finder-pattern...) thực sự chạy, để không chặn main
//     thread/giao diện người dùng.
//
// Vì lý do đó, module này KHÔNG được đụng tới bất kỳ API nào chỉ có ở
// main thread (document, DOM...) — chỉ dùng ImageBitmap/OffscreenCanvas/
// Canvas2D và các phép toán mảng thuần tuý, thông qua createCanvas() ở
// canvasUtil.js (tự chọn đúng loại canvas theo môi trường đang chạy).
import jsQR from 'jsqr'
import { createCanvas } from './canvasUtil'
import { enhanceContrast, sharpen, adaptiveBinarize, dilateDark } from './imageEnhance'
import { locateQRRegions, LOCATOR_WORKING_SIZE } from './qrLocator'

// Nhiều mức kích thước (cạnh dài nhất) được thử khi giải mã bằng jsQR,
// kể cả ở ĐỘ PHÂN GIẢI GỐC (không giới hạn trần).
const RESIZE_LEVELS = [2400, 1800, 1200, 900]

const FULL_REGION = { x: 0, y: 0, w: 1, h: 1 }

function cloneImageData(imageData) {
  return new ImageData(new Uint8ClampedArray(imageData.data), imageData.width, imageData.height)
}

function tryJsQR(imageData) {
  // 'attemptBoth' giúp đọc được cả QR có nền tối/đảo màu (ảnh chụp lóa,
  // scan ngược sáng...), không chỉ QR đen-trên-trắng chuẩn.
  const code = jsQR(imageData.data, imageData.width, imageData.height, {
    inversionAttempts: 'attemptBoth',
  })
  return code ? code.data : null
}

// Thử jsQR trên MỘT ImageData với 4 biến thể tiền xử lý, dừng ngay khi ra
// kết quả:
//  1. Ảnh gốc.
//  2. Kéo giãn tương phản.
//  3. Tương phản + làm nét (biên bị nhoè do out-of-focus/rung tay).
//  4. Nhị phân hoá thích ứng cục bộ + làm đậm (QR bạc màu — mực phai
//     không đều khiến không có ngưỡng chung nào tách đúng đen/trắng cho
//     toàn bộ mã; xem chi tiết trong imageEnhance.js).
function tryAllVariants(imageData) {
  let result = tryJsQR(imageData)
  if (result) return result

  const contrasted = cloneImageData(imageData)
  enhanceContrast(contrasted)
  result = tryJsQR(contrasted)
  if (result) return result

  sharpen(contrasted)
  result = tryJsQR(contrasted)
  if (result) return result

  const embolded = cloneImageData(imageData)
  adaptiveBinarize(embolded)
  dilateDark(embolded, 1)
  result = tryJsQR(embolded)
  if (result) return result

  return null
}

// Cắt 1 vùng (theo toạ độ tỉ lệ 0..1 của ảnh gốc) rồi scale sao cho cạnh
// dài nhất của kết quả == targetSize, dù đó là phóng to (vùng nhỏ) hay
// thu nhỏ (vùng lớn hơn target) — dùng chung cho cả: đọc toàn ảnh ở 1
// mức resize (region = FULL_REGION), lẫn cắt/phóng to 1 vùng nhỏ cụ thể
// (locate-scan, tile-scan).
function drawRegionToTarget(bitmap, naturalWidth, naturalHeight, region, targetSize) {
  const sx = Math.round(region.x * naturalWidth)
  const sy = Math.round(region.y * naturalHeight)
  const sw = Math.max(1, Math.round(region.w * naturalWidth))
  const sh = Math.max(1, Math.round(region.h * naturalHeight))

  const scale = targetSize / Math.max(sw, sh)
  const dw = Math.max(1, Math.round(sw * scale))
  const dh = Math.max(1, Math.round(sh * scale))

  const canvas = createCanvas(dw, dh)
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(bitmap, sx, sy, sw, sh, 0, 0, dw, dh)
  return ctx.getImageData(0, 0, dw, dh)
}

// ---------------------------------------------------------------------
// Lớp quét "theo vùng đã định vị" — dùng qrLocator để DÒ TRƯỚC xem QR
// khả năng nằm ở đâu (dựa trên hình dạng finder pattern), rồi chỉ cắt +
// phóng to đúng vùng đó từ ảnh GỐC độ phân giải đầy đủ để thử đọc.
const LOCATED_TARGET_SIZE = 1500

function tryLocatedScan(bitmap, naturalWidth, naturalHeight) {
  const longestSide = Math.max(naturalWidth, naturalHeight)
  const locatorImageData = drawRegionToTarget(bitmap, naturalWidth, naturalHeight, FULL_REGION, Math.min(longestSide, LOCATOR_WORKING_SIZE))

  const regions = locateQRRegions(locatorImageData, 5)
  for (const region of regions) {
    const imageData = drawRegionToTarget(bitmap, naturalWidth, naturalHeight, region, LOCATED_TARGET_SIZE)
    const result = tryAllVariants(imageData)
    if (result) return result
  }
  return null
}

// ---------------------------------------------------------------------
// Lớp quét "tile phóng to cục bộ" — phủ TOÀN BỘ ảnh bằng lưới ô chồng
// lấn (mỗi ô 50% kích thước ảnh, bước nhảy 25% -> chồng lấn 50%) để
// không góc/vị trí nào bị bỏ sót — phương án cứu cánh cuối cùng khi bước
// định vị (finder-pattern) không tìm thấy dấu hiệu nào (ảnh quá mờ/nhiễu).
function generateTileGrid(tileFraction, stepFraction) {
  const positions = []
  for (let p = 0; p <= 1 - tileFraction + 1e-6; p += stepFraction) {
    positions.push(Math.min(p, 1 - tileFraction))
  }
  if (positions.length === 0) positions.push(0)

  const regions = []
  for (const y of positions) {
    for (const x of positions) {
      regions.push({ x, y, w: tileFraction, h: tileFraction })
    }
  }
  return regions
}

const TILE_REGIONS = generateTileGrid(0.5, 0.25)
const TILE_MIN_SOURCE_SIZE = 900
const TILE_TARGET_SIZE = 1500

function tryTiledScan(bitmap, naturalWidth, naturalHeight) {
  const longestSide = Math.max(naturalWidth, naturalHeight)
  if (longestSide < TILE_MIN_SOURCE_SIZE) return null

  for (const region of TILE_REGIONS) {
    const imageData = drawRegionToTarget(bitmap, naturalWidth, naturalHeight, region, TILE_TARGET_SIZE)
    const result = tryAllVariants(imageData)
    if (result) return result
  }
  return null
}

/**
 * Chạy toàn bộ các lớp giải mã "nặng" (sau khi BarcodeDetector gốc +
 * ZXing/html5-qrcode ở mức ảnh gốc đã thử mà không được):
 *  1. jsQR ở nhiều mức resize (kể cả độ phân giải gốc) × 4 biến thể tiền xử lý.
 *  2. Quét theo vùng đã định vị (finder-pattern).
 *  3. Quét theo lưới tile phủ toàn ảnh.
 *
 * `bitmap` cần là một CanvasImageSource hợp lệ (ImageBitmap là lựa chọn
 * chuẩn vì dùng được cả trên main thread lẫn trong Worker).
 */
export function decodeHeavyLayers(bitmap, naturalWidth, naturalHeight) {
  const longestSide = Math.max(naturalWidth, naturalHeight)
  const sizesToTry = [...new Set([longestSide, ...RESIZE_LEVELS])]
    .filter((s) => s <= longestSide)
    .sort((a, b) => b - a)

  for (const size of sizesToTry) {
    const imageData = drawRegionToTarget(bitmap, naturalWidth, naturalHeight, FULL_REGION, size)
    const result = tryAllVariants(imageData)
    if (result) return result
  }

  const locatedResult = tryLocatedScan(bitmap, naturalWidth, naturalHeight)
  if (locatedResult) return locatedResult

  const tiledResult = tryTiledScan(bitmap, naturalWidth, naturalHeight)
  if (tiledResult) return tiledResult

  return null
}
