import { useCallback, useEffect, useRef, useState } from 'react'
import jsQR from 'jsqr'
import { parseCCCDText } from './lib/parseCCCD'
import { playBeep } from './lib/beep'
import { getQRBarcodeDetector } from './lib/barcodeDetector'

// Khoảng cách tối thiểu giữa hai lần giải mã. 160ms (~6 lần/giây) là đủ nhanh.
const SCAN_INTERVAL_MS = 160

// Tăng lên 1600px để giữ nguyên các chi tiết cực nhỏ của mã QR khi đưa camera ra xa.
const SCAN_MAX_DIMENSION = 1600

// Khi một thẻ vẫn còn trong khung hình, tránh xử lý lại cùng một mã liên tục.
const DUPLICATE_COOLDOWN_MS = 2500

// Số dòng nhật ký debug giữ lại để người dùng đối chiếu khi gặp sự cố.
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

  // CHỈ CẮT VÀ QUÉT VÙNG TRUNG TÂM (60%):
  // Giúp thuật toán jsQR chỉ tập trung xử lý vùng viewfinder chính diện,
  // giữ lại mật độ điểm ảnh (mật độ chi tiết) siêu cao cho QR nhỏ mà không làm đơ CPU.
  const decodeWithJsQR = useCallback(() => {
    const video = videoRef.current
    if (!video || video.readyState < 2 || !video.videoWidth) return

    // Crop box chiếm 60% khung hình tại chính giữa camera
    const cropBoxRatio = 0.6
    const sw = video.videoWidth * cropBoxRatio
    const sh = video.videoHeight * cropBoxRatio
    const sx = (video.videoWidth - sw) / 2
    const sy = (video.videoHeight - sh) / 2

    // Quy đổi tỉ lệ scale dựa trên vùng đã crop thay vì toàn bộ ảnh gốc
    const scale = Math.min(1, SCAN_MAX_DIMENSION / Math.max(sw, sh))
    const targetWidth = Math.round(sw * scale)
    const targetHeight = Math.round(sh * scale)
    if (!targetWidth || !targetHeight) return

    const canvas = canvasRef.current
    canvas.width = targetWidth
    canvas.height = targetHeight
    const ctx = canvas.getContext('2d', { willReadFrequently: true })

    // Chỉ vẽ vùng camera trung tâm lên Canvas
    ctx.drawImage(video, sx, sy, sw, sh, 0, 0, targetWidth, targetHeight)
    const imageData = ctx.getImageData(0, 0, targetWidth, targetHeight)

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
          // Nếu BarcodeDetector lỗi bất thường, tự động rơi xuống dùng jsQR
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
          // Thử cấu hình lên tới chất lượng 4K (hoặc 2K) nếu camera thiết bị hỗ trợ
          width: { ideal: 3840, max: 4096 },
          height: { ideal: 2160, max: 2160 },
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

      // 1. Tự động lấy nét liên tục (autofocus)
      if (capabilities.focusMode?.includes('continuous')) {
        advancedConstraints.push({ focusMode: 'continuous' })
      }

      // 2. Tự động bật Zoom quang/số lên 1.5x mặc định để tự động phóng to QR nhỏ từ xa
      if (capabilities.zoom) {
        const minZoom = capabilities.zoom.min || 1
        const maxZoom = capabilities.zoom.max || 1
        const idealZoom = Math.min(maxZoom, minZoom * 1.5)
        advancedConstraints.push({ zoom: idealZoom })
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