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

// Một số trình quét (đặc biệt là thư viện giải mã thuần JS như jsQR) trả về
// nội dung "byte mode" của QR bằng cách đọc từng byte thành 1 ký tự
// (tương đương Latin-1/ISO-8859-1), trong khi dữ liệu gốc trên CCCD lại là
// UTF-8 có dấu tiếng Việt. Kết quả là họ tên/địa chỉ bị hiện sai kiểu
// "Nguyá»…n VÄƒn A". Hàm dưới đây phát hiện và sửa lại trường hợp này bằng
// cách coi từng ký tự là 1 byte gốc rồi giải mã lại đúng chuẩn UTF-8.
function fixMojibake(str) {
  if (!str) return str
  const looksLikeRawBytes = [...str].every((ch) => ch.codePointAt(0) <= 0xff)
  if (!looksLikeRawBytes) return str
  try {
    const bytes = Uint8Array.from([...str].map((ch) => ch.codePointAt(0)))
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return str
  }
}

/**
 * Phân tích nội dung QR thành các trường CCCD.
 * Trả về null nếu chuỗi không khớp định dạng CCCD (ít hơn 5 trường).
 * Chấp nhận 5 hoặc 6 trường (thiếu ngày cấp) ngoài đủ 7 trường chuẩn, vì
 * một số thẻ/máy quét cũ trả về thiếu trường cuối.
 */
export function parseCCCDText(rawText) {
  if (!rawText) return null
  const cleaned = rawText.replace(/[\r\n\0]/g, '').trim()
  const parts = cleaned.split('|')
  if (parts.length < 5) return null

  const result = {}
  FIELD_ORDER.forEach((key, i) => {
    const value = fixMojibake((parts[i] ?? '').trim())
    if (key === 'ngaySinh' || key === 'ngayCap') {
      result[key] = formatDdmmyyyy(value)
    } else {
      result[key] = value
    }
  })
  return result
}
