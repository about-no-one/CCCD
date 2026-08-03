// Bộ dò "vùng khả nghi chứa QR" trong ảnh — tách riêng bước NHẬN DIỆN VỊ
// TRÍ khỏi bước ĐỌC DỮ LIỆU. Dựa trên đặc điểm hình học duy nhất của mã
// QR: cả 3 hoa văn định vị (finder pattern) ở 3 góc đều có cấu trúc
// vuông lồng nhau (viền đen 1 module - vòng trắng 1 module - lõi đen 3
// module - vòng trắng 1 module - viền đen 1 module), nên khi quét một
// đường thẳng (ngang hoặc dọc) đi qua tâm, tỉ lệ độ rộng các đoạn màu
// luôn xấp xỉ 1:1:3:1:1 — BẤT KỂ kích thước hay góc xoay nhẹ của mã.
//
// Đây chính là kỹ thuật lõi mà ZXing/jsQR dùng để "định vị" QR trước khi
// giải mã — nhưng bước ĐỊNH VỊ này khoan dung hơn nhiều so với bước ĐỌC
// DỮ LIỆU (không cần đủ pixel/module để phân biệt từng module riêng lẻ,
// chỉ cần thấy được hình dạng tổng thể của hoa văn). Nhờ vậy, ta có thể
// "thấy" QR nằm ở đâu trong ảnh ngay cả khi việc đọc trực tiếp trên ảnh
// gốc/đã resize đã thất bại — sau đó chỉ cần CẮT + PHÓNG TO đúng khu vực
// đó từ ảnh GỐC độ phân giải đầy đủ để đọc lại, thay vì phải quét mù
// toàn bộ ảnh theo lưới ô vuông.

// Kích thước làm việc khi dò — không cần độ phân giải gốc (chỉ để ước
// lượng VỊ TRÍ tương đối, không đọc dữ liệu ở bước này).
//
// 900 (giá trị cũ) là đủ cho QR "chiếm diện tích lớn" trong khung hình,
// nhưng với QR CCCD KIỂU CŨ (module nhỏ, mật độ dày) chụp lẫn trong ảnh
// gốc độ phân giải cao (4000px+ như ảnh chụp điện thoại đời mới), khi hạ
// xuống 900px thì vùng chứa QR co lại chỉ còn vài chục pixel -> các module
// dày đặc dồn lại dưới 1px/module, hoa văn định vị (finder pattern) bị
// "nhoè mất" và bước dò hoàn toàn không thấy được vị trí QR, dẫn tới bỏ
// sót dù ảnh gốc thực ra vẫn đủ nét để đọc nếu cắt đúng vùng.
// Nâng lên 1400 để giữ đủ chi tiết hoa văn định vị cho trường hợp này,
// vẫn đủ nhỏ để bước dò (quét tuyến tính O(w*h), không tốn kém) chạy
// nhanh trên toàn ảnh.
export const LOCATOR_WORKING_SIZE = 1400

