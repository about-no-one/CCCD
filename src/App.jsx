import { useCallback, useEffect, useRef, useState } from 'react'
import * as XLSX from 'xlsx'
import { decodeQRFromFile, isSupportedImage } from './lib/qrReader'
import { parseCCCDText, FIELD_LABELS } from './lib/parseCCCD'
import CameraScanner from './CameraScanner'

const FIELD_KEYS = Object.keys(FIELD_LABELS)

const STATUS_TEXT = {
  ok: 'Đã trích xuất',
  no_qr: 'Không tìm thấy QR',
  not_cccd: 'QR không đúng định dạng CCCD',
  error: 'Lỗi đọc ảnh',
}

let nextId = 1
const makeId = () => `row-${nextId++}`

function App() {
  const [mode, setMode] = useState('upload') // 'upload' | 'camera'
  const [rows, setRows] = useState([])
  const [processing, setProcessing] = useState(false)
  const [progress, setProgress] = useState({ done: 0, total: 0 })
  const dirInputRef = useRef(null)
  const fileInputRef = useRef(null)
  const rowsRef = useRef(rows)

  useEffect(() => {
    rowsRef.current = rows
  }, [rows])

  // Số file xử lý đồng thời khi quét folder/nhiều file. Khớp với
  // SCANNER_POOL_SIZE trong qrReader.js (số instance ZXing sẵn sàng song
  // song) — để tránh các lượt quét phải xếp hàng chờ instance rảnh mà
  // không tận dụng được lợi ích chạy song song.
  const UPLOAD_CONCURRENCY = 3

  const processFiles = useCallback(async (fileList) => {
    const images = Array.from(fileList).filter(isSupportedImage)
    if (images.length === 0) return

    setProcessing(true)
    setProgress({ done: 0, total: images.length })

    const results = new Array(images.length)
    let doneCount = 0

    const processOne = async (file) => {
      try {
        const text = await decodeQRFromFile(file)
        if (!text) {
          return { id: makeId(), fileName: file.name, status: 'no_qr' }
        }
        const parsed = parseCCCDText(text)
        return parsed
          ? { id: makeId(), fileName: file.name, status: 'ok', ...parsed }
          : { id: makeId(), fileName: file.name, status: 'not_cccd', raw: text }
      } catch (err) {
        return { id: makeId(), fileName: file.name, status: 'error' }
      }
    }

    // Chạy song song với số luồng giới hạn (worker-pool đơn giản): mỗi
    // "worker" nhận lần lượt các ảnh cách nhau UPLOAD_CONCURRENCY vị trí,
    // ghi kết quả đúng vị trí gốc trong mảng results để giữ nguyên thứ tự
    // hiển thị dù ảnh nào xử lý xong trước.
    const runWorker = async (startIndex) => {
      for (let i = startIndex; i < images.length; i += UPLOAD_CONCURRENCY) {
        results[i] = await processOne(images[i])
        doneCount += 1
        setProgress((p) => ({ ...p, done: doneCount }))
      }
    }

    const workerCount = Math.min(UPLOAD_CONCURRENCY, images.length)
    await Promise.all(Array.from({ length: workerCount }, (_, w) => runWorker(w)))

    // Gộp thêm vào danh sách hiện có thay vì ghi đè, để có thể quét nhiều đợt.
    setRows((prev) => [...prev, ...results])
    setProcessing(false)
  }, [])

  const handleDrop = useCallback(
    (e) => {
      e.preventDefault()
      if (processing) return
      if (e.dataTransfer.files?.length) {
        processFiles(e.dataTransfer.files)
      }
    },
    [processing, processFiles],
  )

  // Được CameraScanner gọi mỗi khi quét được một QR CCCD hợp lệ.
  // Trả về { added: boolean } để CameraScanner biết nên phát tín hiệu nào.
  const handleCameraDetect = useCallback((parsed) => {
    const duplicate =
      parsed.soCCCD &&
      rowsRef.current.some((r) => r.status === 'ok' && r.soCCCD === parsed.soCCCD)
    if (duplicate) return { added: false }

    const count = rowsRef.current.filter((r) => r.status === 'ok' && r.fromCamera).length
    const newRow = {
      id: makeId(),
      fileName: `Quét trực tiếp #${count + 1}`,
      status: 'ok',
      fromCamera: true,
      ...parsed,
    }
    setRows((prev) => [...prev, newRow])
    return { added: true }
  }, [])

  const removeRow = (id) => {
    setRows((prev) => prev.filter((r) => r.id !== id))
  }

  const okRows = rows.filter((r) => r.status === 'ok')
  const problemRows = rows.filter((r) => r.status !== 'ok')

  const exportExcel = () => {
    const header = ['Tên file / nguồn', ...FIELD_KEYS.map((k) => FIELD_LABELS[k])]
    const dataRows = okRows.map((r) => [r.fileName, ...FIELD_KEYS.map((k) => r[k] ?? '')])
    const sheet = XLSX.utils.aoa_to_sheet([header, ...dataRows])
    const addressCol = FIELD_KEYS.indexOf('diaChiThuongTru') + 1
    sheet['!cols'] = header.map((_, i) => ({ wch: i === 0 ? 22 : i === addressCol ? 40 : 18 }))
    const workbook = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(workbook, sheet, 'CCCD')
    const stamp = new Date().toISOString().slice(0, 10)
    XLSX.writeFile(workbook, `du-lieu-cccd-${stamp}.xlsx`)
  }

  const finishCameraSession = () => {
    exportExcel()
    setMode('upload')
  }

  const reset = () => {
    setRows([])
    setProgress({ done: 0, total: 0 })
    if (dirInputRef.current) dirInputRef.current.value = ''
    if (fileInputRef.current) fileInputRef.current.value = ''
  }

  const hasResults = rows.length > 0

  return (
    <div className="page">
      <header className="header">
        <div className="eyebrow">Đọc QR · Xuất Excel</div>
        <h1>Trích xuất dữ liệu CCCD từ mã QR</h1>
        <p className="subtitle">
          Tải ảnh từ thư mục, hoặc quét trực tiếp bằng camera điện thoại/máy tính — ứng
          dụng gộp toàn bộ kết quả thành một file Excel. Mọi xử lý diễn ra ngay trên
          trình duyệt của bạn, không có ảnh hay dữ liệu nào được gửi lên máy chủ.
        </p>
      </header>

      <div className="mode-tabs">
        <button
          type="button"
          className={mode === 'upload' ? 'active' : ''}
          onClick={() => setMode('upload')}
        >
          Tải ảnh từ thư mục
        </button>
        <button
          type="button"
          className={mode === 'camera' ? 'active' : ''}
          onClick={() => setMode('camera')}
        >
          Quét trực tiếp bằng camera
        </button>
      </div>

      {mode === 'upload' && (
        <section
          className={`dropzone ${processing ? 'is-processing' : ''}`}
          onDragOver={(e) => e.preventDefault()}
          onDrop={handleDrop}
        >
          <div className="scan-card" aria-hidden="true">
            <svg viewBox="0 0 220 140" className="card-svg">
              <rect x="4" y="4" width="212" height="132" rx="12" className="card-outline" />
              <rect x="20" y="20" width="46" height="46" rx="4" className="card-qr" />
              <rect x="76" y="26" width="70" height="8" rx="4" className="card-line" />
              <rect x="76" y="42" width="90" height="8" rx="4" className="card-line" />
              <rect x="76" y="58" width="56" height="8" rx="4" className="card-line" />
              <rect x="20" y="88" width="176" height="8" rx="4" className="card-line" />
              <rect x="20" y="104" width="130" height="8" rx="4" className="card-line" />
              {processing && <rect x="0" y="0" width="220" height="10" className="scan-line" />}
            </svg>
          </div>

          <div className="dropzone-copy">
            <p className="dropzone-title">
              {processing
                ? `Đang quét ảnh… ${progress.done}/${progress.total}`
                : 'Kéo thả ảnh vào đây, hoặc chọn từ máy'}
            </p>
            <p className="dropzone-hint">
              Định dạng hỗ trợ: JPG, PNG, WEBP, BMP, GIF. Ảnh HEIC từ iPhone cần chuyển
              sang JPG trước.
            </p>

            <div className="dropzone-actions">
              <button
                type="button"
                className="btn btn-primary"
                disabled={processing}
                onClick={() => dirInputRef.current?.click()}
              >
                Chọn thư mục
              </button>
              <button
                type="button"
                className="btn btn-ghost"
                disabled={processing}
                onClick={() => fileInputRef.current?.click()}
              >
                Chọn nhiều ảnh
              </button>
              {hasResults && !processing && (
                <button type="button" className="btn btn-ghost" onClick={reset}>
                  Xoá tất cả, làm lại
                </button>
              )}
            </div>

            {/* input ẩn dùng cho hai nút chọn ảnh phía trên */}
            <input
              ref={dirInputRef}
              type="file"
              webkitdirectory=""
              directory=""
              multiple
              hidden
              onChange={(e) => processFiles(e.target.files)}
            />
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept="image/*"
              hidden
              onChange={(e) => processFiles(e.target.files)}
            />
          </div>

          {processing && (
            <div className="progress-track">
              <div
                className="progress-fill"
                style={{ width: `${(progress.done / Math.max(progress.total, 1)) * 100}%` }}
              />
            </div>
          )}
        </section>
      )}

      {mode === 'camera' && (
        <section className="camera-section">
          <CameraScanner active={mode === 'camera'} onDetect={handleCameraDetect} />
          <div className="camera-footer">
            <p className="queue-count">
              Đã quét: <strong>{okRows.length}</strong> người
            </p>
            <div className="camera-footer-actions">
              {hasResults && (
                <button type="button" className="btn btn-ghost" onClick={reset}>
                  Xoá tất cả
                </button>
              )}
              <button
                type="button"
                className="btn btn-primary"
                disabled={okRows.length === 0}
                onClick={finishCameraSession}
              >
                Hoàn tất, xuất Excel ({okRows.length})
              </button>
            </div>
          </div>
        </section>
      )}

      {hasResults && (
        <section className="results">
          <div className="results-head">
            <div>
              <h2>Kết quả</h2>
              <p className="results-summary">
                <span className="tag tag-ok">{okRows.length} đã trích xuất</span>
                {problemRows.length > 0 && (
                  <span className="tag tag-warn">{problemRows.length} chưa nhận dạng</span>
                )}
              </p>
            </div>
            {mode === 'upload' && (
              <button
                type="button"
                className="btn btn-primary"
                disabled={okRows.length === 0}
                onClick={exportExcel}
              >
                Xuất file Excel ({okRows.length})
              </button>
            )}
          </div>

          {okRows.length > 0 && (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Tên file / nguồn</th>
                    {FIELD_KEYS.map((k) => (
                      <th key={k}>{FIELD_LABELS[k]}</th>
                    ))}
                    <th aria-label="Xoá" />
                  </tr>
                </thead>
                <tbody>
                  {okRows.map((r) => (
                    <tr key={r.id}>
                      <td className="mono">{r.fileName}</td>
                      {FIELD_KEYS.map((k) => (
                        <td key={k} className={k === 'soCCCD' || k === 'soCMND' ? 'mono' : ''}>
                          {r[k]}
                        </td>
                      ))}
                      <td>
                        <button
                          type="button"
                          className="row-remove"
                          title="Xoá dòng này"
                          onClick={() => removeRow(r.id)}
                        >
                          ✕
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {problemRows.length > 0 && (
            <div className="problem-list">
              <h3>Chưa nhận dạng được</h3>
              <ul>
                {problemRows.map((r) => (
                  <li key={r.id}>
                    <span className="mono">{r.fileName}</span>
                    <span className="status-pill">{STATUS_TEXT[r.status]}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>
      )}

      <footer className="app-footer">
        Cần hỗ trợ? Liên hệ:{' '}
        <a href="mailto:mrchaunh@gmail.com">mrchaunh@gmail.com</a>
      </footer>
    </div>
  )
}

export default App
