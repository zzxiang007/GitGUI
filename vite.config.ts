import { resolve } from 'node:path'
import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

export default defineConfig({
  root: resolve(__dirname, 'src/renderer'),
  base: './',
  plugins: [
    vue(),
    {
      name: 'strip-noto-extra',
      enforce: 'pre',
      transform(code, id) {
        if (id.includes('noto-sans-sc') && id.endsWith('.css')) {
          return code.replace(/@font-face\s*\{[^}]*noto-sans-sc-extra[^}]*\}/g, '')
        }
      }
    }
  ],
  resolve: {
    alias: {
      '@': resolve(__dirname, 'src/renderer/src'),
      '@shared': resolve(__dirname, 'src/shared')
    }
  },
  server: {
    port: 5173,
    strictPort: true
  },
  build: {
    outDir: resolve(__dirname, 'out/renderer'),
    emptyOutDir: true,
    chunkSizeWarningLimit: 2000
  }
})