import { useCallback, useEffect, useRef, useState } from 'react'
import jsQR from 'jsqr'
import { parseCCCDText } from './lib/parseCCCD'
import { playBeep } from './lib/beep'
import { getQRBarcodeDetector } from './lib/barcodeDetector'

const SCAN_INTERVAL_MS = 120
const DUPLICATE_COOLDOWN_MS = 2500
const MAX_DEBUG_LOG = 4

// Kích thước vùng quét lý tưởng ở trung tâm (600x600 pixel).
// Đủ lớn để bao trọn mã QR, đủ nhỏ để jsQR quét siêu tốc mà không làm đơ máy.
const CROP_SIZE = 600 

function CameraScanner({ active, onDetect }) {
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

  if (!canvasRef.current) {
    canvasRef.current = document.createElement('canvas')
  }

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

  const decodeWithJsQR = useCallback(() => {
    const video = videoRef.current
    if (!video || video.readyState < 2 || !video.videoWidth) return

    // TÍNH TOÁN CẮT ẢNH Ở TRUNG TÂM
    const targetWidth = Math.min(CROP_SIZE, video.videoWidth)
    const targetHeight = Math.min(CROP_SIZE, video.videoHeight)
    
    // Tọa độ x, y để cắt đúng tâm camera
    const sx = (video.videoWidth - targetWidth) / 2
    const sy = (video.videoHeight - targetHeight) / 2

    const canvas = canvasRef.current
    canvas.width = targetWidth
    canvas.height = targetHeight
    
    const ctx = canvas.getContext('2d', { willReadFrequently: true })

    // VẼ ĐÚNG TỶ LỆ 1:1, KHÔNG CO GIÃN 
    // Giữ nguyên 100% độ sắc nét của các pixel tạo nên mã QR
    ctx.drawImage(video, sx, sy, targetWidth, targetHeight, 0, 0, targetWidth, targetHeight)
    const imageData = ctx.getImageData(0, 0, targetWidth, targetHeight)

    const code = jsQR(imageData.data, targetWidth, targetHeight, { inversionAttempts: 'dontInvert' })
    if (code) handleRawText(code.data)
  }, [handleRawText])

  const decodeOnce = useCallback(async () => {
    if (busyRef.current) return
    busyRef.current = true
    
    try {
      const video = videoRef.current
      if (!video || video.readyState < 2) return

      if (detectorRef.current) {
        try {
          const barcodes = await detectorRef.current.detect(video)
          if (barcodes.length > 0) {
            handleRawText(barcodes[0].rawValue)
            return
          }
        } catch (err) {
          // Fallback
        }
      }
      
      decodeWithJsQR()
    } finally {
      busyRef.current = false
    }
  }, [decodeWithJsQR, handleRawText])

  const loop = useCallback(
    (timestamp) => {
      if (!runningRef.current) return
      
      if (timestamp - lastTickTimeRef.current >= SCAN_INTERVAL_MS && !busyRef.current) {
        lastTickTimeRef.current = timestamp
        decodeOnce()
      }
      
      rafRef.current = requestAnimationFrame(loop)
    },
    [decodeOnce],
  )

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
    setTorchOn(false)
    setTorchSupported(false)
    setZoomSupported(false)
    setStatus('idle')
  }, [])

  const start = useCallback(async () => {
    setErrorMsg('')
    setStatus('starting')
    try {
      detectorRef.current = await getQRBarcodeDetector()
      setEngine(detectorRef.current ? 'native (Quét toàn màn hình)' : 'jsQR (Quét tâm 600px)')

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
      
      if (videoRef.current) {
        videoRef.current.srcObject = stream
        videoRef.current.onloadedmetadata = async () => {
          await videoRef.current.play()
          setStatus('running')
          runningRef.current = true
          lastTickTimeRef.current = performance.now()
          rafRef.current = requestAnimationFrame(loop)
        }
      }

      const track = stream.getVideoTracks()[0]
      trackRef.current = track
      const capabilities = track.getCapabilities?.() || {}
      
      const advancedConstraints = []

      // 1. Kích hoạt lấy nét tự động liên tục
      if (capabilities.focusMode?.includes('continuous')) {
        advancedConstraints.push({ focusMode: 'continuous' })
      }

      // 2. KÍCH HOẠT HARDWARE ZOOM
      // Ra lệnh cho thiết bị tự động phóng to phần cứng để thấy rõ QR từ xa
      if (capabilities.zoom) {
        setZoomSupported(true)
        const minZoom = capabilities.zoom.min || 1
        const maxZoom = capabilities.zoom.max || 2
        // Thử áp dụng zoom 2.0x (Nếu max của máy nhỏ hơn 2 thì lấy max)
        const optimalZoom = Math.min(2.0, maxZoom) 
        advancedConstraints.push({ zoom: optimalZoom })
      }

      if (advancedConstraints.length > 0) {
        track.applyConstraints({ advanced: advancedConstraints }).catch(() => {})
      }

      setTorchSupported(Boolean(capabilities.torch))
    } catch (err) {
      setStatus('error')
      setErrorMsg('Không mở được camera. Vui lòng cấp quyền truy cập.')
    }
  }, [facingMode, loop])

  useEffect(() => {
    if (active) {
      start()
    } else {
      stop()
    }
    return stop
  }, [active, facingMode])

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
      showToast('Thiết bị này không hỗ trợ đèn flash', 'warn')
    }
  }

  return (
    <div className="camera-panel">
      <div className="viewfinder">
        <video
          ref={videoRef}
          className={`viewfinder-video ${facingMode === 'user' ? 'is-mirrored' : ''}`}
          muted
          playsInline
        />
        {/* Khung hướng dẫn - Hỗ trợ người dùng đưa QR vào đúng vùng quét của jsQR */}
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
      <p className="camera-hint">
        Hãy để thẻ cách xa khoảng 15-20cm để camera lấy nét. Hệ thống tự động zoom.
        {status === 'running' && (
          <span className="engine-badge">
            <br/>Zoom tự động: {zoomSupported ? 'Bật' : 'Không hỗ trợ'} | Core: {engine}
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