function checkFinderRatio(counts) {
  const total = counts[0] + counts[1] + counts[2] + counts[3] + counts[4]
  if (total < 7) return false
  const moduleSize = total / 7
  // LƯU Ý: đã thử siết dung sai xuống 0.4×moduleSize để giảm "hoa văn
  // định vị giả" từ hoạ tiết trang trí CCCD (quốc huy, guilloche, bản đồ
  // nền) — nhưng kiểm thử thực tế cho thấy cách này QUÁ MONG MANH: siết
  // dung sai cũng loại bớt các điểm khớp hợp lệ ở CHÍNH hoa văn định vị
  // thật (viền QR khi chụp/nén ảnh hiếm khi có tỉ lệ sắc nét tuyệt đối do
  // anti-alias/JPEG), khiến cụm thật đôi khi tụt điểm xuống DƯỚI một cụm
  // giả khác (từng đúng ở ảnh này lại sai ở ảnh khác) — không có 1 hằng
  // số nào an toàn cho mọi ảnh. Giữ lại dung sai gốc 0.5×moduleSize, và
  // xử lý các vùng giả/xếp hạng sai bằng cách khác AN TOÀN HƠN ở tầng
  // trên (qrDecodeCore.js): lấy nhiều ứng viên hơn (8 thay vì 5) + luôn
  // thử TẤT CẢ ứng viên (không chỉ vài hạng đầu) ở lượt rẻ trước khi mới
  // giới hạn số lượng cho lượt tốn kém hơn.
  const tolerance = moduleSize / 2
  return (
    Math.abs(moduleSize - counts[0]) < tolerance &&
    Math.abs(moduleSize - counts[1]) < tolerance &&
    Math.abs(3 * moduleSize - counts[2]) < tolerance * 3 &&
    Math.abs(moduleSize - counts[3]) < tolerance &&
    Math.abs(moduleSize - counts[4]) < tolerance
  )
}

// Quét 1 đường thẳng (hàng hoặc cột, truyền vào qua getBit(i)) tìm các
// điểm nghi là tâm hoa văn định vị. Trả về {center, moduleSize}[] với
// center là toạ độ dọc theo đường quét đó.
function scanLineForFinderHits(getBit, length) {
  const hits = []
  const counts = [0, 0, 0, 0, 0]
  let runCount = 0
  let color = getBit(0)
  let runLen = 0

  for (let i = 0; i <= length; i++) {
    // Ép kết thúc đoạn cuối cùng khi hết dòng bằng cách "giả lập" đổi màu.
    const bit = i < length ? getBit(i) : color ^ 1
    if (bit === color) {
      runLen++
      continue
    }

    // Đoạn [color, runLen] vừa kết thúc ngay trước vị trí i -> dịch vào
    // cửa sổ trượt 5 đoạn gần nhất.
    counts[0] = counts[1]
    counts[1] = counts[2]
    counts[2] = counts[3]
    counts[3] = counts[4]
    counts[4] = runLen
    runCount++

    // Do các đoạn luôn đổi màu luân phiên, nếu đoạn VỪA ĐÓNG là màu đen
    // (color === 1) thì 5 đoạn trong cửa sổ tự động đúng thứ tự
    // đen-trắng-đen-trắng-đen — đúng cấu trúc cần tìm.
    if (color === 1 && runCount >= 5 && checkFinderRatio(counts)) {
      const moduleSize = (counts[0] + counts[1] + counts[2] + counts[3] + counts[4]) / 7
      const center = i - counts[4] - counts[3] - counts[2] / 2
      hits.push({ center, moduleSize })
    }

    color = bit
    runLen = 1
  }
  return hits
}

// Nhị phân hoá ảnh xám bằng ngưỡng Otsu (tự động chọn ngưỡng tối ưu tách
// nền sáng / hoa văn tối theo phân bố sáng-tối thực tế của ảnh, không
// cần chỉnh tay theo từng ảnh).
function otsuThreshold(histogram, totalPixels) {
  let sumAll = 0
  for (let i = 0; i < 256; i++) sumAll += i * histogram[i]

  let sumBackground = 0
  let weightBackground = 0
  let maxVariance = -1
  let threshold = 127

  for (let t = 0; t < 256; t++) {
    weightBackground += histogram[t]
    if (weightBackground === 0) continue
    const weightForeground = totalPixels - weightBackground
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
  return threshold
}

function toBinary(imageData) {
  const { data, width, height } = imageData
  const totalPixels = width * height
  const gray = new Uint8ClampedArray(totalPixels)
  const histogram = new Uint32Array(256)

  for (let i = 0, p = 0; i < data.length; i += 4, p++) {
    const v = (0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]) | 0
    gray[p] = v
    histogram[v]++
  }

  const threshold = otsuThreshold(histogram, totalPixels)
  const binary = new Uint8Array(totalPixels) // 1 = tối (module đen tiềm năng)
  for (let p = 0; p < totalPixels; p++) {
    binary[p] = gray[p] < threshold ? 1 : 0
  }
  return { binary, width, height }
}

