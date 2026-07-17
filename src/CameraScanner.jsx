import { useCallback, useEffect, useRef, useState } from 'react'
import jsQR from 'jsqr'
import { parseCCCDText } from './lib/parseCCCD'
import { playBeep } from './lib/beep'
import { getQRBarcodeDetector } from './lib/barcodeDetector'

const SCAN_INTERVAL_MS = 120
const DUPLICATE_COOLDOWN_MS = 2500
const MAX_DEBUG_LOG = 4

function CameraScanner({ active, onDetect }) {
  const videoRef = useRef(null)
  const canvasRef = useRef(null) // Quản lý qua JSX để an toàn SSR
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
  
  // Quản lý trạng thái Zoom: 'hardware' | 'software' | 'none'
  const [zoomMethod, setZoomMethod] = useState('none') 
  const zoomMethodRef = useRef('none')

  const [engine, setEngine] = useState('jsqr') 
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

  const decodeWithJsQR = useCallback(() => {
    const video = videoRef.current
    const canvas = canvasRef.current
    if (!video || !canvas || video.readyState < 2 || !video.videoWidth) return

    // TÍNH TOÁN KÍCH THƯỚC CẮT DỰA TRÊN CHẾ ĐỘ ZOOM
    // - Nếu dùng Software Zoom (Phóng đại CSS 2x): Chỉ cắt vùng tâm rất nhỏ (320px) để khớp với khung ngắm trực quan
    // - Nếu có Hardware Zoom hoặc Không Zoom: Cắt vùng 600px chuẩn như thiết kế của bạn
    const isSoftware = zoomMethodRef.current === 'software'
    const currentCropSize = isSoftware ? 320 : 600

    const targetWidth = Math.min(currentCropSize, video.videoWidth)
    const targetHeight = Math.min(currentCropSize, video.videoHeight)
    
    const sx = (video.videoWidth - targetWidth) / 2
    const sy = (video.videoHeight - targetHeight) / 2

    canvas.width = targetWidth
    canvas.height = targetHeight
    
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    ctx.drawImage(video, sx, sy, targetWidth, targetHeight, 0, 0, targetWidth, targetHeight)
    
    const imageData = ctx.getImageData(0, 0, targetWidth, targetHeight)
    const data = imageData.data

    // BỘ LỌC ĐẶC TRỊ QR BẠC MÀU / MỜ (Chỉ chạy khi fallback về jsQR trên vùng cắt nhỏ)
    for (let i = 0; i < data.length; i += 4) {
      const gray = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]
      const binaryColor = gray > 128 ? 255 : 0 // Nhị phân hóa pixel tương phản tuyệt đối
      data[i]     = binaryColor 
      data[i + 1] = binaryColor 
      data[i + 2] = binaryColor 
    }

    const code = jsQR(data, targetWidth, targetHeight, { inversionAttempts: 'dontInvert' })
    if (code) handleRawText(code.data)
  }, [handleRawText])

  const decodeOnce = useCallback(async () => {
    if (busyRef.current) return
    busyRef.current = true
    
    try {
      const video = videoRef.current
      if (!video || video.readyState < 2) return

      // Engine 1: Native Barcode Detector (Ưu tiên số 1)
      if (detectorRef.current) {
        try {
          const barcodes = await detectorRef.current.detect(video)
          if (barcodes.length > 0) {
            handleRawText(barcodes[0].rawValue)
            return
          }
        } catch (err) {
          // Bỏ qua lỗi fallback sang Engine 2
        }
      }
      
      // Engine 2: Tối ưu chuyên biệt cho jsQR (Dự phòng cho iOS/Bạc màu)
      decodeWithJsQR()
    } finaly {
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
    zoomMethodRef.current = 'none'
    setZoomMethod('none')
    setTorchOn(false)
    setTorchSupported(false)
    setStatus('idle')
  }, [])

  const start = useCallback(async () => {
    setErrorMsg('')
    setStatus('starting')
    try {
      detectorRef.current = await getQRBarcodeDetector()
      setEngine(detectorRef.current ? 'Native (Quét toàn màn hình)' : 'jsQR + Bộ lọc tương phản (Quét tâm)')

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
      let hasHardwareZoom = false

      // 1. Kích hoạt autofocus liên tục
      if (capabilities.focusMode?.includes('continuous')) {
        advancedConstraints.push({ focusMode: 'continuous' })
      }

      // 2. PHÂN LUỒNG XỬ LÝ ZOOM THÔNG MINH (Sửa lỗi khoảng cách focus iPhone)
      if (capabilities.zoom) {
        const maxZoom = capabilities.zoom.max || 2
        const optimalZoom = Math.min(2.0, maxZoom) 
        advancedConstraints.push({ zoom: optimalZoom })
        hasHardwareZoom = true
        zoomMethodRef.current = 'hardware'
        setZoomMethod('hardware')
      }

      if (advancedConstraints.length > 0) {
        await track.applyConstraints({ advanced: advancedConstraints }).catch(() => {})
      }

      // Fallback kích hoạt Software Zoom tự động nếu iOS Safari chặn Hardware Zoom
      if (!hasHardwareZoom) {
        zoomMethodRef.current = 'software'
        setZoomMethod('software')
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
      {/* Thêm overflow: hidden để bao bọc thẻ video khi scale zoom kỹ thuật số */}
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
            // Phóng đại 2x bằng CSS để ép người dùng lùi tay ra xa giúp iPhone 11 lấy nét sắc lẹm
            transform: zoomMethod === 'software' ? 'scale(2.0)' : 'none',
            transformOrigin: 'center center',
          }}
        />

        {/* Canvas ẩn được đưa vào JSX tree: An toàn tuyệt đối với SSR Next.js */}
        <canvas ref={canvasRef} style={{ display: 'none' }} />

        <div className="viewfinder-frame">
          <span className="corner tl" />
          <span className="corner tr" />
          <span className="corner bl" />
          <span className="corner br" />
          {status === 'running' && <span className="viewfinder-scanline" />}
        </div>
        {status === 'starting' && <div className="viewfinder-overlay">Đang cấu hình ống kính tối ưu…</div>}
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
        Hệ thống tự động zoom 2.0x. Hãy giữ khoảng cách **15-20cm (khoảng 1 gang tay)** để tránh bị mờ hình.
        {status === 'running' && (
          <span className="engine-badge">
            <br/>Cơ chế Zoom: {zoomMethod === 'hardware' ? 'Phần cứng (Native)' : zoomMethod === 'software' ? 'Phần mềm (CSS Kỹ thuật số)' : 'Tắt'} | Engine: {engine}
          </span>
        )}
      </p>

      {/* Debug panel giữ nguyên cấu trúc chuẩn của bạn */}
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
