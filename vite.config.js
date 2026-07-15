import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import basicSsl from '@vitejs/plugin-basic-ssl'

// Camera (getUserMedia) chỉ hoạt động trên "secure context": HTTPS hoặc
// localhost. basicSsl() tự tạo chứng chỉ tự ký để bạn có thể mở dev server
// bằng HTTPS và truy cập từ điện thoại cùng mạng Wi-Fi khi test.
// Khi build/deploy thật (Vercel, Netlify...) sẽ có HTTPS hợp lệ sẵn nên
// không cần plugin này nữa.
export default defineConfig({
  plugins: [react(), basicSsl()],
  server: {
    https: true,
    host: true,
  },
})
