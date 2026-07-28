import { Html5Qrcode, Html5QrcodeSupportedFormats } from 'html5-qrcode'
import { getQRBarcodeDetector } from './barcodeDetector'
import { decodeHeavyLayers } from './qrDecodeCore'
import { runHeavyDecodeInWorker, isWorkerDecodeSupported } from './qrWorkerPool'

// ---------------------------------------------------------------------
// TRIẾT LÝ CỦA FILE NÀY: ưu tiên KHÔNG SÓT QR hơn tốc độ xử lý. Với
// quét folder/nhiều file, người dùng chấp nhận chờ lâu hơn để đổi lấy độ
// chuẩn xác cao nhất — các lớp nặng (qrDecodeCore.js) "thử mọi cách hợp
// lý" thay vì dừng sớm để tiết kiệm thời gian.
//
// Để việc đó không làm treo giao diện, các lớp nặng được chạy trong Web
// Worker (xem qrWorkerPool.js) — main thread (file này) chỉ còn giữ lại
// 2 lớp ĐẦU vốn PHỤ THUỘC DOM nên bắt buộc phải chạy ở đây:
//  - BarcodeDetector gốc trình duyệt (nhận ImageBitmap).
//  - html5-qrcode/ZXing (tự quản lý DOM nội bộ qua container ẩn).
// Cả 2 lớp này cũng thường là lớp NHANH NHẤT và xử lý được đa số ảnh rõ
// nét, nên phần lớn ảnh sẽ có kết quả gần như tức thời mà không cần đụng
// tới Worker/các lớp nặng ở dưới.
// ---------------------------------------------------------------------

// ---------------------------------------------------------------------
// Lớp giải mã bằng html5-qrcode (ZXing) — nhạy và bền hơn jsQR đáng kể
// với QR nhỏ, mờ, nghiêng hoặc thiếu sáng.
//
// Một instance Html5Qrcode dùng chung 1 vùng canvas nội bộ — gọi
// scanFile() đồng thời nhiều lần trên CÙNG 1 instance sẽ đụng độ. Để có
// thể quét nhiều file song song khi xử lý folder, duy trì một pool nhỏ
// gồm vài instance độc lập, mỗi lượt quét "mượn" 1 instance rảnh rồi trả
// lại sau khi xong.
// ---------------------------------------------------------------------
const SCANNER_POOL_SIZE = 3

function createHiddenScannerInstance(index) {
  const id = `cccd-hidden-file-scan-container-${index}`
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
  return new Html5Qrcode(id, {
    verbose: false,
    formatsToSupport: [Html5QrcodeSupportedFormats.QR_CODE],
  })
}

let freeScanners = null // Html5Qrcode[] | null — hàng đợi instance đang rảnh
const scannerWaiters = [] // resolve-callback của các lượt đang chờ tới lượt

function ensureScannerPoolInitialized() {
  if (!freeScanners) {
    freeScanners = Array.from({ length: SCANNER_POOL_SIZE }, (_, i) => createHiddenScannerInstance(i))
  }
}

function acquireScanner() {
  ensureScannerPoolInitialized()
  if (freeScanners.length > 0) {
    return Promise.resolve(freeScanners.pop())
  }
  return new Promise((resolve) => scannerWaiters.push(resolve))
}

function releaseScanner(scanner) {
  const nextWaiter = scannerWaiters.shift()
  if (nextWaiter) {
    nextWaiter(scanner)
  } else {
    freeScanners.push(scanner)
  }
}

async function tryHtml5Qrcode(file) {
  const scanner = await acquireScanner()
  try {
    const text = await scanner.scanFile(file, false)
    return text || null
  } catch {
    // html5-qrcode ném lỗi khi không tìm thấy QR (không phải chỉ khi lỗi
    // đọc file) — coi như "không tìm thấy", để rơi xuống các phương án khác.
    return null
  } finally {
    releaseScanner(scanner)
  }
}

/**
 * Giải mã QR code từ một file ảnh.
 * Trả về chuỗi nội dung QR, hoặc null nếu không tìm thấy QR nào trong ảnh.
 *
 * Thứ tự thử (dừng ngay khi thành công), ưu tiên độ chuẩn xác:
 *  1. BarcodeDetector gốc của trình duyệt (main thread).
 *  2. html5-qrcode / ZXing ở độ phân giải gốc (main thread).
 *  3-5. Các lớp nặng (jsQR đa mức resize × 4 biến thể tiền xử lý, quét
 *     theo vùng đã định vị, quét theo lưới tile) — chạy trong Web Worker
 *     khi trình duyệt hỗ trợ để không chặn giao diện; tự động rơi về
 *     chạy trực tiếp trên main thread nếu Worker không khả dụng hoặc gặp
 *     lỗi giữa chừng, đảm bảo tính năng luôn hoạt động.
 */
export async function decodeQRFromFile(file) {
  let bitmap
  try {
    // imageOrientation: 'from-image' — tự xoay/lật ảnh theo thẻ EXIF
    // Orientation (phổ biến ở ảnh chụp bằng điện thoại, đặc biệt iPhone),
    // GIỐNG cách html5-qrcode (dùng thẻ <img>, luôn tự xoay theo EXIF)
    // đang thấy ảnh. Nếu không set, một số trình duyệt trả bitmap theo
    // đúng pixel thô CHƯA xoay -> BarcodeDetector/jsQR và html5-qrcode có
    // thể "nhìn" 2 hướng ảnh khác nhau cho cùng 1 file, gây kết quả không
    // nhất quán giữa các lớp giải mã (đọc được ở lớp này nhưng lại không
    // ở lớp kia dù thử trên cùng ảnh).
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
  } catch {
    throw new Error('Không đọc được ảnh (định dạng có thể không được trình duyệt hỗ trợ)')
  }

  try {
    const detector = await getQRBarcodeDetector()
    if (detector) {
      try {
        const barcodes = await detector.detect(bitmap)
        if (barcodes.length > 0) return barcodes[0].rawValue
      } catch {
        // Rơi xuống các bước dưới nếu BarcodeDetector gặp lỗi với ảnh này.
      }
    }

    const html5Result = await tryHtml5Qrcode(file)
    if (html5Result) return html5Result

    if (isWorkerDecodeSupported()) {
      try {
        return await runHeavyDecodeInWorker(file)
      } catch {
        // Worker gặp lỗi (hiếm gặp) -> không bỏ cuộc, thử lại ngay trên
        // main thread bằng chính bitmap đã có sẵn.
      }
    }

    return decodeHeavyLayers(bitmap, bitmap.width, bitmap.height)
  } finally {
    bitmap.close()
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
