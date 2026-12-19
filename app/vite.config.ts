import { svelte } from '@sveltejs/vite-plugin-svelte'
import { defineConfig } from 'vite'

// Tauri expects a fixed dev port and must not watch the Rust sources.
// puppet.html is the avatar window, a second page of the same app.
export default defineConfig({
  plugins: [svelte()],
  clearScreen: false,
  server: { port: 1420, strictPort: true, watch: { ignored: ['**/src-tauri/**'] } },
  // The 3D view's chunk (three.js, three-vrm: ~770 kB, ~190 kB gzip) is loaded only when a 3D character is shown.
  build: { rollupOptions: { input: { main: 'index.html', puppet: 'puppet.html' } }, chunkSizeWarningLimit: 800 },
})