// Gom các điểm nghi vấn gần nhau thành từng cụm (mỗi cụm ứng với 1 hoa
// văn định vị thật, được xác nhận bởi nhiều dòng/cột quét khác nhau).
function clusterPoints(points, distanceThreshold) {
  const clusters = []
  for (const p of points) {
    let target = null
    for (const c of clusters) {
      const cx = c.sumX / c.count
      const cy = c.sumY / c.count
      if (Math.hypot(cx - p.x, cy - p.y) < distanceThreshold) {
        target = c
        break
      }
    }
    if (target) {
      target.sumX += p.x
      target.sumY += p.y
      target.count += 1
      target.moduleSizeSum += p.moduleSize
    } else {
      clusters.push({ sumX: p.x, sumY: p.y, count: 1, moduleSizeSum: p.moduleSize })
    }
  }
  return clusters
}

// Chuyển 1 cụm điểm nghi vấn thành 1 vùng {x,y,w,h,confidence} theo toạ độ
// tỉ lệ (0..1), có đệm thêm quanh tâm cụm để bao trọn QR mật độ cao (xem
// giải thích chi tiết ở lời gọi bên dưới).
function regionFromCluster(c, width, height) {
  const cx = c.sumX / c.count
  const cy = c.sumY / c.count
  const avgModuleSize = c.moduleSizeSum / c.count
  // QR CCCD (đặc biệt bản encode đầy đủ text trước đây) thường dùng
  // VERSION CAO (nhiều module/cạnh hơn hẳn 1 QR "thông thường") để chứa
  // đủ dữ liệu, khiến module co lại rất nhỏ trong ảnh — nếu ước lượng
  // bán kính bao quanh quá sát theo module size (từng thử: 18 module
  // mỗi phía) sẽ CẮT MẤT một phần thân QR (nhất là các module ở xa tâm,
  // thuộc phía không có hoa văn định vị được xác nhận), khiến bước cắt
  // + phóng to ở lớp trên đọc phải QR bị THIẾU, luôn thất bại dù đã định
  // vị đúng khu vực.
  // Qua kiểm thử trên ảnh CCCD thật (QR version cao, mật độ dày), 18
  // module là quá sát (luôn hỏng), còn 36 cho kết quả đọc được ngay lần
  // thử đầu tiên và nhanh — nên tăng hệ số đệm lên 36 để đủ bao trọn QR
  // mật độ cao mà vẫn không quá rộng đến mức loãng vùng cắt (loãng quá
  // cũng làm giảm tỉ lệ pixel/module hữu ích sau khi phóng to).
  const half = avgModuleSize * 36
  const x0 = Math.max(0, cx - half)
  const y0 = Math.max(0, cy - half)
  const x1 = Math.min(width, cx + half)
  const y1 = Math.min(height, cy + half)
  return {
    x: x0 / width,
    y: y0 / height,
    w: (x1 - x0) / width,
    h: (y1 - y0) / height,
    confidence: c.count,
  }
}

/**
 * Dò các vùng khả nghi chứa QR trong 1 ImageData (nên truyền ảnh đã
 * downscale về khoảng LOCATOR_WORKING_SIZE để dò nhanh — bước này chỉ
 * ước lượng VỊ TRÍ tương đối, không đọc dữ liệu).
 *
 * Trả về mảng vùng {x, y, w, h, confidence} theo toạ độ TỈ LỆ (0..1, độc
 * lập độ phân giải) — sắp xếp theo độ tin cậy giảm dần (số lượt quét
 * dòng/cột xác nhận được cùng 1 vị trí). Mảng rỗng nếu không tìm thấy
 * hoa văn định vị nào đủ tin cậy.
 */
