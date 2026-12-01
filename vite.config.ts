import { defineConfig } from 'vite'
import { resolve } from 'node:path'

const root = resolve(import.meta.dirname, 'web')

// `pnpm dev` talks to the show server on port 3000. Set BACKEND (and DEV_PORT) to
// work against a second copy without disturbing a rehearsal on the first.
const backend = process.env.BACKEND ?? 'http://localhost:3000'

export default defineConfig({
  root,
  // Vite's default target is iOS 16.4+. The audience has phones up to five
  // years old, so the floor is lowered explicitly.
  build: {
    target: ['es2019', 'chrome80', 'safari14', 'ios14'],
    outDir: resolve(import.meta.dirname, 'dist/web'),
    emptyOutDir: true,
    rollupOptions: {
      input: {
        index: resolve(root, 'index.html'),
        screen: resolve(root, 'screen.html'),
        admin: resolve(root, 'admin.html'),
      },
    },
  },
  oxc: {
    jsx: { runtime: 'automatic', importSource: 'preact' },
  },
  server: {
    host: true,
    port: Number(process.env.DEV_PORT ?? 5173),
    proxy: {
      '/socket.io': { target: backend, ws: true },
      '/healthz': { target: backend },
    },
  },
})
