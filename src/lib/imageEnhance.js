// Tiện ích tiền xử lý ảnh để tăng khả năng đọc QR mờ, thiếu sáng, hoặc
// tương phản thấp (thường gặp ở CCCD cũ, ảnh chụp qua lớp nhựa phản
// quang, hoặc QR nhỏ chụp từ xa).
//
// Kỹ thuật dùng: chuyển ảnh xám (luminance) rồi kéo giãn histogram
// (contrast stretch) về toàn dải 0-255. jsQR nội bộ vẫn tự nhị phân hoá
// (adaptive threshold) trên từng ảnh đưa vào, nhưng nếu ảnh gốc có dải
// tương phản hẹp (VD: 80-180 thay vì 0-255) thì bước threshold nội bộ
// của jsQR dễ nhầm module đen/trắng ở vùng mờ. Kéo giãn tương phản trước
// giúp jsQR "nhìn" rõ hơn mà không cần đổi thư viện.

/**
 * Kéo giãn tương phản của một ImageData (chỉnh sửa tại chỗ - in place).
 * Trả về cùng object imageData đã đã được sau khi enhance.
 */
export function enhanceContrast(imageData) {
  const { data } = imageData
  const len = data.length

  // 1) Tính min/max độ sáng (luminance) toàn ảnh
  let min = 255
  let max = 0
  for (let i = 0; i < len; i += 4) {
    // Trọng số chuẩn cho luminance (giống chuyển đổi grayscale ITU-R BT.601)
    const lum = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]
    if (lum < min) min = lum
    if (lum > max) max = lum
  }

  const range = max - min
  // Ảnh đã có tương phản tốt (gần toàn dải) hoặc ảnh phẳng tuyệt đối
  // (range quá nhỏ, có thể là ảnh lỗi) -> bỏ qua để tránh khuếch đại nhiễu.
  if (range < 10 || range > 240) return imageData

  const scale = 255 / range

  // 2) Áp dụng kéo giãn + chuyển xám cho từng pixel (giữ alpha nguyên)
  for (let i = 0; i < len; i += 4) {
    const lum = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]
    let v = (lum - min) * scale
    if (v < 0) v = 0
    else if (v > 255) v = 255
    data[i] = v
    data[i + 1] = v
    data[i + 2] = v
  }

  return imageData
}

/**
 * Tạo bản sao ImageData đã enhance (không sửa ảnh gốc) - dùng khi cần
 * giữ lại ảnh gốc để thử lại phương án khác.
 */
export function withEnhancedCopy(imageData) {
  const clone = new ImageData(
    new Uint8ClampedArray(imageData.data),
    imageData.width,
    imageData.height,
  )
  return enhanceContrast(clone)
}

/**
 * Làm nét ảnh bằng convolution 3x3 kiểu "unsharp mask" (kernel Laplacian
 * đơn giản: tâm x5, 4 lân cận x-1). Khác với enhanceContrast (chỉ kéo
 * giãn dải sáng-tối đã có sẵn), sharpen thực sự khuếch đại chênh lệch
 * GIỮA CÁC PIXEL LÂN CẬN — đúng thứ cần thiết để "tách" module đen/trắng
 * của QR đang bị nhoè vào nhau do out-of-focus hoặc rung tay nhẹ, điều
 * mà contrast stretch đơn thuần không xử lý được (ảnh mờ đều có thể đã
 * chiếm toàn dải 0-255 nhưng biên vẫn nhoè).
 *
 * Giả định ảnh đầu vào đã ở dạng xám (R=G=B), nên chỉ cần convolve trên
 * 1 kênh rồi gán lại cho cả 3 — nhanh hơn convolve riêng từng kênh màu.
 * Gọi enhanceContrast() trước khi sharpen để có kết quả tốt nhất.
 */
export function sharpen(imageData) {
  const { width, height, data } = imageData
  if (width < 3 || height < 3) return imageData

  // Đọc từ bản sao (không đổi trong lúc convolve), ghi kết quả vào data gốc.
  const src = new Uint8ClampedArray(data)
  const srcAt = (x, y) => src[(y * width + x) * 4]

  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const center = srcAt(x, y)
      const sum =
        center * 5 - srcAt(x - 1, y) - srcAt(x + 1, y) - srcAt(x, y - 1) - srcAt(x, y + 1)
      let v = sum
      if (v < 0) v = 0
      else if (v > 255) v = 255
      const idx = (y * width + x) * 4
      data[idx] = v
      data[idx + 1] = v
      data[idx + 2] = v
    }
  }
  return imageData
}

/**
 * Tạo bản sao ImageData đã qua cả kéo giãn tương phản LẪN làm nét — tổ
 * hợp mạnh nhất cho ảnh QR vừa mờ vừa thiếu tương phản (trường hợp phổ
 * biến với ảnh CCCD chụp không kỹ hoặc bị nén nhiều lần).
 */
