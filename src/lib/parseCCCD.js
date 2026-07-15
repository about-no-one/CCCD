// Định dạng QR trên CCCD gắn chip của Việt Nam (từ 2021) là chuỗi
// các trường phân tách bởi dấu "|":
//   0: Số CCCD (12 số)
//   1: Số CMND cũ (9 số, có thể rỗng)
//   2: Họ và tên
//   3: Ngày sinh (ddmmyyyy)
//   4: Giới tính
//   5: Nơi thường trú
//   6: Ngày cấp (ddmmyyyy)
//
// Một số CCCD phát hành sớm có thể thiếu trường ngày cấp; hàm dưới đây
// chấp nhận từ 6 trường trở lên và bỏ trống trường nào không có.

const FIELD_ORDER = [
  'soCCCD',
  'soCMND',
  'hoTen',
  'ngaySinh',
  'gioiTinh',
  'diaChiThuongTru',
  'ngayCap',
]

export const FIELD_LABELS = {
  soCCCD: 'Số CCCD',
  soCMND: 'Số CMND cũ',
  hoTen: 'Họ và tên',
  ngaySinh: 'Ngày sinh',
  gioiTinh: 'Giới tính',
  diaChiThuongTru: 'Nơi thường trú',
  ngayCap: 'Ngày cấp',
}

function formatDdmmyyyy(raw) {
  if (!raw) return ''
  const s = raw.trim()
  if (/^\d{8}$/.test(s)) {
    return `${s.slice(0, 2)}/${s.slice(2, 4)}/${s.slice(4, 8)}`
  }
  return s
}

/**
 * Phân tích nội dung QR thành các trường CCCD.
 * Trả về null nếu chuỗi không khớp định dạng CCCD (ít hơn 6 trường).
 */
export function parseCCCDText(rawText) {
  if (!rawText) return null
  const parts = rawText.split('|')
  if (parts.length < 6) return null

  const result = {}
  FIELD_ORDER.forEach((key, i) => {
    const value = parts[i] ?? ''
    if (key === 'ngaySinh' || key === 'ngayCap') {
      result[key] = formatDdmmyyyy(value)
    } else {
      result[key] = value.trim()
    }
  })
  return result
}
