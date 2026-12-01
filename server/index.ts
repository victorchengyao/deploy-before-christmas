import { networkInterfaces } from 'node:os'
import { resolve } from 'node:path'
import { startServer, type RunningServer } from './app.ts'

// Command-line entry: reads the environment, starts the server, handles signals.

const PROD = process.env.NODE_ENV === 'production'
const PORT = Number(process.env.PORT ?? 3000)

let adminPassword = process.env.ADMIN_PASSWORD?.trim() ?? ''
if (!adminPassword) {
  if (PROD) {
    console.error('ADMIN_PASSWORD is not set. Refusing to start in production without it.')
    process.exit(1)
  }
  adminPassword = 'xmas'
  console.warn('[admin] ADMIN_PASSWORD is not set; using the development passphrase "xmas".')
}

// Last line of defence. During a live show a server that limps on is worth
// more than one that exits, so anything that slipped past the handlers'
// own guards is logged and the process keeps running.
process.on('uncaughtException', (err) => console.error('[fault] uncaught exception, carrying on:', err))
process.on('unhandledRejection', (err) => console.error('[fault] unhandled rejection, carrying on:', err))

let server: RunningServer
try {
  server = await startServer({
    port: PORT,
    dataDir: resolve(process.env.DATA_DIR ?? './data'),
    webDir: resolve(import.meta.dirname, '../dist/web'),
    adminPassword,
    publicUrl: process.env.PUBLIC_URL,
  })
} catch (err) {
  const code = (err as NodeJS.ErrnoException).code
  console.error(
    code === 'EADDRINUSE'
      ? `[server] port ${PORT} is already in use. Stop the other server or set PORT to something else.`
      : `[server] could not start: ${String(err)}`,
  )
  process.exit(1)
}

const lan = Object.values(networkInterfaces())
  .flat()
  .find((n) => n && n.family === 'IPv4' && !n.internal)?.address
console.log(`[server] listening on port ${server.port}`)
console.log(`         phones  http://localhost:${server.port}/` + (lan ? `   (same Wi-Fi: http://${lan}:${server.port}/)` : ''))
console.log(`         screen  http://localhost:${server.port}/screen`)
console.log(`         admin   http://localhost:${server.port}/admin`)
if (server.pages === 0) {
  console.log('         (front end not built yet: use the Vite dev server on :5173, or run "pnpm build")')
}

let stopping = false
function shutdown(signal: string): void {
  if (stopping) return
  stopping = true
  console.log(`[server] ${signal} received, saving state.`)
  // If closing hangs on a stuck connection, leave anyway: the periodic snapshot is at most a second old.
  setTimeout(() => process.exit(0), 3000).unref()
  void server.close().then(() => process.exit(0))
}
process.on('SIGINT', () => shutdown('SIGINT'))
process.on('SIGTERM', () => shutdown('SIGTERM'))