export function withSharpenedCopy(imageData) {
  const clone = new ImageData(
    new Uint8ClampedArray(imageData.data),
    imageData.width,
    imageData.height,
  )
  enhanceContrast(clone)
  sharpen(clone)
  return clone
}

/**
 * Nhị phân hoá ẢNH BẠC MÀU (mực phai không đều) bằng ngưỡng THÍCH ỨNG
 * CỤC BỘ thay vì 1 ngưỡng chung cho toàn ảnh.
 *
 * VẤN ĐỀ với contrast stretch / Otsu (ngưỡng toàn cục): nếu QR bị phai
 * màu không đều — nửa trên còn rõ, nửa dưới đã mờ gần bằng nền, hoặc có
 * bóng đổ/ánh sáng chiếu lệch — thì KHÔNG CÓ ngưỡng chung nào tách đúng
 * đen/trắng cho cả 2 vùng cùng lúc: ngưỡng đủ thấp để giữ vùng mờ thì
 * làm mất chi tiết vùng rõ, ngưỡng đủ cao cho vùng rõ thì xoá sạch vùng
 * mờ thành một màu.
 *
 * GIẢI PHÁP: so sánh từng điểm ảnh với ĐỘ SÁNG TRUNG BÌNH CỦA VÙNG LÂN
 * CẬN nó (thay vì trung bình toàn ảnh) — điểm tối hơn trung bình cục bộ
 * một mức C thì coi là module đen, sáng hơn thì coi là nền trắng. Nhờ
 * vậy vùng phai màu (nền + mực đều sáng hơn, nhưng mực vẫn tối hơn nền
 * NGAY TẠI CHỖ ĐÓ) vẫn được tách đúng.
 *
 * Cài đặt bằng "integral image" (ảnh tích luỹ) để tính trung bình 1 ô
 * vuông bất kỳ trong O(1), nên toàn bộ thuật toán chỉ mất O(width*height)
 * — đủ nhanh để áp dụng trên ảnh cỡ 1500-2400px.
 */
export function adaptiveBinarize(imageData, blockSize, bias = 7) {
  const { width, height, data } = imageData
  const size = width * height

  // 1) Chuyển xám.
  const gray = new Float64Array(size)
  for (let i = 0, p = 0; i < data.length; i += 4, p++) {
    gray[p] = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]
  }

  // blockSize mặc định co giãn theo kích thước ảnh — đủ lớn hơn 1 module
  // QR để tính được "nền cục bộ" ổn định, nhưng đủ nhỏ để vẫn thích ứng
  // được với biến thiên sáng/tối trong 1 tấm ảnh.
  const effectiveBlockSize = blockSize || Math.max(9, Math.min(41, Math.round(Math.min(width, height) / 20)))
  const half = Math.floor(effectiveBlockSize / 2)

  // 2) Ảnh tích luỹ (integral image) để tính tổng 1 vùng chữ nhật trong O(1).
  const integral = new Float64Array((width + 1) * (height + 1))
  for (let y = 0; y < height; y++) {
    let rowSum = 0
    const rowBase = (y + 1) * (width + 1)
    const prevRowBase = y * (width + 1)
    for (let x = 0; x < width; x++) {
      rowSum += gray[y * width + x]
      integral[rowBase + x + 1] = integral[prevRowBase + x + 1] + rowSum
    }
  }

  const boxMean = (x, y) => {
    const x0 = Math.max(0, x - half)
    const x1 = Math.min(width - 1, x + half)
    const y0 = Math.max(0, y - half)
    const y1 = Math.min(height - 1, y + half)
    const area = (x1 - x0 + 1) * (y1 - y0 + 1)
    const sum =
      integral[(y1 + 1) * (width + 1) + (x1 + 1)] -
      integral[y0 * (width + 1) + (x1 + 1)] -
      integral[(y1 + 1) * (width + 1) + x0] +
      integral[y0 * (width + 1) + x0]
    return sum / area
  }

  // 3) Nhị phân hoá: tối hơn trung bình cục bộ - bias -> đen (0), ngược lại -> trắng (255).
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const p = y * width + x
      const localMean = boxMean(x, y)
      const v = gray[p] < localMean - bias ? 0 : 255
      const idx = p * 4
      data[idx] = v
      data[idx + 1] = v
      data[idx + 2] = v
    }
  }

  return imageData
}

/**
 * "Làm đậm" nét sau khi nhị phân hoá — dilation hình thái học đơn giản:
 * 1 pixel trắng trở thành đen nếu có ít nhất 1 lân cận (4-connected) là
 * đen. Mục đích: nối liền các module/nét bị ĐỨT GÃY do mực phai không
 * đều hoặc nhiễu ảnh (1 module lẽ ra liền khối nhưng bị "lấm chấm" sau
 * khi nhị phân hoá) — giúp bộ giải mã nhận diện được hình khối module rõ
 * ràng thay vì các mảnh rời rạc.
 *
 * Chỉ nên gọi SAU adaptiveBinarize (ảnh đã thuần đen/trắng); gọi trên
 * ảnh grayscale thường sẽ làm ảnh bị "loang mực" quá mức.
 */
