import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// In dev, proxy the API so the browser only ever talks to one origin and we need
// no CORS allowance on the backend (a backend that accepts cross-origin requests
// from anywhere is a liability we do not need).
export default defineConfig({
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port: 5174,
    proxy: {
      '/api': { target: process.env.PS_BACKEND_ORIGIN ?? 'http://127.0.0.1:9000', changeOrigin: true },
    },
  },
  build: { outDir: 'dist', sourcemap: true },
})
