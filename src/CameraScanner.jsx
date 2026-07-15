import { useCallback, useEffect, useRef, useState } from 'react'
import jsQR from 'jsqr'
import { parseCCCDText } from './lib/parseCCCD'
import { playBeep } from './lib/beep'
import { getQRBarcodeDetector } from './lib/barcodeDetector'

// Khoảng cách tối thiểu giữa hai lần giải mã. 160ms (~6 lần/giây) là đủ
// nhanh để bắt được mã ngay khi lướt camera qua, mà vẫn còn thời gian cho
// mỗi lần giải mã.
const SCAN_INTERVAL_MS = 160
// Độ phân giải khung hình dùng để giải mã bằng jsQR (phương án dự phòng khi
// trình duyệt không có BarcodeDetector gốc). QR trên CCCD khá nhỏ so với
// toàn khung hình camera — tăng lên đây giúp nhận cả QR nhỏ/xa.
const SCAN_MAX_DIMENSION = 1000
// Khi một thẻ vẫn còn trong khung hình, tránh xử lý lại cùng một mã liên tục.
const DUPLICATE_COOLDOWN_MS = 2500
// Số dòng nhật ký debug (nội dung quét được nhưng không khớp định dạng CCCD)
// giữ lại để người dùng có thể xem và đối chiếu khi gặp sự cố.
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
  const [engine, setEngine] = useState('jsqr') // 'native' | 'jsqr' — hiện để người dùng biết đang dùng cơ chế nào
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

  // Giải mã bằng jsQR trên canvas — dùng khi trình duyệt không có
  // BarcodeDetector gốc, hoặc BarcodeDetector không tìm thấy mã nào.
  const decodeWithJsQR = useCallback(() => {
    const video = videoRef.current
    if (!video || video.readyState < 2 || !video.videoWidth) return

    const scale = Math.min(1, SCAN_MAX_DIMENSION / Math.max(video.videoWidth, video.videoHeight))
    const targetWidth = Math.round(video.videoWidth * scale)
    const targetHeight = Math.round(video.videoHeight * scale)
    if (!targetWidth || !targetHeight) return

    const canvas = canvasRef.current
    canvas.width = targetWidth
    canvas.height = targetHeight
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    ctx.drawImage(video, 0, 0, targetWidth, targetHeight)
    const imageData = ctx.getImageData(0, 0, targetWidth, targetHeight)

    // 'attemptBoth' thử cả ảnh gốc lẫn ảnh đảo màu — bắt được nhiều mã QR
    // hơn trong điều kiện ánh sáng/độ tương phản khác nhau.
    const code = jsQR(imageData.data, targetWidth, targetHeight, { inversionAttempts: 'attemptBoth' })
    if (code) handleRawText(code.data)
  }, [handleRawText])

  const decodeOnce = useCallback(async () => {
    if (busyRef.current) return
    busyRef.current = true
    try {
      const video = videoRef.current
      if (detectorRef.current && video && video.readyState >= 2) {
        try {
          const barcodes = await detectorRef.current.detect(video)
          if (barcodes.length > 0) {
            handleRawText(barcodes[0].rawValue)
            return
          }
        } catch {
          // Nếu BarcodeDetector lỗi bất thường (hiếm), rơi xuống dùng jsQR.
        }
      }
      decodeWithJsQR()
    } finally {
      busyRef.current = false
    }
  }, [decodeWithJsQR, handleRawText])

  // Vòng lặp quét bám theo requestAnimationFrame thay vì setInterval: chỉ
  // giải mã khi đã đủ SCAN_INTERVAL_MS trôi qua, và không bao giờ xếp
  // chồng nhiều lần giải mã (nhờ busyRef) nếu một lượt xử lý chậm hơn dự
  // kiến — tránh hiện tượng camera bị "đơ" hay quét dồn khi máy yếu.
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
          // Yêu cầu độ phân giải cao hơn từ camera — chi tiết gốc càng
          // nhiều, mã QR nhỏ càng có cơ hội được đọc ra sau khi giải mã.
          width: { ideal: 1920 },
          height: { ideal: 1080 },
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

      // Lấy nét liên tục giúp QR luôn rõ nét kể cả khi lia camera qua lại
      // liên tục — thiếu autofocus là nguyên nhân phổ biến khiến QR nhỏ
      // không đọc được dù đã ở trong khung hình.
      if (capabilities.focusMode?.includes('continuous')) {
        track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }).catch(() => {})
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
    // start/stop đổi theo facingMode và active — cố tình không đưa start/stop
    // vào deps để tránh vòng lặp khởi động lại không cần thiết.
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
          <span className="engine-badge"> · Bộ giải mã: {engine === 'native' ? 'gốc trình duyệt' : 'jsQR'}</span>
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


