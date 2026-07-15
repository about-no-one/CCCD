import { useCallback, useEffect, useRef, useState } from 'react'
import jsQR from 'jsqr'
import { parseCCCDText } from './lib/parseCCCD'
import { playBeep } from './lib/beep'
import { getQRBarcodeDetector } from './lib/barcodeDetector'

// Quét cực nhanh (100ms) để phản hồi tức thì
const SCAN_INTERVAL_MS = 100

// Kích thước tối đa đưa vào jsQR. 960px là "điểm ngọt" (sweet spot).
// Nó giảm 4 lần số lượng pixel cần xử lý so với 1080p, giải phóng CPU, 
// nhưng vẫn đủ nét để đọc QR CCCD dù cách xa 15-20cm.
const MAX_JSQR_SIZE = 960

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

  const [status, setStatus] = useState('idle') 
  const [errorMsg, setErrorMsg] = useState('')
  const [facingMode, setFacingMode] = useState('environment')
  const [toast, setToast] = useState(null)
  const [torchOn, setTorchOn] = useState(false)
  const [torchSupported, setTorchSupported] = useState(false)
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

  const decodeWithJsQR = useCallback(() => {
    const video = videoRef.current
    if (!video || video.readyState < 2 || !video.videoWidth) return

    // Tính toán tỷ lệ thu nhỏ để CPU không bị quá tải
    const scale = Math.min(1, MAX_JSQR_SIZE / Math.max(video.videoWidth, video.videoHeight))
    const targetWidth = Math.round(video.videoWidth * scale)
    const targetHeight = Math.round(video.videoHeight * scale)

    const canvas = canvasRef.current
    canvas.width = targetWidth
    canvas.height = targetHeight
    
    const ctx = canvas.getContext('2d', { willReadFrequently: true })

    // Trình duyệt sẽ dùng GPU để nội suy/thu nhỏ ảnh rất nhanh
    ctx.drawImage(video, 0, 0, targetWidth, targetHeight)
    const imageData = ctx.getImageData(0, 0, targetWidth, targetHeight)

    // BÍ QUYẾT TỐC ĐỘ: inversionAttempts: 'dontInvert'
    // Không tìm kiếm mã QR trắng trên nền đen. Giảm thời gian xử lý xuống còn một nửa!
    const code = jsQR(imageData.data, targetWidth, targetHeight, { inversionAttempts: 'dontInvert' })
    if (code) handleRawText(code.data)
  }, [handleRawText])

  const decodeOnce = useCallback(async () => {
    if (busyRef.current) return
    busyRef.current = true
    
    try {
      const video = videoRef.current
      if (!video || video.readyState < 2) return

      // Ưu tiên Native BarcodeDetector (Quét bằng API của hệ điều hành)
      if (detectorRef.current) {
        try {
          const barcodes = await detectorRef.current.detect(video)
          if (barcodes.length > 0) {
            handleRawText(barcodes[0].rawValue)
            return
          }
        } catch (err) {
          // Lỗi tĩnh lặng, tự động nhảy xuống fallback
        }
      }
      
      // Fallback bằng jsQR siêu tốc (đã giới hạn scale + dontInvert)
      decodeWithJsQR()
    } finally {
      // Đảm bảo cờ bận luôn được giải phóng
      busyRef.current = false
    }
  }, [decodeWithJsQR, handleRawText])

  const loop = useCallback(
    (timestamp) => {
      if (!runningRef.current) return
      
      // Chỉ thực hiện quét nếu đã đủ thời gian VÀ luồng xử lý trước đó đã xong.
      // Điều này ngăn chặn hiện tượng nghẽn cổ chai làm đứng hình camera.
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
    setStatus('idle')
  }, [])

  const start = useCallback(async () => {
    setErrorMsg('')
    setStatus('starting')
    try {
      detectorRef.current = await getQRBarcodeDetector()
      setEngine(detectorRef.current ? 'native' : 'jsqr-fast')

      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: facingMode },
          width: { ideal: 1920 },
          height: { ideal: 1080 },
          // Yêu cầu tối thiểu 30 FPS để camera liên tục cập nhật tiêu cự (focus)
          frameRate: { ideal: 30, min: 24 },
        },
        audio: false,
      })
      streamRef.current = stream
      
      if (videoRef.current) {
        videoRef.current.srcObject = stream
        // Sử dụng event onloadedmetadata để đảm bảo video đã thực sự có kích thước trước khi play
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

      if (capabilities.focusMode?.includes('continuous')) {
        track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }).catch(() => {})
      }

      setTorchSupported(Boolean(capabilities.torch))
    } catch (err) {
      setStatus('error')
      setErrorMsg(
        err?.name === 'NotAllowedError' || err?.name === 'PermissionDeniedError'
          ? 'Trình duyệt chưa được cấp quyền camera. Hãy cho phép truy cập camera rồi thử lại.'
          : 'Không mở được camera. Hãy đảm bảo bạn đang truy cập qua HTTPS và không có app nào khác đang dùng camera.',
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
        Hệ thống tự động dò tìm toàn bộ khung hình. Hãy đưa CCCD ra xa một chút để camera dễ lấy nét.
        {status === 'running' && (
          <span className="engine-badge"> · Core: {engine}</span>
        )}
      </p>

      {debugLog.length > 0 && (
        <div className="debug-panel">
          <button type="button" className="debug-toggle" onClick={() => setShowDebug((v) => !v)}>
            {showDebug ? '▾' : '▸'} Nội dung không hợp lệ — {debugLog.length}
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