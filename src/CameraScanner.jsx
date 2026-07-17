import { useCallback, useEffect, useRef, useState } from 'react'
import jsQR from 'jsqr'
import { parseCCCDText } from './lib/parseCCCD'
import { playBeep } from './lib/beep'
import { getQRBarcodeDetector } from './lib/barcodeDetector'

const SCAN_INTERVAL_MS = 120                // Tần suất quét (ms)
const DUPLICATE_COOLDOWN_MS = 2500          // Chống trùng mã
const MAX_DEBUG_LOG = 4                     // Số log lỗi tối đa
const CROP_SIZE = 600                       // Kích thước vùng crop trung tâm (px)

function CameraScanner({ active, onDetect }) {
  // ========== REFS ==========
  const videoRef = useRef(null)
  const canvasRef = useRef(null)
  const streamRef = useRef(null)
  const trackRef = useRef(null)
  const rafRef = useRef(null)
  const lastTickTimeRef = useRef(0)
  const runningRef = useRef(false)
  const busyRef = useRef(false)
  const lastCodeRef = useRef({ text: '', time: 0 })
  const toastTimerRef = useRef(null)
  const detectorRef = useRef(null)

  // ========== STATE ==========
  const [status, setStatus] = useState('idle')
  const [errorMsg, setErrorMsg] = useState('')
  const [facingMode, setFacingMode] = useState('environment')
  const [toast, setToast] = useState(null)
  const [torchOn, setTorchOn] = useState(false)
  const [torchSupported, setTorchSupported] = useState(false)
  const [zoomSupported, setZoomSupported] = useState(false)
  const [engine, setEngine] = useState('jsqr')
  const [debugLog, setDebugLog] = useState([])
  const [showDebug, setShowDebug] = useState(false)

  // ========== TOAST ==========
  const showToast = useCallback((message, tone = 'ok') => {
    setToast({ message, tone })
    clearTimeout(toastTimerRef.current)
    toastTimerRef.current = setTimeout(() => setToast(null), 1600)
  }, [])

  // ========== XỬ LÝ MÃ QR ==========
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
    [onDetect, showToast]
  )

  // ========== ENGINE JSQR (CẢI TIẾN) ==========
  const decodeWithJsQR = useCallback(() => {
    const video = videoRef.current
    const canvas = canvasRef.current
    if (!video || !canvas || video.readyState < 2 || !video.videoWidth) return

    // Crop vùng trung tâm với kích thước cố định (600x600)
    const cropSize = Math.min(CROP_SIZE, video.videoWidth, video.videoHeight)
    const sx = (video.videoWidth - cropSize) / 2
    const sy = (video.videoHeight - cropSize) / 2

    canvas.width = cropSize
    canvas.height = cropSize

    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    ctx.drawImage(video, sx, sy, cropSize, cropSize, 0, 0, cropSize, cropSize)

    const imageData = ctx.getImageData(0, 0, cropSize, cropSize)
    const data = imageData.data

    // ----- LƯỢT QUÉT 1: Ảnh gốc (không xử lý) -----
    let code = jsQR(data, cropSize, cropSize, { inversionAttempts: 'dontInvert' })
    if (code) {
      handleRawText(code.data)
      return
    }

    // ----- LƯỢT QUÉT 2: Tăng cường tương phản với ngưỡng động -----
    // Tính ngưỡng trung bình từ mẫu (bước 8 pixel để tiết kiệm CPU)
    let totalGray = 0
    const step = 8
    let count = 0
    for (let i = 0; i < data.length; i += step * 4) {
      const r = data[i]
      const g = data[i + 1]
      const b = data[i + 2]
      totalGray += 0.2126 * r + 0.7152 * g + 0.0722 * b
      count++
    }
    const dynamicThreshold = totalGray / count

    // Nhị phân hóa toàn bộ vùng crop
    for (let i = 0; i < data.length; i += 4) {
      const gray = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]
      const binary = gray > dynamicThreshold ? 255 : 0
      data[i] = binary
      data[i + 1] = binary
      data[i + 2] = binary
    }

    code = jsQR(data, cropSize, cropSize, { inversionAttempts: 'dontInvert' })
    if (code) {
      handleRawText(code.data)
    }
    // Nếu vẫn không tìm thấy, bỏ qua
  }, [handleRawText])

  // ========== QUÉT MỘT LẦN ==========
  const decodeOnce = useCallback(async () => {
    if (busyRef.current) return
    busyRef.current = true

    try {
      const video = videoRef.current
      if (!video || video.readyState < 2) return

      // Ưu tiên Native Barcode Detector
      if (detectorRef.current) {
        try {
          const barcodes = await detectorRef.current.detect(video)
          if (barcodes.length > 0) {
            handleRawText(barcodes[0].rawValue)
            return
          }
        } catch (_) {
          // Fallback sang jsQR
        }
      }

      // Fallback jsQR
      decodeWithJsQR()
    } finally {
      busyRef.current = false
    }
  }, [decodeWithJsQR, handleRawText])

  // ========== VÒNG LẶP QUÉT ==========
  const loop = useCallback(
    (timestamp) => {
      if (!runningRef.current) return

      if (timestamp - lastTickTimeRef.current >= SCAN_INTERVAL_MS && !busyRef.current) {
        lastTickTimeRef.current = timestamp
        decodeOnce()
      }

      rafRef.current = requestAnimationFrame(loop)
    },
    [decodeOnce]
  )

  // ========== DỪNG CAMERA ==========
  const stop = useCallback(() => {
    runningRef.current = false
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current)
      rafRef.current = null
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop())
      streamRef.current = null
    }
    trackRef.current = null
    if (videoRef.current) {
      videoRef.current.onloadedmetadata = null
      videoRef.current.srcObject = null
    }
    setTorchOn(false)
    setTorchSupported(false)
    setZoomSupported(false)
    setStatus('idle')
  }, [])

  // ========== KHỞI ĐỘNG CAMERA ==========
  const start = useCallback(async () => {
    setErrorMsg('')
    setStatus('starting')

    try {
      // 1. Chuẩn bị native detector
      detectorRef.current = await getQRBarcodeDetector()
      setEngine(detectorRef.current ? 'Native (Quét toàn màn hình)' : 'jsQR + Tăng cường tương phản')

      // 2. Mở luồng camera
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: facingMode },
          width: { ideal: 1920 },
          height: { ideal: 1080 },
          frameRate: { ideal: 30 },
        },
        audio: false,
      })
      streamRef.current = stream

      const video = videoRef.current
      if (!video) throw new Error('Video element not found')

      // 3. Gán sự kiện onloadedmetadata TRƯỚC khi gán srcObject (quan trọng!)
      const handleLoadedMetadata = async () => {
        try {
          await video.play()
          setStatus('running')
          runningRef.current = true
          lastTickTimeRef.current = performance.now()
          if (rafRef.current) cancelAnimationFrame(rafRef.current)
          rafRef.current = requestAnimationFrame(loop)
        } catch (playErr) {
          console.warn('Video play error:', playErr)
          setStatus('error')
          setErrorMsg('Không thể phát video. Vui lòng thử lại.')
        }
      }

      video.onloadedmetadata = handleLoadedMetadata
      video.srcObject = stream

      // Nếu metadata đã tải (trường hợp chuyển camera nhanh)
      if (video.readyState >= 2) {
        handleLoadedMetadata()
      }

      // 4. Xử lý các constraint của track
      const track = stream.getVideoTracks()[0]
      trackRef.current = track
      const capabilities = track.getCapabilities?.() || {}

      // 4a. Bật autofocus liên tục
      if (capabilities.focusMode && capabilities.focusMode.includes('continuous')) {
        try {
          await track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] })
        } catch (_) { /* bỏ qua */ }
      }

      // 4b. Kích hoạt hardware zoom (nếu có)
      let hasZoom = false
      if (capabilities.zoom && capabilities.zoom.max > 1) {
        const maxZoom = capabilities.zoom.max
        const optimalZoom = Math.min(2.0, maxZoom)
        try {
          await track.applyConstraints({ advanced: [{ zoom: optimalZoom }] })
          hasZoom = true
        } catch (_) { /* bỏ qua */ }
      }
      setZoomSupported(hasZoom)

      // 4c. Hỗ trợ đèn flash
      setTorchSupported(Boolean(capabilities.torch))

      // 5. Không sử dụng CSS scale – chỉ hardware zoom

    } catch (err) {
      console.error('Start camera error:', err)
      setStatus('error')
      setErrorMsg('Không mở được camera. Vui lòng cấp quyền truy cập.')
    }
  }, [facingMode, loop])

  // ========== EFFECT ACTIVE ==========
  useEffect(() => {
    if (active) {
      start()
    } else {
      stop()
    }
    return () => stop()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active])

  // ========== HÀM ĐIỀU KHIỂN ==========
  const switchCamera = () => {
    setFacingMode((m) => (m === 'environment' ? 'user' : 'environment'))
  }

  const toggleTorch = async () => {
    if (!trackRef.current) return
    const next = !torchOn
    try {
      await trackRef.current.applyConstraints({ advanced: [{ torch: next }] })
      setTorchOn(next)
    } catch {
      showToast('Thiết bị không hỗ trợ đèn flash', 'warn')
    }
  }

  // ========== RENDER ==========
  return (
    <div className="camera-panel">
      <div className="viewfinder" style={{ overflow: 'hidden', position: 'relative' }}>
        <video
          ref={videoRef}
          className={`viewfinder-video ${facingMode === 'user' ? 'is-mirrored' : ''}`}
          muted
          playsInline
          style={{
            width: '100%',
            height: '100%',
            objectFit: 'cover',
            // KHÔNG scale CSS – chỉ dùng hardware zoom nếu có
          }}
        />

        <canvas ref={canvasRef} style={{ display: 'none' }} />

        <div className="viewfinder-frame">
          <span className="corner tl" />
          <span className="corner tr" />
          <span className="corner bl" />
          <span className="corner br" />
          {status === 'running' && <span className="viewfinder-scanline" />}
        </div>

        {status === 'starting' && <div className="viewfinder-overlay">Đang cấu hình ống kính…</div>}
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

      <p className="camera-hint">
        {zoomSupported
          ? '✅ Đã kích hoạt zoom quang học 2x. Giữ khoảng cách 15–20 cm để lấy nét tốt nhất.'
          : 'ℹ️ Thiết bị không hỗ trợ zoom quang học. Hãy đưa mã QR vào khung hình và giữ yên.'}
        {status === 'running' && (
          <span className="engine-badge">
            <br />
            Engine: {engine}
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
