import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

export default defineConfig({
  plugins: [vue()],
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8000', // 显式 IPv4,避免 localhost 解析到 ::1 而 uvicorn 仅绑 127.0.0.1
        changeOrigin: true,
        credentials: 'include',
        agent: false, // 每请求新建连接:uvicorn keep-alive 超时(默认 5s)后复用旧连接会导致请求永久挂起
      },
    },
  },
})