export function locateQRRegions(imageData, maxRegions = 3) {
  const { binary, width, height } = toBinary(imageData)
  const bitAt = (x, y) => binary[y * width + x]

  const horizontalHits = []
  for (let y = 0; y < height; y++) {
    const hits = scanLineForFinderHits((x) => bitAt(x, y), width)
    for (const h of hits) horizontalHits.push({ x: h.center, y, moduleSize: h.moduleSize })
  }

  const verticalHits = []
  for (let x = 0; x < width; x++) {
    const hits = scanLineForFinderHits((y) => bitAt(x, y), height)
    for (const h of hits) verticalHits.push({ x, y: h.center, moduleSize: h.moduleSize })
  }

  if (horizontalHits.length === 0 || verticalHits.length === 0) return []

  // Xác nhận chéo: một điểm quét ngang chỉ được coi là ứng viên thật nếu
  // có 1 điểm quét dọc ở gần đó — loại bỏ phần lớn dương tính giả từ
  // chữ/hoa văn nền chỉ tình cờ khớp tỉ lệ theo MỘT chiều.
  const confirmed = []
  for (const h of horizontalHits) {
    let best = null
    let bestDist = Infinity
    for (const v of verticalHits) {
      const threshold = Math.max(h.moduleSize, v.moduleSize) * 2.5
      const d = Math.hypot(h.x - v.x, h.y - v.y)
      if (d < threshold && d < bestDist) {
        best = v
        bestDist = d
      }
    }
    if (best) {
      confirmed.push({
        x: (h.x + best.x) / 2,
        y: (h.y + best.y) / 2,
        moduleSize: (h.moduleSize + best.moduleSize) / 2,
      })
    }
  }

  if (confirmed.length === 0) return []

  const distanceThreshold = Math.min(width, height) * 0.12
  const clusters = clusterPoints(confirmed, distanceThreshold)
  clusters.sort((a, b) => b.count - a.count)

  return clusters.slice(0, maxRegions).map((c) => regionFromCluster(c, width, height))
}

// Quét dọc theo 1 trong 2 đường CHÉO (45°/135°) đi qua (cx,cy) trong bán
// kính ~5×moduleSize, kiểm tra tỉ lệ 1:1:3:1:1 dọc đường chéo đó — MỘT
// TRỤC XÁC NHẬN THỨ 3, độc lập với 2 trục ngang/dọc đã dùng ở
// locateQRRegions(). Dung sai nới hơn (0.6 thay vì 0.5) vì lấy mẫu theo
// đường chéo trên lưới pixel vuông góc vốn nhiễu hơn (mỗi bước chéo di
// chuyển cả x lẫn y cùng lúc, dễ trượt qua ranh giới module hơn quét
// thẳng) — nới dung sai để không loại oan các hoa văn định vị thật.
function verifyDiagonal(binary, width, height, cx, cy, moduleSize) {
  const range = Math.ceil(moduleSize * 5)
  const diagonalTolerance = 0.6
  for (const [dx, dy] of [
    [1, 1],
    [1, -1],
  ]) {
    const bits = []
    for (let t = -range; t <= range; t++) {
      const x = Math.round(cx + t * dx)
      const y = Math.round(cy + t * dy)
      bits.push(x < 0 || x >= width || y < 0 || y >= height ? 0 : binary[y * width + x])
    }
    const counts = [0, 0, 0, 0, 0]
    let runCount = 0
    let color = bits[0]
    let runLen = 0
    for (let i = 0; i <= bits.length; i++) {
      const bit = i < bits.length ? bits[i] : color ^ 1
      if (bit === color) {
        runLen++
        continue
      }
      counts[0] = counts[1]
      counts[1] = counts[2]
      counts[2] = counts[3]
      counts[3] = counts[4]
      counts[4] = runLen
      runCount++
      const total = counts[0] + counts[1] + counts[2] + counts[3] + counts[4]
      if (color === 1 && runCount >= 5 && total >= 7) {
        const ms = total / 7
        const tol = ms * diagonalTolerance
        if (
          Math.abs(ms - counts[0]) < tol &&
          Math.abs(ms - counts[1]) < tol &&
          Math.abs(3 * ms - counts[2]) < tol * 3 &&
          Math.abs(ms - counts[3]) < tol &&
          Math.abs(ms - counts[4]) < tol
        ) {
          return true
        }
      }
      color = bit
      runLen = 1
    }
  }
  return false
}

