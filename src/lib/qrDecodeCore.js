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
import { enhanceContrast, sharpen, adaptiveBinarize, dilateDark, otsuBinarize } from './imageEnhance'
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

// Thử jsQR trên MỘT ImageData với 6 biến thể tiền xử lý, dừng ngay khi ra
// kết quả:
//  1. Ảnh gốc.
//  2. Kéo giãn tương phản.
//  3. Tương phản + làm nét (biên bị nhoè do out-of-focus/rung tay).
//  4. Tương phản + làm nét THÊM 1 LƯỢT NỮA — với ảnh mờ nặng (out-of-focus
//     rõ rệt, thường gặp khi chụp cận cảnh QR nhỏ mà máy không lấy nét
//     kịp), 1 lượt sharpen chưa đủ tách rõ biên module; khuếch đại thêm
//     lần nữa mà không cần đổi kernel thường đủ để jsQR nhận diện được.
//  5. Nhị phân hoá thích ứng CỤC BỘ + làm đậm (QR bạc màu — mực phai
//     không đều khiến không có ngưỡng chung nào tách đúng đen/trắng cho
//     toàn bộ mã; xem chi tiết trong imageEnhance.js).
//  6. Nhị phân hoá Otsu TOÀN CỤC + làm đậm — bổ sung cho biến thể 5: với
//     QR CŨ mật độ module dày đặc, ngưỡng cục bộ theo block nhỏ đôi khi
//     bị nhiễu do quá nhiều module xen kẽ trong cùng 1 block, trong khi
//     Otsu (ngưỡng chung tính theo toàn ảnh) không phụ thuộc block nên ổn
//     định hơn khi ánh sáng khá đều trên vùng QR.
function tryAllVariants(imageData, options) {
  const skipRaw = options && options.skipRaw
  let result = skipRaw ? null : tryJsQR(imageData)
  if (result) return result

  const contrasted = cloneImageData(imageData)
  enhanceContrast(contrasted)
  result = tryJsQR(contrasted)
  if (result) return result

  sharpen(contrasted)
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

  const otsuEmbolded = cloneImageData(imageData)
  otsuBinarize(otsuEmbolded)
  dilateDark(otsuEmbolded, 1)
  result = tryJsQR(otsuEmbolded)
  if (result) return result

  return null
}

