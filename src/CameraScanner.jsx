import { useCallback, useEffect, useRef, useState } from 'react'
import jsQR from 'jsqr'
import { parseCCCDText } from './lib/parseCCCD'
import { playBeep } from './lib/beep'
import { getQRBarcodeDetector } from './lib/barcodeDetector'

// Tần suất quét phù hợp cho ảnh Full HD không bị trễ
const SCAN_INTERVAL_MS = 180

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

  // PHƯƠNG ÁN DỰ PHÒNG: Quét TOÀN BỘ khung hình gốc ở độ phân giải Full HD (1920x1080)
  // Tuyệt đối không crop, không scale down để giữ nguyên vẹn từng pixel của mã QR siêu nhỏ từ xa.
  const decodeWithJsQR = useCallback(() => {
    const video = videoRef.current
    if (!video || video.readyState < 2 || !video.videoWidth) return

    const targetWidth = video.videoWidth
    const targetHeight = video.videoHeight

    const canvas = canvasRef.current
    canvas.width = targetWidth
    canvas.height = targetHeight
    
    const ctx = canvas.getContext('2d', { willReadFrequently: true })

    // Vẽ toàn bộ 100% khung hình camera nguyên bản, không co giãn
    ctx.drawImage(video, 0, 0, targetWidth, targetHeight)
    const imageData = ctx.getImageData(0, 0, targetWidth, targetHeight)

    // jsQR sẽ quét toàn bộ ma trận điểm ảnh sắc nét nhất có thể
    const code = jsQR(imageData.data, targetWidth, targetHeight, { inversionAttempts: 'attemptBoth' })
    if (code) handleRawText(code.data)
  }, [handleRawText])

  // QUÉT CHÍNH: Quét toàn bộ khung hình video bằng phần cứng (nếu hỗ trợ) hoặc jsQR Full Frame
  const decodeOnce = useCallback(async () => {
    if (busyRef.current) return
    busyRef.current = true
    try {
      const video = videoRef.current
      if (!video || video.readyState < 2) return

      if (detectorRef.current) {
        try {
          // Native BarcodeDetector quét trực tiếp luồng GPU cực nhanh trên toàn màn hình
          const barcodes = await detectorRef.current.detect(video)
          if (barcodes.length > 0) {
            handleRawText(barcodes[0].rawValue)
            return
          }
        } catch (err) {
          console.warn('Native detector error, falling back to jsQR', err)
        }
      }
      
      // Nếu native không tìm thấy hoặc không hỗ trợ, chuyển sang jsQR quét toàn khung hình gốc
      decodeWithJsQR()
    } {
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
          // Yêu cầu Full HD chuẩn 1080p sắc nét, mượt mà ở tốc độ 30fps thực tế
          width: { ideal: 1920 },
          height: { ideal: 1080 },
          frameRate: { ideal: 30 },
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

      // Bật lấy nét liên tục (Continuous Autofocus) - yếu tố quyết định để chống nhòe khi di chuyển thẻ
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
        {/* Khung viền chỉ đóng vai trò trang trí giao diện trực quan cho người dùng */}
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
        Giữ thẻ ở khoảng cách vừa phải để camera lấy nét rõ nhất. Hệ thống tự động quét toàn màn hình.
        {status === 'running' && (
          <span className="engine-badge"> · Trạng thái: Sẵn sàng quét toàn màn hình</span>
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