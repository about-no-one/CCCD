// Quản lý một nhóm Web Worker để chạy các lớp giải mã QR nặng SONG SONG
// thật sự (đa nhân CPU), thay vì chỉ xen kẽ bất đồng bộ trên 1 luồng như
// trước — cho phép xử lý nhiều ảnh trong 1 lượt quét folder mà không làm
// đơ giao diện (thanh tiến trình, nút bấm... vẫn phản hồi mượt trong lúc
// các ảnh khó đang được xử lý).
//
// Có phát hiện hỗ trợ trình duyệt (Worker / OffscreenCanvas /
// createImageBitmap) và tự tắt nếu môi trường không hỗ trợ đầy đủ — khi
// đó caller (qrReader.js) sẽ tự chạy decodeHeavyLayers trực tiếp trên
// main thread như phương án dự phòng, đảm bảo tính năng luôn hoạt động
// (chỉ chậm hơn, không bao giờ "mất tính năng" vì thiếu Worker).

const POOL_SIZE = Math.max(
  1,
  Math.min(4, (typeof navigator !== 'undefined' && navigator.hardwareConcurrency) || 4),
)

let supported =
  typeof Worker !== 'undefined' &&
  typeof OffscreenCanvas !== 'undefined' &&
  typeof createImageBitmap !== 'undefined'

let workerEntries = null // Array<{ worker: Worker, load: number }> | null
let nextRequestId = 0
const pendingRequests = new Map() // id -> { resolve, reject, entry }

function handleWorkerMessage(entry) {
  return (event) => {
    const { id, result, error } = event.data
    const pending = pendingRequests.get(id)
    if (!pending) return
    pendingRequests.delete(id)
    entry.load = Math.max(0, entry.load - 1)
    if (error) pending.reject(new Error(error))
    else pending.resolve(result)
  }
}

function handleWorkerError() {
  // Lỗi cấp Worker (VD script load fail) — không còn tin cậy được nữa,
  // chuyển toàn bộ về chạy trên main thread cho các lượt gọi tiếp theo.
  supported = false
}

function ensureWorkerPool() {
  if (workerEntries) return workerEntries
  workerEntries = Array.from({ length: POOL_SIZE }, () => {
    const worker = new Worker(new URL('./qrWorker.js', import.meta.url), { type: 'module' })
    const entry = { worker, load: 0 }
    worker.onmessage = handleWorkerMessage(entry)
    worker.onerror = handleWorkerError
    return entry
  })
  return workerEntries
}

function pickLeastBusyEntry(entries) {
  let best = entries[0]
  for (const entry of entries) {
    if (entry.load < best.load) best = entry
  }
  return best
}

export function isWorkerDecodeSupported() {
  return supported
}

/**
 * Chạy các lớp giải mã nặng cho 1 file trong Web Worker.
 * Trả về Promise<string|null> — chuỗi nội dung QR, hoặc null nếu Worker
 * không tìm thấy QR nào. Ném lỗi nếu Worker gặp sự cố (caller nên tự
 * fallback về decodeHeavyLayers trên main thread khi bắt được lỗi này).
 */
export function runHeavyDecodeInWorker(file) {
  if (!supported) {
    return Promise.reject(new Error('Web Worker không được hỗ trợ trong môi trường này'))
  }
  const entries = ensureWorkerPool()
  const entry = pickLeastBusyEntry(entries)
  const id = nextRequestId++

  entry.load += 1
  return new Promise((resolve, reject) => {
    pendingRequests.set(id, { resolve, reject })
    entry.worker.postMessage({ id, file })
  })
}
