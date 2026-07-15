import { useCallback, useEffect, useRef, useState } from 'react'
import jsQR from 'jsqr'
import { parseCCCDText } from './lib/parseCCCD'
import { playBeep } from './lib/beep'

// Quét ~4-5 lần/giây là đủ để bắt được mã ngay khi đưa thẻ vào khung hình,
// mà không tốn quá nhiều CPU/pin trên điện thoại.
const SCAN_INTERVAL_MS = 220
// Khi một thẻ vẫn còn trong khung hình, tránh xử lý lại cùng một mã liên tục.
const DUPLICATE_COOLDOWN_MS = 2500

function CameraScanner({ active, onDetect }) {
  const videoRef = useRef(null)
  const canvasRef = useRef(null)
  const streamRef = useRef(null)
  const timerRef = useRef(null)
  const lastCodeRef = useRef({ text: '', time: 0 })
  const toastTimerRef = useRef(null)

  const [status, setStatus] = useState('idle') // idle | starting | running | error
  const [errorMsg, setErrorMsg] = useState('')
  const [facingMode, setFacingMode] = useState('environment')
  const [toast, setToast] = useState(null)

  if (!canvasRef.current) {
    canvasRef.current = document.createElement('canvas')
  }

  const showToast = useCallback((message, tone = 'ok') => {
    setToast({ message, tone })
    clearTimeout(toastTimerRef.current)
    toastTimerRef.current = setTimeout(() => setToast(null), 1600)
  }, [])

  const tick = useCallback(() => {
    const video = videoRef.current
    if (!video || video.readyState < 2 || !video.videoWidth) return

    const targetWidth = 480
    const targetHeight = Math.round((video.videoHeight / video.videoWidth) * targetWidth) || targetWidth
    const canvas = canvasRef.current
    canvas.width = targetWidth
    canvas.height = targetHeight
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    ctx.drawImage(video, 0, 0, targetWidth, targetHeight)
    const imageData = ctx.getImageData(0, 0, targetWidth, targetHeight)
    const code = jsQR(imageData.data, targetWidth, targetHeight, { inversionAttempts: 'dontInvert' })
    if (!code) return

    const now = Date.now()
    if (code.data === lastCodeRef.current.text && now - lastCodeRef.current.time < DUPLICATE_COOLDOWN_MS) {
      return
    }
    lastCodeRef.current = { text: code.data, time: now }

    const parsed = parseCCCDText(code.data)
    if (!parsed) {
      showToast('Không phải QR của CCCD', 'warn')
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
  }, [onDetect, showToast])

  const stop = useCallback(() => {
    if (timerRef.current) {
      clearInterval(timerRef.current)
      timerRef.current = null
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop())
      streamRef.current = null
    }
    setStatus('idle')
  }, [])

  const start = useCallback(async () => {
    setErrorMsg('')
    setStatus('starting')
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: facingMode },
          width: { ideal: 960 },
          height: { ideal: 960 },
        },
        audio: false,
      })
      streamRef.current = stream
      if (videoRef.current) {
        videoRef.current.srcObject = stream
        await videoRef.current.play()
      }
      setStatus('running')
      timerRef.current = setInterval(tick, SCAN_INTERVAL_MS)
    } catch (err) {
      setStatus('error')
      setErrorMsg(
        err?.name === 'NotAllowedError' || err?.name === 'PermissionDeniedError'
          ? 'Trình duyệt chưa được cấp quyền camera. Hãy cho phép truy cập camera rồi thử lại.'
          : 'Không mở được camera trên thiết bị này. Lưu ý: camera chỉ hoạt động qua kết nối HTTPS (hoặc localhost).',
      )
    }
  }, [facingMode, tick])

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
      </div>
      <p className="camera-hint">Đưa vùng mã QR trên CCCD vào giữa khung vuông.</p>
    </div>
  )
}

export default CameraScanner
