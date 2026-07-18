// Tạo canvas để vẽ/đọc pixel — hoạt động được ở CẢ 2 MÔI TRƯỜNG:
//  - Main thread: dùng <canvas> DOM bình thường (có `document`).
//  - Web Worker: không có `document`, dùng OffscreenCanvas thay thế.
// Nhờ vậy các hàm xử lý ảnh (resize/crop/getImageData) có thể dùng CHUNG
// 1 bộ code cho cả 2 nơi, không cần viết 2 phiên bản riêng.
export function createCanvas(width, height) {
  if (typeof document === 'undefined') {
    return new OffscreenCanvas(width, height)
  }
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  return canvas
}
