import { defineConfig } from 'vite'

// Own cache folder: the default one is app/node_modules/.vite, which the app's dev server uses.
export default defineConfig({ cacheDir: '.vite', server: { port: 5190, strictPort: true } })
