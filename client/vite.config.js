import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

// Test-runner configuration. The implementer may extend this file with dev
// server settings (e.g. an /api proxy); the `test` block is what Vitest uses.
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: process.env.VITE_API_PROXY_TARGET || 'http://localhost:3001',
        changeOrigin: true,
      },
    },
  },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./src/setupTests.js'],
    include: ['src/**/*.test.{js,jsx}'],
  },
});
