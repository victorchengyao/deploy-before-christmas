// Runs the server (with reload on change) and the Vite dev server together.
import { spawn } from 'node:child_process'

const run = (name, cmd, args) => {
  const child = spawn(cmd, args, { stdio: 'inherit', env: process.env })
  child.on('exit', (code) => {
    console.log(`[dev] ${name} exited (${code ?? 'signal'})`)
    stop()
  })
  return child
}

const children = [
  run('server', process.execPath, ['--watch', '--env-file-if-exists=.env', 'server/index.ts']),
  run('web', process.execPath, ['node_modules/vite/bin/vite.js']),
]

let stopping = false
function stop() {
  if (stopping) return
  stopping = true
  for (const child of children) child.kill('SIGTERM')
  setTimeout(() => process.exit(0), 300)
}

process.on('SIGINT', stop)
process.on('SIGTERM', stop)
