import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

// Relative base: the app is served from https://<user>.github.io/<repo>/ and, in development, by `profcost serve`.
// `npm run dev` proxies the data routes to the backend on :8000.
const backend = 'http://localhost:8000'
export default defineConfig({
  base: './',
  plugins: [react()],
  server: {
    proxy: Object.fromEntries(['/wh', '/ah', '/tracker', '/market', '/bnet'].map((p) => [p, backend])),
  },
  build: { sourcemap: true },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts', 'src/**/*.test.tsx'],
    testTimeout: 120_000,
  },
})