/**
 * Bộ dò DỰ PHÒNG — chỉ nên gọi khi locateQRRegions() ở trên đã thất bại
 * hoàn toàn (không tìm thấy vùng nào đọc được). Khác biệt so với
 * locateQRRegions():
 *  - Thêm bước xác nhận theo ĐƯỜNG CHÉO (xem verifyDiagonal) — lọc được
 *    thêm nhiều "hoa văn định vị giả" mà bước xác nhận ngang/dọc thông
 *    thường bỏ lọt, đặc biệt hữu ích với ảnh có NỀN HOẠ TIẾT RẤT DÀY (vân
 *    gỗ, vải, hoạ tiết in chìm...) tạo ra hàng trăm điểm khớp giả khiến
 *    QR thật (chỉ vài điểm khớp) bị chìm nghỉm trong bảng xếp hạng của
 *    locateQRRegions().
 *  - KHÔNG dùng để THAY THẾ locateQRRegions(): dung sai đường chéo dù đã
 *    nới lỏng vẫn có thể lọc oan một số hoa văn định vị thật ở ảnh khác
 *    (đã kiểm chứng thực tế — có ảnh đọc được bằng locateQRRegions() lại
 *    đọc hỏng nếu dùng riêng bộ lọc đường chéo này làm nguồn CHÍNH). Vì
 *    vậy đây là lớp BỔ SUNG, cộng thêm vào danh sách ứng viên đã có, chứ
 *    không phải phiên bản "tốt hơn" để thay hẳn.
 */
export function locateQRRegionsVerified(imageData, maxRegions = 12) {
  const { binary, width, height } = toBinary(imageData)
  const bitAt = (x, y) => binary[y * width + x]

  const horizontalHits = []
  for (let y = 0; y < height; y++) {
    const hits = scanLineForFinderHits((x) => bitAt(x, y), width)
    for (const h of hits) horizontalHits.push({ x: h.center, y, moduleSize: h.moduleSize })
  }
  const verticalHits = []
  for (let x = 0; x < width; x++) {
    const hits = scanLineForFinderHits((y) => bitAt(x, y), height)
    for (const h of hits) verticalHits.push({ x, y: h.center, moduleSize: h.moduleSize })
  }
  if (horizontalHits.length === 0 || verticalHits.length === 0) return []

  const confirmed = []
  for (const h of horizontalHits) {
    let best = null
    let bestDist = Infinity
    for (const v of verticalHits) {
      const threshold = Math.max(h.moduleSize, v.moduleSize) * 2.5
      const d = Math.hypot(h.x - v.x, h.y - v.y)
      if (d < threshold && d < bestDist) {
        best = v
        bestDist = d
      }
    }
    if (best) {
      const cx = (h.x + best.x) / 2
      const cy = (h.y + best.y) / 2
      const moduleSize = (h.moduleSize + best.moduleSize) / 2
      if (verifyDiagonal(binary, width, height, cx, cy, moduleSize)) {
        confirmed.push({ x: cx, y: cy, moduleSize })
      }
    }
  }
  if (confirmed.length === 0) return []

  const distanceThreshold = Math.min(width, height) * 0.12
  const clusters = clusterPoints(confirmed, distanceThreshold)
  clusters.sort((a, b) => b.count - a.count)

  return clusters.slice(0, maxRegions).map((c) => regionFromCluster(c, width, height))
}
