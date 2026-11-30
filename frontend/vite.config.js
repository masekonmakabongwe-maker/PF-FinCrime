import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// In development the UI runs on :5173 and proxies /api to the FastAPI backend
// on :8000. In production FastAPI serves the built files from dist/ itself.
export default defineConfig({
    plugins: [react()],
    build: {
        rollupOptions: {
            // React and the router change rarely: in their own file the browser keeps them cached across releases
            output: { manualChunks: { vendor: ['react', 'react-dom', 'react-router-dom'] } },
        },
    },
    server: {
        port: 5173,
        proxy: {
            '/api': { target: process.env.VITE_API_PROXY || 'http://localhost:8000', changeOrigin: true },
            // the CDD workbench dev server (frontend/cdd, `npm run dev -- --port 5174`, served under /cdd-app/)
            '/cdd-app': { target: process.env.VITE_CDD_PROXY || 'http://localhost:5174', changeOrigin: true },
        },
    },
});
