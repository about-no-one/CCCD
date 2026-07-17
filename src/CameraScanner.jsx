import { useCallback, useEffect, useRef, useState } from 'react'
import jsQR from 'jsqr'
import { parseCCCDText } from './lib/parseCCCD'
import { playBeep } from './lib/beep'

const DUPLICATE_COOLDOWN_MS = 2500

function CameraScanner({ active, onDetect }) {
  const videoRef = useRef(null)
  const canvasRef = useRef(null) // Canvas ẩn dùng để xử lý thuật toán pixel
  const localStreamRef = useRef(null)
  const animationFrameRef = useRef(null)
  const lastScanTimeRef = useRef(0)
  const lastCodeRef = useRef({ text: '', time: 0 })
  const toastTimerRef = useRef(null)

  const [status, setStatus] = useState('idle')
  const [errorMsg, setErrorMsg] = useState('')
  const [toast, setToast] = useState(null)
  const [torchOn, setTorchOn] = useState(false)
  const [torchSupported, setTorchSupported] = useState(false)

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

  // Vòng lặp xử lý video và quét mã QR
  const scanLoop = () => {
    const video = videoRef.current
    const canvas = canvasRef.current
    if (!video || !canvas || video.readyState !== video.HAVE_CURRENT_DATA) {
      animationFrameRef.current = requestAnimationFrame(scanLoop)
      return
    }

    const now = Date.now()
    // Giới hạn tần suất ~10 FPS (100ms/lần) giúp iPhone không bị nghẽn main-thread, camera tự do lấy nét
    if (now - lastScanTimeRef.current >= 100) {
      lastScanTimeRef.current = now

      const ctx = canvas.getContext('2d', { willReadFrequently: true })
      const videoWidth = video.videoWidth
      const videoHeight = video.videoHeight

      // 1. CẮT VÙNG TRUNG TÂM (Lấy 75% theo cạnh ngắn nhất)
      // Giúp giữ nguyên độ sắc nét gốc 1:1 của camera, giảm diện tích tính toán thừa
      const boxSize = Math.floor(Math.min(videoWidth, videoHeight) * 0.75)
      const sx = (videoWidth - boxSize) / 2
      const sy = (videoHeight - boxSize) / 2

      canvas.width = boxSize
      canvas.height = boxSize

      // Vẽ trích xuất vùng trung tâm camera vào canvas ẩn
      ctx.drawImage(video, sx, sy, boxSize, boxSize, 0, 0, boxSize, boxSize)
      
      try {
        const imageData = ctx.getImageData(0, 0, boxSize, boxSize)
        const data = imageData.data

        // 2. BỘ LỌC XỬ LÝ ẢNH MỜ / BẠC MÀU (Grayscale + High Contrast Thresholding)
        for (let i = 0; i < data.length; i += 4) {
          // Chuyển ảnh màu sang ảnh xám (Chuẩn BT.709)
          const gray = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]
          
          // Nhị phân hóa cứng (Binarization): Ép pixel xám mờ thành Đen tuyền hoặc Trắng tinh.
          // Ngưỡng 120-130 tối ưu nhất cho các nét QR bạc màu trên nền nhựa CCCD.
          const binaryColor = gray > 128 ? 255 : 0

          data[i]     = binaryColor // Red
          data[i + 1] = binaryColor // Green
          data[i + 2] = binaryColor // Blue
          // data[i + 3] (Alpha) giữ nguyên
        }

        // 3. ĐIỀU HƯỚNG MẢNG PIXEL ĐÃ LÀM NÉT VÀO JSQR
        const code = jsQR(data, imageData.width, imageData.height, {
          inversionAttempts: 'dontInvert', // Bắt buộc: Tắt tính năng đảo màu để giảm 50% tải tính toán
        })

        if (code && code.data) {
          handleRawText(code.data)
        }
      } catch (e) {
        console.error("Lỗi xử lý luồng ảnh quét:", e)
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
    setTorchOn(false)
    setTorchSupported(false)
    setStatus('idle')
  }, [])

  const startCamera = useCallback(async () => {
    stopCamera()
    setStatus('starting')
    setErrorMsg('')

    // Cấu hình tối ưu cho camera sau điện thoại
    const constraints = {
      audio: false,
      video: {
        facingMode: { ideal: 'environment' },
        width: { ideal: 1280 }, // Điểm ngọt 720p sắc nét, tránh tự động kích hoạt lens góc siêu rộng gây mờ cận cảnh
        height: { ideal: 720 },
      },
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia(constraints)
      localStreamRef.current = stream

      if (videoRef.current) {
        videoRef.current.srcObject = stream
        // Các thuộc tính bắt buộc giúp Safari iOS không tự động mở video toàn màn hình
        videoRef.current.setAttribute('playsinline', 'true')
        videoRef.current.setAttribute('muted', 'true')
        await videoRef.current.play()
      }

      // Kiểm tra thiết bị có hỗ trợ bật đèn Flash không
      const videoTrack = stream.getVideoTracks()[0]
      if (videoTrack && typeof videoTrack.getCapabilities === 'function') {
        const capabilities = videoTrack.getCapabilities()
        setTorchSupported(Boolean(capabilities.torch))
      }

      setStatus('running')
      animationFrameRef.current = requestAnimationFrame(scanLoop)
    } catch (err) {
      console.error(err)
      setStatus('error')
      setErrorMsg('Không thể khởi động camera. Vui lòng kiểm tra quyền truy cập.')
    }
  }, [handleRawText, stopCamera])

  useEffect(() => {
    if (active) {
      startCamera()
    } else {
      stopCamera()
    }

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
      <div className="viewfinder">
        {/* Luồng camera hiển thị trực tiếp bằng thẻ video html5 chuẩn */}
        <video 
          ref={videoRef} 
          className="viewfinder-video-host" 
          style={{ width: '100%', height: '100%', objectFit: 'cover' }} 
        />
        
        {/* Canvas ngầm xử lý nhị phân dữ liệu */}
        <canvas ref={canvasRef} style={{ display: 'none' }} />

        {/* Khung ngắm ảo định hình khu vực Center Crop cho người dùng */}
        <div className="viewfinder-frame">
          <span className="corner tl" />
          <span className="corner tr" />
          <span className="corner bl" />
          <span className="corner br" />
          {status === 'running' && <span className="viewfinder-scanline" />}
        </div>

        {status === 'starting' && <div className="viewfinder-overlay">Đang kết nối camera…</div>}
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
        Đặt mã QR mặt sau CCCD vào **chính giữa khung vuông**. Giữ khoảng cách tầm 15-20cm để camera tự động lấy nét ổn định, tránh đưa quá sát gây mờ ảnh.
      </p>
    </div>
  )
}

export default CameraScanner
