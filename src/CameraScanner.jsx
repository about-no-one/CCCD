import { useCallback, useEffect, useRef, useState } from 'react'
import jsQR from 'jsqr'
import { parseCCCDText } from './lib/parseCCCD'
import { playBeep } from './lib/beep'
import { getQRBarcodeDetector } from './lib/barcodeDetector'

// Tần suất quét: 150ms một lần giúp nhận diện cực nhạy mà không quá tải
const SCAN_INTERVAL_MS = 150

// Kích thước vùng quét tâm khi fallback bằng jsQR (1:1 pixel hoàn hảo, không nhòe)
const FALLBACK_CROP_SIZE = 800

// Tránh quét trùng lặp một thẻ liên tục
const DUPLICATE_COOLDOWN_MS = 2500
const MAX_DEBUG_LOG = 4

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

  const [status, setStatus] = useState('idle') // idle | starting | running | error
  const [errorMsg, setErrorMsg] = useState('')
  const [facingMode, setFacingMode] = useState('environment')
  const [toast, setToast] = useState(null)
  const [torchOn, setTorchOn] = useState(false)
  const [torchSupported, setTorchSupported] = useState(false)
  const [engine, setEngine] = useState('jsqr') // 'native' | 'jsqr'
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
        showToast('Mã QR quét được không đúng định dạng CCCD', 'warn')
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

  // PHƯƠNG ÁN DỰ PHÒNG (jsQR): Cắt chính xác vùng pixel 1:1 ở trung tâm.
  // Tuyệt đối không scale ảnh lên hay xuống để giữ nguyên độ sắc nét gốc của cảm biến camera.
  const decodeWithJsQR = useCallback(() => {
    const video = videoRef.current
    if (!video || video.readyState < 2 || !video.videoWidth) return

    // Lấy vùng vuông ở tâm camera, giới hạn tối đa bằng FALLBACK_CROP_SIZE
    const size = Math.min(video.videoWidth, video.videoHeight, FALLBACK_CROP_SIZE)
    const sx = (video.videoWidth - size) / 2
    const sy = (video.videoHeight - size) / 2

    const canvas = canvasRef.current
    canvas.width = size
    canvas.height = size
    const ctx = canvas.getContext('2d', { willReadFrequently: true })

    // Vẽ đúng tỷ lệ 1:1 không co giãn
    ctx.drawImage(video, sx, sy, size, size, 0, 0, size, size)
    const imageData = ctx.getImageData(0, 0, size, size)

    const code = jsQR(imageData.data, size, size, { inversionAttempts: 'attemptBoth' })
    if (code) handleRawText(code.data)
  }, [handleRawText])

  // HÀM QUÉT CHÍNH: Ưu tiên tuyệt đối BarcodeDetector gốc của hệ điều hành (Hardware-accelerated)
  const decodeOnce = useCallback(async () => {
    if (busyRef.current) return
    busyRef.current = true
    try {
      const video = videoRef.current
      if (!video || video.readyState < 2) return

      if (detectorRef.current) {
        // NATIVE ENGINE: Chạy bằng phần cứng, cực nhạy, quét trực tiếp trên toàn bộ khung hình video
        try {
          const barcodes = await detectorRef.current.detect(video)
          if (barcodes.length > 0) {
            handleRawText(barcodes[0].rawValue)
            return
          }
        } catch (err) {
          console.warn('Native detector error, falling back to jsQR', err)
          decodeWithJsQR()
        }
      } else {
        // FALLBACK ENGINE: Sử dụng jsQR khi không có API gốc (như iOS cũ)
        decodeWithJsQR()
      }
    } finally {
      busyRef.current = false
    }
  }, [decodeWithJsQR, handleRawText])

  const loop = useCallback(
    (timestamp) => {
      if (!runningRef.current) return
      if (timestamp - lastTickTimeRef.current >= SCAN_INTERVAL_MS) {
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
    setStatus('idle')
  }, [])

  const start = useCallback(async () => {
    setErrorMsg('')
    setStatus('starting')
    try {
      detectorRef.current = await getQRBarcodeDetector()
      setEngine(detectorRef.current ? 'native' : 'jsqr')

      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: facingMode },
          // Cấu hình chuẩn Full HD thực tế, đảm bảo 30fps cực kỳ mượt mà, không bị trễ
          width: { ideal: 1920 },
          height: { ideal: 1080 },
          frameRate: { ideal: 30, min: 24 },
        },
        audio: false,
      })
      streamRef.current = stream
      if (videoRef.current) {
        videoRef.current.srcObject = stream
        await videoRef.current.play()
      }

      const track = stream.getVideoTracks()[0]
      trackRef.current = track
      const capabilities = track.getCapabilities?.() || {}

      const advancedConstraints = []

      // Kích hoạt lấy nét liên tục (Continuous Autofocus) giúp camera luôn sắc nét
      if (capabilities.focusMode?.includes('continuous')) {
        advancedConstraints.push({ focusMode: 'continuous' })
      }

      if (advancedConstraints.length > 0) {
        track.applyConstraints({ advanced: advancedConstraints }).catch(() => {})
      }

      setTorchSupported(Boolean(capabilities.torch))

      setStatus('running')
      runningRef.current = true
      lastTickTimeRef.current = 0
      rafRef.current = requestAnimationFrame(loop)
    } catch (err) {
      setStatus('error')
      setErrorMsg(
        err?.name === 'NotAllowedError' || err?.name === 'PermissionDeniedError'
          ? 'Trình duyệt chưa được cấp quyền camera. Hãy cho phép truy cập camera rồi thử lại.'
          : 'Không mở được camera trên thiết bị này. Lưu ý: camera chỉ hoạt động qua kết nối HTTPS (hoặc localhost).',
      )
    }
  }, [facingMode, loop])

  useEffect(() => {
    if (active) {
      start()
    } else {
      stop()
    }
    return stop
    // eslint-disable-next-line react-hooks/exhaustive-deps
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
      showToast('Thiết bị này không hỗ trợ bật đèn flash', 'warn')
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
        Lia camera lướt qua khu vực có mã QR — không cần canh giữa khung hình, hệ thống quét
        toàn bộ khung hình liên tục.
        {status === 'running' && (
          <span className="engine-badge"> · Bộ giải mã: {engine === 'native' ? 'gốc trình duyệt (Siêu nhạy)' : 'jsQR (Cơ bản)'}</span>
        )}
      </p>

      {debugLog.length > 0 && (
        <div className="debug-panel">
          <button type="button" className="debug-toggle" onClick={() => setShowDebug((v) => !v)}>
            {showDebug ? '▾' : '▸'} Nội dung mã vừa quét (không khớp CCCD) — {debugLog.length}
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