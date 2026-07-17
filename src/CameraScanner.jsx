import { useCallback, useEffect, useRef, useState } from 'react'
import { Html5Qrcode, Html5QrcodeSupportedFormats } from 'html5-qrcode'
import { parseCCCDText } from './lib/parseCCCD'
import { playBeep } from './lib/beep'

const DUPLICATE_COOLDOWN_MS = 2500
const MAX_DEBUG_LOG = 4

// Tốc độ quét (khung hình xử lý mỗi giây). html5-qrcode mặc định chỉ 2fps
// nếu không set — quá chậm để cảm giác "siêu nhạy". 12fps đủ mượt mà vẫn
// nhẹ CPU trên điện thoại tầm trung.
const SCAN_FPS = 12

function CameraScanner({ active, onDetect }) {
  // Id DOM ổn định cho container mà html5-qrcode sẽ tự chèn thẻ <video>
  // vào bên trong. Tạo một lần duy nhất cho vòng đời component.
  const containerIdRef = useRef(null)
  if (!containerIdRef.current) {
    containerIdRef.current = `cccd-camera-${Math.random().toString(36).slice(2)}`
  }

  const html5QrRef = useRef(null)
  const lastCodeRef = useRef({ text: '', time: 0 })
  const toastTimerRef = useRef(null)
  const startTokenRef = useRef(0)

  const [status, setStatus] = useState('idle')
  const [errorMsg, setErrorMsg] = useState('')
  const [facingMode, setFacingMode] = useState('environment')
  const [toast, setToast] = useState(null)
  const [torchOn, setTorchOn] = useState(false)
  const [torchSupported, setTorchSupported] = useState(false)
  const [zoom, setZoom] = useState(null) // { min, max, step, value } | null
  const [debugLog, setDebugLog] = useState([])
  const [showDebug, setShowDebug] = useState(false)

  const showToast = useCallback((message, tone = 'ok') => {
    setToast({ message, tone })
    clearTimeout(toastTimerRef.current)
    toastTimerRef.current = setTimeout(() => setToast(null), 1600)
  }, [])

  const handleRawText = useCallback(
    (rawText) => {
      const now = Date.now()
      if (rawText === lastCodeRef.current.text && now - lastCodeRef.current.time < DUPLICATE_COOLDOWN_MS) {
        return
      }
      lastCodeRef.current = { text: rawText, time: now }

      const parsed = parseCCCDText(rawText)
      if (!parsed) {
        showToast('Mã QR không đúng định dạng CCCD', 'warn')
        setDebugLog((prev) => [{ time: new Date(), text: rawText }, ...prev].slice(0, MAX_DEBUG_LOG))
        return
      }

      const result = onDetect(parsed)
      if (result?.added) {
        playBeep()
        if (navigator.vibrate) navigator.vibrate(80)
        showToast(`Đã thêm: ${parsed.hoTen || 'không rõ tên'}`, 'ok')
      } else {
        showToast(`${parsed.hoTen || 'Người này'} đã có trong danh sách`, 'warn')
      }
    },
    [onDetect, showToast],
  )

  const readCapabilities = useCallback((html5Qr) => {
    try {
      const caps = html5Qr.getRunningTrackCameraCapabilities()

      const torch = caps.torchFeature()
      setTorchSupported(Boolean(torch?.isSupported?.()))

      const zoomFeature = caps.zoomFeature()
      if (zoomFeature?.isSupported?.()) {
        const min = zoomFeature.min()
        const max = zoomFeature.max()
        const step = zoomFeature.step() || (max - min) / 20 || 0.1
        const current = zoomFeature.value() ?? min
        setZoom({ min, max, step, value: current })
      } else {
        setZoom(null)
      }
    } catch {
      setTorchSupported(false)
      setZoom(null)
    }
  }, [])

  const stop = useCallback(async () => {
    const instance = html5QrRef.current
    html5QrRef.current = null
    if (instance) {
      try {
        if (instance.isScanning) await instance.stop()
      } catch {
        // Camera có thể đã bị tắt trước đó (VD: người dùng rời tab) — bỏ qua.
      }
      try {
        instance.clear()
      } catch {
        // no-op
      }
    }
    setTorchOn(false)
    setTorchSupported(false)
    setZoom(null)
    setStatus('idle')
  }, [])

  const start = useCallback(async () => {
    const myToken = ++startTokenRef.current
    setErrorMsg('')
    setStatus('starting')

    // Đợi container đã render trong DOM (Html5Qrcode yêu cầu element tồn
    // tại sẵn tại thời điểm khởi tạo).
    if (!document.getElementById(containerIdRef.current)) {
      setStatus('error')
      setErrorMsg('Không tìm thấy vùng hiển thị camera.')
      return
    }

    const html5Qr = new Html5Qrcode(containerIdRef.current, {
      verbose: false,
      // Ưu tiên BarcodeDetector gốc của trình duyệt khi có (nhạy nhất,
      // dùng bộ giải mã hệ điều hành), tự động rơi về ZXing nếu không hỗ
      // trợ (Firefox, nhiều bản Safari...).
      useBarCodeDetectorIfSupported: true,
      formatsToSupport: [Html5QrcodeSupportedFormats.QR_CODE],
    })
    html5QrRef.current = html5Qr

    try {
      await html5Qr.start(
        { facingMode: { ideal: facingMode } },
        {
          fps: SCAN_FPS,
          // Không set 'qrbox' -> quét TOÀN BỘ khung hình thay vì chỉ một
          // vùng vuông nhỏ cố định ở giữa. Đây là thay đổi quan trọng
          // nhất để không còn bắt người dùng phải đưa mã QR chiếm phần
          // lớn khung hình mới quét được.
          videoConstraints: {
            facingMode: { ideal: facingMode },
            width: { ideal: 1920 },
            height: { ideal: 1080 },
          },
        },
        (decodedText) => handleRawText(decodedText),
        () => {
          // Callback này được gọi liên tục mỗi khi 1 khung hình không đọc
          // được QR — đây là chuyện bình thường (đa số khung hình), nên
          // không log/hiển thị gì để tránh spam.
        },
      )

      if (startTokenRef.current !== myToken) {
        // Đã có 1 lượt start() mới hơn xảy ra (VD người dùng đổi camera
        // dồn dập) — dọn dẹp phiên cũ này, không cập nhật state nữa.
        try {
          await html5Qr.stop()
        } catch {
          /* no-op */
        }
        return
      }

      setStatus('running')
      readCapabilities(html5Qr)

      // Bật lấy nét liên tục nếu thiết bị hỗ trợ (không bắt buộc, best-effort).
      try {
        await html5Qr.applyVideoConstraints({ advanced: [{ focusMode: 'continuous' }] })
      } catch {
        /* thiết bị không hỗ trợ điều khiển focus qua JS — bỏ qua */
      }
    } catch (err) {
      if (startTokenRef.current !== myToken) return
      setStatus('error')
      setErrorMsg('Không mở được camera. Vui lòng cấp quyền truy cập.')
    }
  }, [facingMode, handleRawText, readCapabilities])

  useEffect(() => {
    if (active) {
      start()
    } else {
      stop()
    }
    return () => {
      stop()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, facingMode])

  const switchCamera = () => {
    setFacingMode((m) => (m === 'environment' ? 'user' : 'environment'))
  }

  const toggleTorch = async () => {
    const instance = html5QrRef.current
    if (!instance) return
    const next = !torchOn
    try {
      const caps = instance.getRunningTrackCameraCapabilities()
      await caps.torchFeature().apply(next)
      setTorchOn(next)
    } catch {
      showToast('Thiết bị này không hỗ trợ đèn flash', 'warn')
    }
  }

  const handleZoomChange = async (e) => {
    const value = Number(e.target.value)
    setZoom((z) => (z ? { ...z, value } : z))
    const instance = html5QrRef.current
    if (!instance) return
    try {
      const caps = instance.getRunningTrackCameraCapabilities()
      await caps.zoomFeature().apply(value)
    } catch {
      // Một số thiết bị báo hỗ trợ zoom nhưng apply() thất bại — bỏ qua êm.
    }
  }

  return (
    <div className="camera-panel">
      <div className={`viewfinder ${facingMode === 'user' ? 'is-mirrored' : ''}`}>
        <div id={containerIdRef.current} className="viewfinder-video-host" />
        {/* Khung hướng dẫn - chỉ mang tính trực quan, vùng quét thực tế là
            TOÀN BỘ khung hình camera, không giới hạn trong khung này. */}
        <div className="viewfinder-frame">
          <span className="corner tl" />
          <span className="corner tr" />
          <span className="corner bl" />
          <span className="corner br" />
          {status === 'running' && <span className="viewfinder-scanline" />}
        </div>
        {status === 'starting' && <div className="viewfinder-overlay">Đang mở camera…</div>}
        {status === 'error' && (
          <div className="viewfinder-overlay viewfinder-error">
            {errorMsg}
            <button type="button" className="btn btn-primary btn-small" onClick={start}>
              Thử lại
            </button>
          </div>
        )}
        {toast && <div className={`toast toast-${toast.tone}`}>{toast.message}</div>}
      </div>

      <div className="camera-actions">
        <button type="button" className="btn btn-ghost" onClick={switchCamera}>
          Đổi camera
        </button>
        {torchSupported && (
          <button type="button" className="btn btn-ghost" onClick={toggleTorch}>
            {torchOn ? 'Tắt đèn flash' : 'Bật đèn flash'}
          </button>
        )}
      </div>

      {zoom && (
        <div className="zoom-control">
          <span className="zoom-label">Zoom</span>
          <input
            type="range"
            min={zoom.min}
            max={zoom.max}
            step={zoom.step}
            value={zoom.value}
            onChange={handleZoomChange}
          />
          <span className="zoom-value">{zoom.value.toFixed(1)}x</span>
        </div>
      )}

      <p className="camera-hint">
        Đưa toàn bộ mã QR mặt sau CCCD vào khung hình — hệ thống quét trên
        toàn bộ khung hình, không cần căn giữa chính xác. Nếu ảnh mờ, hãy
        giữ camera đứng yên 1-2 giây hoặc dùng thanh zoom để phóng to mã.
        {status === 'running' && (
          <span className="engine-badge">
            <br />
            Bộ giải mã: ZXing / BarcodeDetector · Quét toàn khung hình
          </span>
        )}
      </p>

      {debugLog.length > 0 && (
        <div className="debug-panel">
          <button type="button" className="debug-toggle" onClick={() => setShowDebug((v) => !v)}>
            {showDebug ? '▾' : '▸'} Lịch sử mã lỗi — {debugLog.length}
          </button>
          {showDebug && (
            <ul className="debug-list">
              {debugLog.map((entry, i) => (
                <li key={i}>
                  <span className="debug-time">{entry.time.toLocaleTimeString('vi-VN')}</span>
                  <code className="debug-text">{entry.text || '(rỗng)'}</code>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  )
}

export default CameraScanner
