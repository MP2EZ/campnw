import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  // vite.config.ts stamps these at build time; tests get fixed values.
  define: {
    __APP_VERSION__: JSON.stringify('0.0.0-test'),
    __NATIVE_BUILD__: 'false',
  },
  test: {
    environment: 'jsdom',
    setupFiles: './vitest.setup.ts',
    globals: true,
    coverage: {
      provider: 'v8',
      reporter: ['text', 'text-summary'],
      thresholds: { lines: 40 },
    },
  },
})
