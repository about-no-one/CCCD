import { useCallback, useEffect, useRef, useState } from 'react'
import { Html5Qrcode, Html5QrcodeSupportedFormats } from 'html5-qrcode'
import { parseCCCDText } from './lib/parseCCCD'
import { playBeep } from './lib/beep'

const DUPLICATE_COOLDOWN_MS = 2500
const MAX_DEBUG_LOG = 4

// Giảm FPS xuống 10. Với JS-based scanner (iOS), FPS cao hơn 10 
// sẽ làm treo main-thread và chặn camera auto-focus.
const SCAN_FPS = 10 

function CameraScanner({ active, onDetect }) {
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
  const [zoom, setZoom] = useState(null)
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
      } catch {}
      try {
        instance.clear()
      } catch {}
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

    if (!document.getElementById(containerIdRef.current)) {
      setStatus('error')
      setErrorMsg('Không tìm thấy vùng hiển thị camera.')
      return
    }

    const html5Qr = new Html5Qrcode(containerIdRef.current, {
      verbose: false,
      useBarCodeDetectorIfSupported: true,
      formatsToSupport: [Html5QrcodeSupportedFormats.QR_CODE],
    })
    html5QrRef.current = html5Qr

    try {
      await html5Qr.start(
        { facingMode: { ideal: facingMode } },
        {
          fps: SCAN_FPS,
          // TỐI ƯU 1: Bắt buộc phải có qrbox trên mobile để giảm tải CPU.
          // Setup qrbox linh hoạt chiếm 70-80% màn hình, vẫn đủ to để người dùng dễ đưa mã vào
          // nhưng loại bỏ phần lớn diện tích không cần thiết phải quét bằng JS.
          qrbox: (viewfinderWidth, viewfinderHeight) => {
            const minEdge = Math.min(viewfinderWidth, viewfinderHeight);
            const boxSize = Math.floor(minEdge * 0.8);
            return { width: boxSize, height: boxSize };
          },
          // TỐI ƯU 2: Hạ độ phân giải lý tưởng và ưu tiên tỷ lệ khung hình chuẩn
          // 720p là ĐỦ sắc nét để quét QR. 1080p trên mobile web thường làm camera focus cực chậm.
          videoConstraints: {
            facingMode: { ideal: facingMode },
            width: { ideal: 1280 },
            height: { ideal: 720 },
            // Cố gắng yêu cầu auto-focus từ OS
            advanced: [{ focusMode: "continuous" }] 
          },
        },
        (decodedText) => handleRawText(decodedText),
        () => {} // Bỏ qua lỗi khung hình
      )

      if (startTokenRef.current !== myToken) {
        try { await html5Qr.stop() } catch {}
        return
      }

      setStatus('running')
      readCapabilities(html5Qr)

    } catch (err) {
      if (startTokenRef.current !== myToken) return
      setStatus('error')
      setErrorMsg('Không mở được camera. Vui lòng cấp quyền hoặc thử tải lại trang.')
    }
  }, [facingMode, handleRawText, readCapabilities])

  useEffect(() => {
    if (active) start()
    else stop()
    return () => stop()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, facingMode])

  const switchCamera = () => setFacingMode((m) => (m === 'environment' ? 'user' : 'environment'))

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
    } catch {}
  }

  return (
    <div className="camera-panel">
      {/* Giao diện giữ nguyên như cũ của bạn */}
      <div className={`viewfinder ${facingMode === 'user' ? 'is-mirrored' : ''}`}>
        <div id={containerIdRef.current} className="viewfinder-video-host" />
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
        <button type="button" className="btn btn-ghost" onClick={switchCamera}>Đổi camera</button>
        {torchSupported && (
          <button type="button" className="btn btn-ghost" onClick={toggleTorch}>
            {torchOn ? 'Tắt đèn flash' : 'Bật đèn flash'}
          </button>
        )}
      </div>

      {zoom && (
        <div className="zoom-control">
          <span className="zoom-label">Zoom</span>
          <input type="range" min={zoom.min} max={zoom.max} step={zoom.step} value={zoom.value} onChange={handleZoomChange} />
          <span className="zoom-value">{zoom.value.toFixed(1)}x</span>
        </div>
      )}

      <p className="camera-hint">
        Đưa mã QR CCCD vào trong vùng sáng trên màn hình. Hãy giữ camera đứng yên 1-2 giây để máy ảnh tự lấy nét (auto-focus).
      </p>

      {/* Debug panel giữ nguyên */}
    </div>
  )
}

export default CameraScanner
