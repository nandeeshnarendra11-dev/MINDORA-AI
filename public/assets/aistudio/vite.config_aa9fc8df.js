import { defineConfig } from 'vite';

// During development, any request to /api is forwarded to the FastAPI server,
// so the browser never hits CORS problems. See README.md, "Connecting FastAPI".
export default defineConfig({
  server: {
    port: 5173,
    open: true,
    proxy: {
      '/api': { target: 'http://127.0.0.1:8000', changeOrigin: true },
    },
  },
  // pdf.js (used to read uploaded PDFs) needs a modern build target.
  build: { target: 'esnext' },
  optimizeDeps: { exclude: ['pdfjs-dist'], esbuildOptions: { target: 'esnext' } },
});
