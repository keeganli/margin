import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  // Main bundles `marked` (ESM-only) for the shared block layout used to migrate old notes.
  main: { build: { externalizeDeps: { exclude: ['marked'] } } },
  preload: {},
  // Full reloads avoid React Refresh's inline bootstrap, which the renderer CSP disallows.
  renderer: { plugins: [react()], server: { hmr: false, host: '127.0.0.1' } },
})