// Cắt 1 vùng (theo toạ độ tỉ lệ 0..1 của ảnh gốc) rồi scale để dùng cho
// jsQR — dùng chung cho cả: đọc toàn ảnh ở 1 mức resize (region =
// FULL_REGION, không truyền maxSize), lẫn cắt/phóng to 1 vùng nhỏ cụ thể
// (locate-scan, tile-scan, có truyền maxSize).
//
// Hành vi scale theo 2 chế độ:
//  - KHÔNG truyền maxSize (đọc toàn ảnh ở các mức resize cố định): luôn
//    scale về đúng targetSize như cũ — ở đây targetSize CHÍNH LÀ mức
//    resize đang muốn thử (bao gồm cả các mức thấp hơn ảnh gốc), nên thu
//    nhỏ là chủ đích.
//  - CÓ truyền maxSize (locate-scan/tile-scan trên 1 vùng đã cắt): CHỈ
//    phóng to khi vùng cắt nhỏ hơn targetSize (để có đủ pixel/module cho
//    QR bé); nếu vùng cắt ở ĐỘ PHÂN GIẢI GỐC đã lớn hơn targetSize thì
//    GIỮ NGUYÊN độ phân giải gốc thay vì thu nhỏ — QR cũ mật độ module
//    dày cần đúng số pixel/module có sẵn trong ảnh gốc, thu nhỏ không cần
//    thiết sẽ xoá mất chi tiết mà bước định vị vừa tìm được. maxSize chỉ
//    đóng vai trò TRẦN AN TOÀN để tránh canvas quá lớn khi ảnh gốc cực
//    lớn (ảnh 8000px+), không phải mục tiêu resize.
function drawRegionToTarget(bitmap, naturalWidth, naturalHeight, region, targetSize, maxSize) {
  const sx = Math.round(region.x * naturalWidth)
  const sy = Math.round(region.y * naturalHeight)
  const sw = Math.max(1, Math.round(region.w * naturalWidth))
  const sh = Math.max(1, Math.round(region.h * naturalHeight))
  const nativeMax = Math.max(sw, sh)

  let scale
  if (!maxSize) {
    scale = targetSize / nativeMax
  } else if (nativeMax <= targetSize) {
    scale = targetSize / nativeMax // vùng nhỏ hơn target -> phóng to như cũ
  } else if (nativeMax > maxSize) {
    scale = maxSize / nativeMax // vượt trần an toàn -> thu nhỏ về trần
  } else {
    scale = 1 // đã đủ/lớn hơn target và trong trần an toàn -> giữ nguyên độ nét gốc
  }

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
// Trần an toàn cho vùng đã định vị: chỉ giới hạn để canvas/jsQR không xử
// lý ảnh quá lớn gây chậm, KHÔNG phải mức resize mong muốn — xem giải
// thích chi tiết ở drawRegionToTarget(). Đặt cao hơn khá nhiều so với
// LOCATED_TARGET_SIZE để QR mật độ dày (cần nhiều pixel/module hơn QR
// thường) vẫn giữ được độ phân giải gốc khi vùng cắt native đã đủ lớn.
const LOCATED_MAX_SIZE = 2600

function tryLocatedScan(bitmap, naturalWidth, naturalHeight) {
  const longestSide = Math.max(naturalWidth, naturalHeight)
  const locatorImageData = drawRegionToTarget(bitmap, naturalWidth, naturalHeight, FULL_REGION, Math.min(longestSide, LOCATOR_WORKING_SIZE))
  const regions = locateQRRegions(locatorImageData, 5)

  // Với 2 vùng có độ tin cậy cao nhất, thử THÊM 1 hộp cắt RỘNG HƠN ~30%
  // (cùng tâm) ngoài hộp mặc định — đề phòng ước lượng "module size" (từ
  // đó suy ra kích thước hộp cắt, xem qrLocator.js) bị lệch so với QR
  // thực tế (VD: QR version cao hơn dự đoán, ảnh chụp nghiêng làm biến
  // dạng phối cảnh nhẹ khiến module size đo được không đều giữa các
  // hướng...). Không nên áp dụng cho MỌI vùng ứng viên (sẽ chậm không cần
  // thiết) — chỉ 2 vùng tin cậy nhất vì đó gần như chắc chắn là finder
  // pattern thật, còn các vùng còn lại là dự phòng phụ nên giữ 1 hộp/vùng
  // cho nhanh.
  const EXPANDED_PADDING_REGIONS = 2
  const EXPAND_MULT = 1.3

  for (let i = 0; i < regions.length; i++) {
    const region = regions[i]
    const imageData = drawRegionToTarget(bitmap, naturalWidth, naturalHeight, region, LOCATED_TARGET_SIZE, LOCATED_MAX_SIZE)
    const result = tryAllVariants(imageData)
    if (result) return result

    if (i < EXPANDED_PADDING_REGIONS) {
      const cx = region.x + region.w / 2
      const cy = region.y + region.h / 2
      const w = Math.min(1, region.w * EXPAND_MULT)
      const h = Math.min(1, region.h * EXPAND_MULT)
      const expanded = { x: Math.max(0, cx - w / 2), y: Math.max(0, cy - h / 2), w, h }
      const expandedImageData = drawRegionToTarget(bitmap, naturalWidth, naturalHeight, expanded, LOCATED_TARGET_SIZE, LOCATED_MAX_SIZE)
      const expandedResult = tryAllVariants(expandedImageData)
      if (expandedResult) return expandedResult
    }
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
// Trần an toàn cho tile — thấp hơn LOCATED_MAX_SIZE vì có thể tới 9 tile
// phải xử lý trong 1 lượt (đây là phương án cứu cánh cuối cùng, dùng khi
// bước định vị hoàn toàn thất bại), cần cân bằng giữa giữ chi tiết cho QR
// mật độ dày và tránh xử lý quá lâu trên ảnh gốc rất lớn.
const TILE_MAX_SIZE = 2000

function tryTiledScan(bitmap, naturalWidth, naturalHeight) {
  const longestSide = Math.max(naturalWidth, naturalHeight)
  if (longestSide < TILE_MIN_SOURCE_SIZE) return null

  for (const region of TILE_REGIONS) {
    const imageData = drawRegionToTarget(bitmap, naturalWidth, naturalHeight, region, TILE_TARGET_SIZE, TILE_MAX_SIZE)
    const result = tryAllVariants(imageData)
    if (result) return result
  }
  return null
}

/**
 * Chạy toàn bộ các lớp giải mã "nặng" (sau khi BarcodeDetector gốc +
 * ZXing/html5-qrcode ở mức ảnh gốc đã thử mà không được), theo thứ tự ưu
 * tiên CHI PHÍ THẤP + TỈ LỆ THÀNH CÔNG CAO trước:
 *
 *  1. Quét theo vùng đã định vị (finder-pattern) — RẺ NHẤT (bước dò chỉ
 *     ~O(w×h) tuyến tính, ~100-200ms) và THƯỜNG THÀNH CÔNG NGAY với đúng
 *     kiểu ảnh phổ biến nhất khi quét bằng chọn file: ảnh chụp CẢ TẤM THẺ,
 *     QR chỉ là 1 góc nhỏ trong khung hình — nên đặt lên ĐẦU TIÊN thay vì
 *     đợi qua các bước xử lý toàn ảnh vốn hầu như vô ích cho đúng kiểu
 *     ảnh này (phần thẻ không phải QR chiếm đa số ảnh, "pha loãng" mọi
 *     biến thể tiền xử lý toàn ảnh) mà lại tốn phần lớn thời gian.
 *  2. jsQR THÔ (không tiền xử lý) trên vài mức resize TOÀN ảnh — rẻ, bắt
 *     trường hợp QR chiếm phần lớn/toàn bộ khung hình (ảnh đã crop sẵn
 *     vào đúng mã QR) mà đủ nét để đọc ngay không cần định vị.
 *  3. jsQR ở nhiều mức resize TOÀN ẢNH (kể cả độ phân giải gốc) × 6 biến
 *     thể tiền xử lý — tốn kém nhất, chỉ thật sự cần khi QR chiếm phần
 *     lớn khung hình NHƯNG ảnh bị mờ/thiếu sáng/tương phản kém (bước 2 đã
 *     thử jsQR thô mà chưa được).
 *  4. Quét theo lưới tile phủ toàn ảnh — phương án cứu cánh cuối cùng khi
 *     bước định vị (finder-pattern) không tìm thấy dấu hiệu nào.
 *
 * `bitmap` cần là một CanvasImageSource hợp lệ (ImageBitmap là lựa chọn
 * chuẩn vì dùng được cả trên main thread lẫn trong Worker).
 */
export function decodeHeavyLayers(bitmap, naturalWidth, naturalHeight) {
  const longestSide = Math.max(naturalWidth, naturalHeight)
  const sizesToTry = [...new Set([longestSide, ...RESIZE_LEVELS])]
    .filter((s) => s <= longestSide)
    .sort((a, b) => b - a)

  // Bước 1: định vị trước rồi cắt+phóng to — ưu tiên hàng đầu (xem lý do
  // ở doc-comment trên).
  const locatedResult = tryLocatedScan(bitmap, naturalWidth, naturalHeight)
  if (locatedResult) return locatedResult

  // Bước 2: cache lại ImageData của từng mức resize toàn ảnh (dùng lại ở
  // bước 3 nếu cần, tránh vẽ lại canvas 2 lần) + thử ngay jsQR thô.
  const fullSizeImageDataBySize = new Map()
  for (const size of sizesToTry) {
    const imageData = drawRegionToTarget(bitmap, naturalWidth, naturalHeight, FULL_REGION, size)
    fullSizeImageDataBySize.set(size, imageData)
    const result = tryJsQR(imageData)
    if (result) return result
  }

  // Bước 3: vòng lặp đầy đủ 6 biến thể tiền xử lý trên từng mức resize
  // toàn ảnh (tái dùng ImageData đã cache ở bước 2, chỉ tính lại các biến
  // thể 2-6 vì biến thể 1 - jsQR thô - đã thử và biết chắc là thất bại).
  for (const size of sizesToTry) {
    const imageData = fullSizeImageDataBySize.get(size)
    const result = tryAllVariants(imageData, { skipRaw: true })
    if (result) return result
  }

  // Bước 4: quét theo lưới tile — cứu cánh cuối cùng.
  const tiledResult = tryTiledScan(bitmap, naturalWidth, naturalHeight)
  if (tiledResult) return tiledResult

  return null
}
