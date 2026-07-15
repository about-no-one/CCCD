// Phát một tiếng "bíp" ngắn để phản hồi khi quét thành công — giống cảm
// giác quét mã QR thanh toán ngân hàng. Không phụ thuộc file âm thanh nào.

let sharedContext

export function playBeep() {
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext
    if (!Ctx) return
    sharedContext = sharedContext || new Ctx()
    const ctx = sharedContext
    const osc = ctx.createOscillator()
    const gain = ctx.createGain()

    osc.type = 'sine'
    osc.frequency.value = 880
    gain.gain.setValueAtTime(0.0001, ctx.currentTime)
    gain.gain.exponentialRampToValueAtTime(0.2, ctx.currentTime + 0.01)
    gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.15)

    osc.connect(gain)
    gain.connect(ctx.destination)
    osc.start()
    osc.stop(ctx.currentTime + 0.16)
  } catch {
    // Âm thanh chỉ là phản hồi phụ trợ — bỏ qua nếu trình duyệt chặn AudioContext.
  }
}
