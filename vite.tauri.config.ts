import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { fileURLToPath } from 'node:url'

// Reuse the production UI. Only replace the preload entry with a typed Tauri
// transport; pages and transcript postprocessing stay shared during migration.
export default defineConfig({
  root: 'src/renderer', base: './', plugins: [react(), {
    name: 'luma-tauri-entry',
    transformIndexHtml: { order: 'pre', handler(html) {
      // Electron's HTML CSP blocks ipc://. Tauri injects its own CSP (including
      // the generated script hashes) from tauri.conf.json; avoid two policies.
      return html.replace(/<meta\s+http-equiv="Content-Security-Policy"[\s\S]*?\/>/iu, '')
        .replace('src="./index.ts"', 'src="./tauri-entry.ts"')
        .replace('src="./overlay.ts"', 'src="./tauri-overlay-entry.ts"')
    } }
  }],
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  server: { port: 1420, strictPort: true },
  build: { outDir: '../../out/tauri-renderer', emptyOutDir: true, rollupOptions: { input: {index: fileURLToPath(new URL('./src/renderer/index.html', import.meta.url)), overlay: fileURLToPath(new URL('./src/renderer/overlay.html', import.meta.url))} } }
})
