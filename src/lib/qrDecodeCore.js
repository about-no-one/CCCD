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
import { locateQRRegions, locateQRRegionsVerified, LOCATOR_WORKING_SIZE } from './qrLocator'
import { tryZXing } from './zxingDecode'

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

// QUAN TRỌNG: qua đo đạc thực tế, ZXing không chỉ ĐỌC ĐƯỢC nhiều ca khó
// hơn jsQR (xem zxingDecode.js) mà còn NHANH HƠN RẤT NHIỀU trên các ứng
// viên SAI — thuật toán dò finder-pattern nội bộ của jsQR có thể loay
// hoay quét rất lâu trước khi chịu bó tay trên nền hoạ tiết dày (đo được
// tới 800ms+ CHO MỖI LẦN THỬ THẤT BẠI), trong khi ZXing thất bại nhanh
// hơn nhiều (dưới 100ms, kể cả trên đúng những ứng viên khiến jsQR ì ạch).
// Vì vậy các lượt "thử rẻ" (quét nhanh qua nhiều ứng viên) chỉ dùng
// ZXING, KHÔNG kèm jsQR nữa — từng thử kèm "ZXing trước, jsQR sau nếu
// ZXing thất bại" nhưng vẫn chậm y hệt lúc trước vì jsQR (chậm) vẫn được
// gọi mỗi khi ZXing thất bại (tức hầu hết các ứng viên sai). jsQR vẫn
// được thử đầy đủ ở lớp biến thể riêng (tryAllVariants, chỉ áp dụng cho
// top 3 ứng viên tin cậy nhất) — không mất hẳn, chỉ không dùng ở lượt
// quét rẻ/nhiều ứng viên nữa.
function tryZXingOnly(imageData) {
  return tryZXing(imageData)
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
//  7. ZXing (thay cho jsQR) trên ẢNH GỐC (chưa qua biến thể nào) — lớp
//     cuối cùng, dành cho trường hợp bản thân THUẬT TOÁN jsQR gặp khó (đã
//     kiểm chứng: có ảnh jsQR thất bại ở TẤT CẢ 6 biến thể trên nhưng
//     ZXing đọc được ngay trên ảnh chưa qua xử lý gì — xem zxingDecode.js
//     để biết lý do). LƯU Ý: các lượt "thử rẻ" phía trên (tryZXingOnly)
//     đã thử ZXing trên ẢNH GỐC trước khi gọi tới đây rồi — nếu bên gọi
//     xác nhận điều đó (qua `options.skipZXingRaw`), bước 7 này sẽ bỏ
//     qua để khỏi lặp lại vô ích. Biến thể 1 (jsQR trên ảnh gốc) thì LUÔN
//     chạy vì lượt rẻ giờ CHỈ dùng ZXing (không kèm jsQR nữa — xem lý do
//     ở tryZXingOnly phía trên), nên jsQR trên ảnh gốc chưa từng được thử.
//
// `deadline` (tuỳ chọn): nếu được truyền, kiểm tra TRƯỚC MỖI biến thể —
// hàm này gộp tới 7 lượt thử liền trong 1 lời gọi, nếu không kiểm tra
// từng bước thì 1 lời gọi duy nhất có thể "tràn" quá ngân sách thời gian
// đã dành cho các lớp phía trên/dưới nó (đã gặp thực tế: lớp dự phòng
// sau tryAllVariants() bị "cướp" gần hết ngân sách chỉ vì 1-2 lời gọi
// tryAllVariants() chạy chậm hơn dự kiến ở ứng viên sai).
function tryAllVariants(imageData, options, deadline) {
  const expired = () => deadline !== undefined && Date.now() > deadline
  const skipZXingRaw = options && options.skipZXingRaw
  let result = tryJsQR(imageData)
  if (result) return result
  if (expired()) return null

  const contrasted = cloneImageData(imageData)
  enhanceContrast(contrasted)
  result = tryJsQR(contrasted)
  if (result) return result
  if (expired()) return null

  sharpen(contrasted)
  result = tryJsQR(contrasted)
  if (result) return result
  if (expired()) return null

  sharpen(contrasted)
  result = tryJsQR(contrasted)
  if (result) return result
  if (expired()) return null

  const embolded = cloneImageData(imageData)
  adaptiveBinarize(embolded)
  dilateDark(embolded, 1)
  result = tryJsQR(embolded)
  if (result) return result
  if (expired()) return null

  const otsuEmbolded = cloneImageData(imageData)
  otsuBinarize(otsuEmbolded)
  dilateDark(otsuEmbolded, 1)
  result = tryJsQR(otsuEmbolded)
  if (result) return result
  if (expired()) return null

  // Nếu skipZXingRaw=true, bên gọi đã tự thử ZXing trên CHÍNH imageData
  // gốc này rồi (qua tryZXingOnly ở lượt rẻ trước đó) — gọi lại chắc chắn
  // cho cùng kết quả (thất bại), nên bỏ qua để khỏi lãng phí.
  if (!skipZXingRaw) {
    result = tryZXing(imageData)
    if (result) return result
  }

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
// LƯU Ý QUAN TRỌNG: đã kiểm chứng qua nhiều ảnh CCCD thật rằng KHÔNG có 1
// kích thước "target" cố định nào phù hợp cho MỌI ảnh — cùng 1 vùng QR đã
// định vị đúng, có ảnh chỉ đọc được khi phóng to đúng 1200px (1500px lại
// đọc hỏng), có ảnh khác lại chỉ đọc được ở 1800-2000px (1200-1500px đều
// hỏng). Nhiều khả năng do cách jsQR lấy mẫu pixel theo lưới module nội
// bộ nhạy với tỉ lệ phóng to cụ thể (kiểu hiệu ứng Moiré/răng cưa khi
// lưới module gần trùng bội số nguyên với lưới pixel) — một chênh lệch
// nhỏ trong tỉ lệ phóng to có thể quyết định đọc được hay không dù nhìn
// bằng mắt hai kết quả trông gần như nhau.
// Do đó, thay vì 1 giá trị, thử LẦN LƯỢT vài mức khác nhau cho mỗi ứng
// viên — chi phí tăng thêm không quá lớn (mỗi lượt thử vẫn rẻ, dừng ngay
// khi thành công) nhưng tăng đáng kể tỉ lệ đọc được.
const LOCATED_TARGET_SIZES = [1200, 1500]
// Trần an toàn cho vùng đã định vị: chỉ giới hạn để canvas/jsQR không xử
// lý ảnh quá lớn gây chậm, KHÔNG phải mức resize mong muốn — xem giải
// thích chi tiết ở drawRegionToTarget(). Đặt cao hơn LOCATED_TARGET_SIZE
// để QR mật độ dày (cần nhiều pixel/module hơn QR thường) vẫn giữ được
// độ phân giải gốc khi vùng cắt native đã đủ lớn — nhưng KHÔNG quá cao,
// vì với ảnh gốc rất lớn (thường gặp khi chụp cả tấm thẻ bằng điện thoại
// đời mới), giữ nguyên độ phân giải gốc cho MỖI vùng ứng viên (có tới 8
// vùng) khiến từng lượt gọi jsQR tốn tới vài giây, nhân lên rất nhanh khi
// nhiều ứng viên đều sai. 1800 vẫn đủ hào phóng cho QR mật độ dày (đã
// kiểm chứng qua nhiều ảnh CCCD thật) mà giữ mỗi lượt thử đủ rẻ.
const LOCATED_MAX_SIZE = 1800

function tryLocatedScan(bitmap, naturalWidth, naturalHeight, deadline) {
  const longestSide = Math.max(naturalWidth, naturalHeight)
  const locatorImageData = drawRegionToTarget(bitmap, naturalWidth, naturalHeight, FULL_REGION, Math.min(longestSide, LOCATOR_WORKING_SIZE))
  // Lấy 8 (thay vì 5) ứng viên — với ảnh có hoạ tiết thẻ phức tạp, vùng
  // chứa QR thật đôi khi không xếp hạng #1 (xem checkFinderRatio) — mở
  // rộng số ứng viên tăng khả năng vùng đúng vẫn được thử tới dù không
  // phải hạng cao nhất, mà chi phí thêm không đáng kể vì bước dò
  // (locateQRRegions) chỉ chạy 1 lần, KHÔNG lặp lại theo số ứng viên.
  const regions = locateQRRegions(locatorImageData, 8)

  // QUAN TRỌNG: với nhiều ứng viên hơn (8), nếu áp dụng NGAY đủ 6 biến
  // thể tiền xử lý cho TỪNG ứng viên thì trường hợp xấu nhất (toàn bộ
  // ứng viên đều sai — ảnh có hoạ tiết thẻ phức tạp gây nhiều "hoa văn
  // định vị giả") sẽ cực kỳ chậm. Thay vào đó, chia làm 2 lượt:
  //  1. jsQR THÔ (rẻ) trên TẤT CẢ ứng viên trước — nếu QR đủ nét, thường
  //     đọc được ngay ở vùng đúng mà chẳng cần biến thể nào cả.
  //  2. Chỉ với vài ứng viên tin cậy NHẤT mới áp dụng đủ 6 biến thể (và
  //     thêm 1 hộp cắt rộng hơn dự phòng) — giới hạn số lượng để tránh
  //     lãng phí thời gian vào các ứng viên gần như chắc chắn sai.
  // Đồng thời kiểm tra `deadline` trước MỖI lượt thử — với ảnh có nhiều
  // ứng viên SAI trên nền lớn (thẻ chụp trong túi nhựa hoạ tiết dày...),
  // từng lượt thử tuy rẻ nhưng cộng dồn qua 8+ ứng viên vẫn có thể vượt
  // quá thời gian chấp nhận được — dừng NGAY khi hết ngân sách thời gian
  // thay vì cố chạy hết toàn bộ danh sách.
  const imageDataByRegion = []
  for (let i = 0; i < regions.length; i++) {
    const region = regions[i]
    if (Date.now() > deadline) return null
    // Dùng size ĐẦU TIÊN trong LOCATED_TARGET_SIZES làm bản lưu cache cho
    // bước biến thể nặng phía dưới (chỉ cache 1 bản, không cache hết mọi
    // size để đỡ tốn bộ nhớ) — các size còn lại chỉ thử nhanh rồi bỏ,
    // không cần giữ lại.
    // Dùng ZXing trước cho MỌI ứng viên (không chỉ vài hạng đầu) — qua đo
    // đạc thực tế, ZXing nhanh HƠN CẢ jsQR trên phần lớn ứng viên, kể cả
    // ứng viên sai (xem giải thích ở tryZXingOnly phía trên), nên
    // không còn lý do gì để hạn chế chỉ dùng cho vài ứng viên tin cậy
    // nhất như trước nữa.
    const imageData = drawRegionToTarget(bitmap, naturalWidth, naturalHeight, region, LOCATED_TARGET_SIZES[0], LOCATED_MAX_SIZE)
    imageDataByRegion.push(imageData)
    let result = tryZXingOnly(imageData)
    if (result) return result
    for (let s = 1; s < LOCATED_TARGET_SIZES.length; s++) {
      if (Date.now() > deadline) return null
      const altImageData = drawRegionToTarget(bitmap, naturalWidth, naturalHeight, region, LOCATED_TARGET_SIZES[s], LOCATED_MAX_SIZE)
      result = tryZXingOnly(altImageData)
      if (result) return result
    }
  }

  // Lượt "mở rộng hộp cắt" RẺ (chỉ ZXing, không kèm 6 biến thể jsQR) trên
  // NHIỀU ứng viên chính — đề phòng tâm cụm ước lượng (centroid) bị LỆCH
  // khỏi tâm QR thật (rất hay gặp trên ảnh nền hoạ tiết dày: hộp cắt mặc
  // định TRÙNG MỘT PHẦN QR thật nhưng không đủ giữa/đủ rộng để đọc được).
  // Qua kiểm thử trên nhiều ảnh CCCD thật, mức mở rộng "vừa đủ" để vớt
  // lại các trường hợp này KHÔNG CỐ ĐỊNH — có ảnh cần phóng thêm 1.6 lần,
  // có ảnh cần 2 lần, có ảnh cần 3 lần, thậm chí KHÔNG ĐƠN ĐIỆU (thử 2x
  // thành công nhưng 2.5x lại thất bại) — giống hiện tượng nhạy cảm tỉ lệ
  // lấy mẫu đã gặp ở nơi khác trong file này. Vì không có 1 giá trị nào
  // đáng tin cậy, thử LẦN LƯỢT vài mức khác nhau. Chỉ dùng ZXing (rẻ,
  // không kèm 6 biến thể jsQR) nên có thể thử nhiều mức × nhiều ứng viên
  // mà vẫn đủ nhanh.
  const EXPAND_MULTS = [1.6, 2.2, 3]
  const EXPAND_CANDIDATE_REGIONS = regions.length
  for (let i = 0; i < EXPAND_CANDIDATE_REGIONS; i++) {
    const region = regions[i]
    const cx = region.x + region.w / 2
    const cy = region.y + region.h / 2
    for (const mult of EXPAND_MULTS) {
      if (Date.now() > deadline) return null
      const w = Math.min(1, region.w * mult)
      const h = Math.min(1, region.h * mult)
      const expanded = { x: Math.max(0, cx - w / 2), y: Math.max(0, cy - h / 2), w, h }
      const expandedImageData = drawRegionToTarget(bitmap, naturalWidth, naturalHeight, expanded, LOCATED_TARGET_SIZES[0], LOCATED_MAX_SIZE)
      const result = tryZXingOnly(expandedImageData)
      if (result) return result
    }
  }

  // Lưới tile RẺ (chỉ ZXing) phủ đều toàn ảnh — xem giải thích chi tiết ở
  // CHEAP_TILE_REGIONS phía dưới. Đặt Ở ĐÂY (trước lớp biến thể đầy đủ
  // tốn kém, sau các lượt dựa vào finder-pattern đã có) vì đây là phương
  // án "không phụ thuộc kết quả dò" duy nhất còn lại mà vẫn đủ RẺ để thử
  // trước khi phải trả giá đắt hơn nhiều cho tryAllVariants.
  for (const region of CHEAP_TILE_REGIONS) {
    for (const cheapTileSize of CHEAP_TILE_TARGET_SIZES) {
      if (Date.now() > deadline) return null
      const imageData = drawRegionToTarget(bitmap, naturalWidth, naturalHeight, region, cheapTileSize, LOCATED_MAX_SIZE)
      const result = tryZXingOnly(imageData)
      if (result) return result
    }
  }

  const FULL_VARIANT_REGIONS = 3

  // Dành riêng ~3s cuối của ngân sách cho lớp dò DỰ PHÒNG bên dưới (xem
  // giải thích ở đó) — nếu không, khi TOÀN BỘ top 3 ứng viên chính đều
  // sai (ảnh nền hoạ tiết rất dày), việc thử đủ 6 biến thể cho từng ứng
  // viên SAI đó có thể chiếm hết sạch ngân sách còn lại trước khi bao giờ
  // chạy tới được lớp dự phòng — khiến lớp dự phòng dù đã viết ra vẫn
  // không bao giờ có cơ hội thực thi.
  const FALLBACK_RESERVE_MS = 4500
  const primaryVariantDeadline = Math.min(deadline, deadline - FALLBACK_RESERVE_MS)

  for (let i = 0; i < Math.min(FULL_VARIANT_REGIONS, regions.length); i++) {
    if (Date.now() > primaryVariantDeadline) break
    const result = tryAllVariants(imageDataByRegion[i], { skipZXingRaw: true }, primaryVariantDeadline)
    if (result) return result
  }

  // DỰ PHÒNG: nếu TOÀN BỘ ứng viên từ locateQRRegions() (bộ dò CHÍNH) đều
  // thất bại — thường gặp ở ảnh có NỀN HOẠ TIẾT RẤT DÀY (vân gỗ, vải bàn
  // chụp cùng khung hình...) khiến hàng trăm điểm khớp giả từ nền lấn át
  // hoàn toàn vài điểm khớp thật của QR, đẩy vùng đúng ra khỏi top 8 —
  // thử thêm bộ dò DỰ PHÒNG có xác nhận đường chéo (locateQRRegionsVerified,
  // xem qrLocator.js) để lọc bớt nhiễu nền, tăng khả năng "vớt" lại được
  // vùng đúng dù độ tin cậy tuyệt đối của nó thấp. Chỉ jsQR THÔ (rẻ) trên
  // từng ứng viên, bám sát ngân sách thời gian còn lại — đây là lớp cứu
  // cánh cuối trước khi rơi xuống các bước xử lý toàn ảnh còn tốn kém hơn
  // nhiều (bước 2-3 trong decodeHeavyLayers).
  const verifiedRegions = locateQRRegionsVerified(locatorImageData, 12)
  for (const region of verifiedRegions) {
    for (const targetSize of LOCATED_TARGET_SIZES) {
      if (Date.now() > deadline) return null
      const imageData = drawRegionToTarget(bitmap, naturalWidth, naturalHeight, region, targetSize, LOCATED_MAX_SIZE)
      const result = tryZXingOnly(imageData)
      if (result) return result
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

// Lưới tile NHỎ HƠN, RẺ HƠN (chỉ ZXing, không kèm 6 biến thể jsQR) — bổ
// sung cho locateQRRegions()/locateQRRegionsVerified() ở trên. Qua kiểm
// thử trên ảnh CCCD thật, có trường hợp tâm cụm ước lượng của CẢ HAI bộ
// dò đều lệch quá xa khỏi QR thật (không mở rộng hộp cắt nào — kể cả
// EXPAND_MULTS ở trên — chạm tới được), trong khi 1 lưới tile phủ đều cả
// ảnh (không phụ thuộc kết quả dò finder-pattern) lại tìm ra ngay. Dùng
// tile 28% (thay vì 50% như TILE_REGIONS ở dưới, vốn quá loãng cho QR nhỏ
// nằm lọt thỏm trong ảnh lớn) + chỉ ZXing (rẻ) nên có thể quét dày mà vẫn
// đủ nhanh, đặt TRƯỚC lớp biến thể đầy đủ (tốn kém hơn nhiều) trong
// tryLocatedScan.
const CHEAP_TILE_REGIONS = generateTileGrid(0.28, 0.14)
const CHEAP_TILE_TARGET_SIZES = [1200, 1500]

function tryTiledScan(bitmap, naturalWidth, naturalHeight, deadline) {
  const longestSide = Math.max(naturalWidth, naturalHeight)
  if (longestSide < TILE_MIN_SOURCE_SIZE) return null

  for (const region of TILE_REGIONS) {
    if (Date.now() > deadline) return null
    const imageData = drawRegionToTarget(bitmap, naturalWidth, naturalHeight, region, TILE_TARGET_SIZE, TILE_MAX_SIZE)
    const result = tryAllVariants(imageData, undefined, deadline)
    if (result) return result
  }
  return null
}

// Ngân sách thời gian TỔNG cho toàn bộ decodeHeavyLayers — bất kể ảnh khó
// đến đâu (thẻ trong túi nhựa hoạ tiết dày, QR mờ/nhiễu...), pipeline
// LUÔN dừng lại và trả về null trong khoảng thời gian này thay vì tiếp
// tục vét cạn hết mọi phương án dự phòng (có thể mất tới cả phút với ảnh
// lớn/phức tạp — trải nghiệm người dùng không chấp nhận được dù cuối
// cùng có đọc được hay không). Các ca thành công thực tế (QR rõ, hoặc QR
// mờ/nhỏ nhưng còn đọc được) đều hoàn tất trong vài giây đầu qua bước
// định vị (bước 1) — ngân sách 8s chỉ thực sự "cắt" vào các bước dự phòng
// tốn kém phía sau (bước 3, 4) khi ảnh nhiều khả năng KHÔNG đọc được nữa.
const TIME_BUDGET_MS = 10000

/**
 * Chạy toàn bộ các lớp giải mã "nặng" (sau khi BarcodeDetector gốc +
 * ZXing/html5-qrcode ở mức ảnh gốc đã thử mà không được), theo thứ tự ưu
 * tiên CHI PHÍ THẤP + TỈ LỆ THÀNH CÔNG CAO trước, có giới hạn thời gian
 * tổng (xem TIME_BUDGET_MS):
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
  const deadline = Date.now() + TIME_BUDGET_MS
  const longestSide = Math.max(naturalWidth, naturalHeight)
  const sizesToTry = [...new Set([longestSide, ...RESIZE_LEVELS])]
    .filter((s) => s <= longestSide)
    .sort((a, b) => b - a)

  // Bước 1: định vị trước rồi cắt+phóng to — ưu tiên hàng đầu (xem lý do
  // ở doc-comment trên).
  const locatedResult = tryLocatedScan(bitmap, naturalWidth, naturalHeight, deadline)
  if (locatedResult) return locatedResult
  if (Date.now() > deadline) return null

  // Bước 2: cache lại ImageData của từng mức resize toàn ảnh (dùng lại ở
  // bước 3 nếu cần, tránh vẽ lại canvas 2 lần) + thử ngay jsQR/ZXing thô.
  const fullSizeImageDataBySize = new Map()
  for (const size of sizesToTry) {
    if (Date.now() > deadline) return null
    const imageData = drawRegionToTarget(bitmap, naturalWidth, naturalHeight, FULL_REGION, size)
    fullSizeImageDataBySize.set(size, imageData)
    const result = tryZXingOnly(imageData)
    if (result) return result
  }

  // Bước 3: vòng lặp đầy đủ 6 biến thể tiền xử lý trên từng mức resize
  // toàn ảnh (tái dùng ImageData đã cache ở bước 2, chỉ tính lại các biến
  // thể 2-6 vì biến thể 1 - jsQR thô - đã thử và biết chắc là thất bại).
  for (const size of sizesToTry) {
    if (Date.now() > deadline) return null
    const imageData = fullSizeImageDataBySize.get(size)
    const result = tryAllVariants(imageData, { skipZXingRaw: true }, deadline)
    if (result) return result
  }

  // Bước 4: quét theo lưới tile — cứu cánh cuối cùng.
  const tiledResult = tryTiledScan(bitmap, naturalWidth, naturalHeight, deadline)
  if (tiledResult) return tiledResult

  return null
}
