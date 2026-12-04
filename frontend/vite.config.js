import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({
  base: process.env.VITE_BASE_PATH || '/',
  plugins: [react()],
  server: {
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8080',
        changeOrigin: true,
      },
      '/ws': {
        target: 'ws://127.0.0.1:8080',
        ws: true,
        changeOrigin: true,
      },
      '/hotspot-detect.html': 'http://127.0.0.1:8080',
      '/generate_204': 'http://127.0.0.1:8080',
      '/canonical.html': 'http://127.0.0.1:8080',
      '/ncsi.txt': 'http://127.0.0.1:8080',
    },
  },
})
