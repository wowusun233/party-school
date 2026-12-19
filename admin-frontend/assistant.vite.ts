import { defineConfig } from 'vite'
import base from './vite.config'

// The assistant demo must never forward a missed mock route to the live service.
export default defineConfig({
  ...base,
  server: {
    host: '127.0.0.1',
    port: 5189,
    strictPort: true,
    open: '/assistant.html',
    proxy: {},
  },
})
