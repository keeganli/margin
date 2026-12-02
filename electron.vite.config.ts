import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'
import { viteStaticCopy } from 'vite-plugin-static-copy'
import { resolve } from 'node:path'
import { normalizePath } from 'vite'

export default defineConfig({
  // Main bundles `marked` (ESM-only) for the shared block layout used to migrate old notes.
  main: { build: { externalizeDeps: { exclude: ['marked'] } } },
  preload: {},
  // Full reloads avoid React Refresh's inline bootstrap, which the renderer CSP disallows.
  renderer: {
    plugins: [react(), viteStaticCopy({
      targets: ['cmaps', 'iccs', 'standard_fonts', 'wasm', 'LICENSE'].map((asset) => ({ src: normalizePath(resolve('node_modules/pdfjs-dist', asset)), dest: 'pdfjs' })),
    })],
    server: { hmr: false, host: '127.0.0.1' },
  },
})
