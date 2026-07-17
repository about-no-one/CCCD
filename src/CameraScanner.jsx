import { useCallback, useEffect, useRef, useState } from 'react'
import jsQR from 'jsqr'
import { parseCCCDText } from './lib/parseCCCD'
import { playBeep } from './lib/beep'

const DUPLICATE_COOLDOWN_MS = 2500

function CameraScanner({ active, onDetect }) {
  const videoRef = useRef(null)
  const canvasRef = useRef(null)
  const localStreamRef = useRef(null)
  const animationFrameRef = useRef(null)
  const lastScanTimeRef = useRef(0)
  const lastCodeRef = useRef({ text: '', time: 0 })
  const toastTimerRef = useRef(null)
  
  // Dùng Ref để scanLoop luôn đọc được cơ chế zoom mới nhất mà không bị stale closure
  const zoomMethodRef = useRef('none') 

  const [status, setStatus] = useState('idle')
  const [errorMsg, setErrorMsg] = useState('')
  const [toast, setToast] = useState(null)
  const [torchOn, setTorchOn] = useState(false)
  const [torchSupported, setTorchSupported] = useState(false)
  const [zoomMethod, setZoomMethod] = useState('none') // 'hardware' | 'software' | 'none'

  const showToast = useCallback((message, tone = 'ok') => {
    setToast({ message, tone })
    clearTimeout(toastTimerRef.current)
    toastTimerRef.current = setTimeout(() => setToast(null), 1600)
  }, [])

  const handleRawText = useCallback((rawText) => {
    const now = Date.now()
    if (rawText === lastCodeRef.current.text && now - lastCodeRef.current.time < DUPLICATE_COOLDOWN_MS) {
      return
    }
    lastCodeRef.current = { text: rawText, time: now }

    const parsed = parseCCCDText(rawText)
    if (!parsed) {
      showToast('Mã QR không đúng định dạng CCCD', 'warn')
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

  // Vòng lặp xử lý quét hình ảnh nâng cao
  const scanLoop = () => {
    const video = videoRef.current
    const canvas = canvasRef.current
    if (!video || !canvas || video.readyState !== video.HAVE_CURRENT_DATA) {
      animationFrameRef.current = requestAnimationFrame(scanLoop)
      return
    }

    const now = Date.now()
    if (now - lastScanTimeRef.current >= 90) { // ~11 FPS chuyên nghiệp
      lastScanTimeRef.current = now

      const ctx = canvas.getContext('2d', { willReadFrequently: true })
      const videoWidth = video.videoWidth
      const videoHeight = video.videoHeight

      // ĐỊNH HÌNH TỶ LỆ CẮT THEO CƠ CHẾ ZOOM
      // - Nếu có Hardware Zoom: Luồng video gốc đã tự phóng to 2x -> Cắt rộng 70% vùng trung tâm.
      // - Nếu dùng Software Zoom: Luồng video gốc ở dạng thường -> Chỉ cắt khít 35% ở tâm (tương đương thu phóng kỹ thuật số 2x)
      const isSoftwareZoom = zoomMethodRef.current === 'software'
      const cropRatio = isSoftwareZoom ? 0.35 : 0.70

      const boxSize = Math.floor(Math.min(videoWidth, videoHeight) * cropRatio)
      const sx = (videoWidth - boxSize) / 2
      const sy = (videoHeight - boxSize) / 2

      canvas.width = boxSize
      canvas.height = boxSize

      // Trích xuất vùng ảnh mục tiêu
      ctx.drawImage(video, sx, sy, boxSize, boxSize, 0, 0, boxSize, boxSize)
      
      try {
        const imageData = ctx.getImageData(0, 0, boxSize, boxSize)
        const data = imageData.data

        // BỘ LỌC KHỬ NHÒE CHO QR BẠC MÀU
        for (let i = 0; i < data.length; i += 4) {
          const gray = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]
          // Ép các nét xám mờ biến thành Đen tuyền hoặc Trắng tinh để cứu dữ liệu QR bị bạc màu
          const binaryColor = gray > 128 ? 255 : 0
          data[i]     = binaryColor 
          data[i + 1] = binaryColor 
          data[i + 2] = binaryColor 
        }

        const code = jsQR(data, imageData.width, imageData.height, {
          inversionAttempts: 'dontInvert',
        })

        if (code && code.data) {
          handleRawText(code.data)
        }
      } catch (e) {
        console.error("Lỗi xử lý frame:", e)
      }
    }

    animationFrameRef.current = requestAnimationFrame(scanLoop)
  }

  const stopCamera = useCallback(() => {
    if (animationFrameRef.current) {
      cancelAnimationFrame(animationFrameRef.current)
    }
    if (localStreamRef.current) {
      localStreamRef.current.getTracks().forEach((track) => track.stop())
      localStreamRef.current = null
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null
    }
    zoomMethodRef.current = 'none'
    setZoomMethod('none')
    setTorchOn(false)
    setTorchSupported(false)
    setStatus('idle')
  }, [])

  const startCamera = useCallback(async () => {
    stopCamera()
    setStatus('starting')
    setErrorMsg('')

    const constraints = {
      audio: false,
      video: {
        facingMode: { ideal: 'environment' },
        width: { ideal: 1280 }, 
        height: { ideal: 720 },
      },
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia(constraints)
      localStreamRef.current = stream

      if (videoRef.current) {
        videoRef.current.srcObject = stream
        videoRef.current.setAttribute('playsinline', 'true')
        videoRef.current.setAttribute('muted', 'true')
        await videoRef.current.play()
      }

      const videoTrack = stream.getVideoTracks()[0]
      let appliedHardwareZoom = false

      if (videoTrack && typeof videoTrack.getCapabilities === 'function') {
        const capabilities = videoTrack.getCapabilities()
        setTorchSupported(Boolean(capabilities.torch))

        // BƯỚC 1: THỬ KÍCH HOẠT HARDWARE ZOOM MẶC ĐỊNH 2X
        if (capabilities.zoom) {
          try {
            const targetZoom = Math.min(2, capabilities.zoom.max || 2)
            await videoTrack.applyConstraints({
              advanced: [{ zoom: targetZoom }],
            })
            appliedHardwareZoom = true
            zoomMethodRef.current = 'hardware'
            setZoomMethod('hardware')
          } catch (e) {
            console.log("Không thể ép zoom phần cứng, chuyển sang fallback phần mềm.")
          }
        }
      }

      // BƯỚC 2: FALLBACK SỬ DỤNG SOFTWARE ZOOM NẾU TRÌNH DUYỆT BỊ CHẶN (Ví dụ iOS Safari cũ)
      if (!appliedHardwareZoom) {
        zoomMethodRef.current = 'software'
        setZoomMethod('software')
      }

      setStatus('running')
      animationFrameRef.current = requestAnimationFrame(scanLoop)
    } catch (err) {
      console.error(err)
      setStatus('error')
      setErrorMsg('Không thể khởi động camera. Vui lòng kiểm tra lại quyền truy cập.')
    }
  }, [handleRawText, stopCamera])

  useEffect(() => {
    if (active) startCamera()
    else stopCamera()

    return () => stopCamera()
  }, [active, startCamera, stopCamera])

  const toggleTorch = async () => {
    if (!localStreamRef.current) return
    const videoTrack = localStreamRef.current.getVideoTracks()[0]
    if (!videoTrack) return
    
    const nextTorchState = !torchOn
    try {
      await videoTrack.applyConstraints({
        advanced: [{ torch: nextTorchState }],
      })
      setTorchOn(nextTorchState)
    } catch (err) {
      showToast('Trình duyệt không hỗ trợ bật flash điều khiển', 'warn')
    }
  }

  return (
    <div className="camera-panel">
      {/* Quan trọng: Thêm overflow: 'hidden' để tránh video scale 2x bị tràn ra ngoài UI */}
      <div className="viewfinder" style={{ overflow: 'hidden', position: 'relative' }}>
        
        {/* Nếu là Software Zoom, dùng CSS transform để phóng to ống kính lên 2x ngay tại tâm */}
        <video 
          ref={videoRef} 
          className="viewfinder-video-host" 
          style={{ 
            width: '100%', 
            height: '100%', 
            objectFit: 'cover',
            transform: zoomMethod === 'software' ? 'scale(2)' : 'none',
            transformOrigin: 'center center',
            transition: 'transform 0.2s ease-in-out'
          }} 
        />
        
        <canvas ref={canvasRef} style={{ display: 'none' }} />

        {/* Khung ngắm ảo định hình khu vực ngắm QR */}
        <div className="viewfinder-frame">
          <span className="corner tl" />
          <span className="corner tr" />
          <span className="corner bl" />
          <span className="corner br" />
          {status === 'running' && <span className="viewfinder-scanline" />}
        </div>

        {status === 'starting' && <div className="viewfinder-overlay">Đang cấu hình ống kính 2x…</div>}
        {status === 'error' && (
          <div className="viewfinder-overlay viewfinder-error">
            {errorMsg}
            <button type="button" className="btn btn-primary btn-small" onClick={startCamera}>
              Thử lại
            </button>
          </div>
        )}
        {toast && <div className={`toast toast-${toast.tone}`}>{toast.message}</div>}
      </div>

      <div className="camera-actions">
        {torchSupported && (
          <button type="button" className="btn btn-ghost" onClick={toggleTorch}>
            {torchOn ? 'Tắt đèn flash' : 'Bật đèn flash'}
          </button>
        )}
      </div>

      <p className="camera-hint">
        Hệ thống đã tự động kích hoạt **Zoom 2x**. Hãy để CCCD cách camera khoảng **1 gang tay (15-20cm)** để hình ảnh sắc nét nhất, tuyệt đối không đưa quá sát.
      </p>
    </div>
  )
}

export default CameraScanner
