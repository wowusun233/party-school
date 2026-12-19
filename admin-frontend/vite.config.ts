import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { fileURLToPath } from 'node:url'

// Forward preview requests to the configured official service. The standalone
// offline test launcher is the only flow that explicitly activates the loopback API.
const apiTarget = process.env.VITE_LOCAL_EVAL === 'true'
  ? 'http://127.0.0.1:8001'
  : 'https://shuzhi-dx.cn'

export default defineConfig({
  publicDir: 'static',
  plugins: [react()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  server: {
    port: 5173,
    proxy: {
      '/uploads': { target: apiTarget, changeOrigin: true },
      '/api': {
        target: apiTarget,
        changeOrigin: true,
      },
    },
  },
})