export function dilateDark(imageData, iterations = 1) {
  const { width, height, data } = imageData

  for (let iter = 0; iter < iterations; iter++) {
    const src = new Uint8ClampedArray(data)
    const isDark = (x, y) => src[(y * width + x) * 4] < 128

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        if (isDark(x, y)) continue
        const hasDarkNeighbor =
          (x > 0 && isDark(x - 1, y)) ||
          (x < width - 1 && isDark(x + 1, y)) ||
          (y > 0 && isDark(x, y - 1)) ||
          (y < height - 1 && isDark(x, y + 1))
        if (hasDarkNeighbor) {
          const idx = (y * width + x) * 4
          data[idx] = 0
          data[idx + 1] = 0
          data[idx + 2] = 0
        }
      }
    }
  }

  return imageData
}

/**
 * Tạo bản sao ImageData đã qua "nhị phân hoá thích ứng + làm đậm" — tổ
 * hợp mạnh nhất dành riêng cho QR BẠC MÀU (mực phai không đều, chỗ đậm
 * chỗ nhạt) mà contrast stretch/sharpen thông thường không xử lý được vì
 * chúng vẫn dựa trên 1 ngưỡng/kernel áp dụng đều cho toàn ảnh.
 */
export function withAdaptiveEmboldenedCopy(imageData) {
  const clone = new ImageData(
    new Uint8ClampedArray(imageData.data),
    imageData.width,
    imageData.height,
  )
  adaptiveBinarize(clone)
  dilateDark(clone, 1)
  return clone
}

/**
 * Nhị phân hoá bằng ngưỡng Otsu TOÀN CỤC (khác adaptiveBinarize dùng
 * ngưỡng CỤC BỘ theo từng block nhỏ). Otsu chọn 1 ngưỡng chung duy nhất
 * tối ưu tách nền/module dựa trên phân bố histogram sáng-tối của TOÀN
 * ẢNH.
 *
 * Bổ sung cho adaptiveBinarize, không thay thế: với QR CŨ mật độ module
 * DÀY ĐẶC (nhiều module nhỏ xen kẽ đen/trắng liên tục), block cục bộ của
 * adaptiveBinarize (~1/20 cạnh ảnh) đôi khi chứa lẫn nhiều module đối
 * lập nhau trong cùng 1 block nhỏ, khiến "trung bình cục bộ" dùng làm
 * ngưỡng bị nhiễu ngay tại vùng cần tách rõ nhất. Otsu không phụ thuộc
 * block, ổn định hơn hẳn trong trường hợp này MIỄN LÀ ánh sáng khá đều
 * trên toàn vùng QR (thường đúng với ảnh chụp cận cảnh 1 mã QR nhỏ).
 */
export function otsuBinarize(imageData) {
  const { data, width, height } = imageData
  const size = width * height
  const gray = new Uint8ClampedArray(size)
  const histogram = new Uint32Array(256)

  for (let i = 0, p = 0; i < data.length; i += 4, p++) {
    const v = (0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]) | 0
    gray[p] = v
    histogram[v]++
  }

  let sumAll = 0
  for (let i = 0; i < 256; i++) sumAll += i * histogram[i]

  let sumBackground = 0
  let weightBackground = 0
  let maxVariance = -1
  let threshold = 127

  for (let t = 0; t < 256; t++) {
    weightBackground += histogram[t]
    if (weightBackground === 0) continue
    const weightForeground = size - weightBackground
    if (weightForeground === 0) break

    sumBackground += t * histogram[t]
    const meanBackground = sumBackground / weightBackground
    const meanForeground = (sumAll - sumBackground) / weightForeground
    const diff = meanBackground - meanForeground
    const variance = weightBackground * weightForeground * diff * diff

    if (variance > maxVariance) {
      maxVariance = variance
      threshold = t
    }
  }

  for (let p = 0; p < size; p++) {
    const v = gray[p] < threshold ? 0 : 255
    const idx = p * 4
    data[idx] = v
    data[idx + 1] = v
    data[idx + 2] = v
  }

  return imageData
}

/**
 * Tạo bản sao ImageData đã qua "nhị phân hoá Otsu toàn cục + làm đậm".
 */
export function withOtsuEmboldenedCopy(imageData) {
  const clone = new ImageData(
    new Uint8ClampedArray(imageData.data),
    imageData.width,
    imageData.height,
  )
  otsuBinarize(clone)
  dilateDark(clone, 1)
  return clone
}
