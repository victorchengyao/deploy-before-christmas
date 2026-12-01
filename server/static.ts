import type { IncomingMessage, ServerResponse } from 'node:http'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { extname, join, relative, sep } from 'node:path'
import { brotliCompressSync, constants, gzipSync } from 'node:zlib'

/**
 * Serves the built front end from memory.
 *
 * The whole site is a few hundred kilobytes, so every file is read and
 * compressed once at start-up. Requests never touch the disk, and phones on
 * roaming data get the smallest encoding they accept.
 */

interface Asset {
  type: string
  cache: string
  raw: Buffer
  gzip?: Buffer
  br?: Buffer
}

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
  '.woff2': 'font/woff2',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
}

const COMPRESSIBLE = new Set(['.html', '.js', '.css', '.json', '.svg', '.txt'])

/** Pretty paths for the three pages. */
const PAGES: Record<string, string> = {
  '/': '/index.html',
  '/screen': '/screen.html',
  '/screen/': '/screen.html',
  '/admin': '/admin.html',
  '/admin/': '/admin.html',
}

export class StaticSite {
  private readonly assets = new Map<string, Asset>()

  constructor(dir: string) {
    if (!existsSync(dir)) return
    for (const file of walk(dir)) {
      const ext = extname(file).toLowerCase()
      const raw = readFileSync(file)
      const url = '/' + relative(dir, file).split(sep).join('/')
      const asset: Asset = {
        type: TYPES[ext] ?? 'application/octet-stream',
        // Vite puts a content hash in every file name under /assets, so those never change.
        cache: url.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
        raw,
      }
      if (COMPRESSIBLE.has(ext) && raw.length > 512) {
        asset.gzip = gzipSync(raw, { level: 9 })
        asset.br = brotliCompressSync(raw, {
          params: { [constants.BROTLI_PARAM_QUALITY]: 11, [constants.BROTLI_PARAM_SIZE_HINT]: raw.length },
        })
      }
      this.assets.set(url, asset)
    }
  }

  get size(): number {
    return this.assets.size
  }

  /** Answers the request if it is for a known file. Returns false otherwise. */
  serve(req: IncomingMessage, res: ServerResponse): boolean {
    if (req.method !== 'GET' && req.method !== 'HEAD') return false
    let path: string
    try {
      path = decodeURIComponent((req.url ?? '/').split('?')[0]!)
    } catch {
      return false
    }
    const asset = this.assets.get(PAGES[path] ?? path)
    if (!asset) return false

    const accepts = String(req.headers['accept-encoding'] ?? '')
    let body = asset.raw
    const headers: Record<string, string | number> = {
      'Content-Type': asset.type,
      'Cache-Control': asset.cache,
      'X-Content-Type-Options': 'nosniff',
    }
    if (asset.br && /\bbr\b/.test(accepts)) {
      body = asset.br
      headers['Content-Encoding'] = 'br'
    } else if (asset.gzip && /\bgzip\b/.test(accepts)) {
      body = asset.gzip
      headers['Content-Encoding'] = 'gzip'
    }
    if (asset.gzip) headers['Vary'] = 'Accept-Encoding'
    headers['Content-Length'] = body.length
    res.writeHead(200, headers)
    res.end(req.method === 'HEAD' ? undefined : body)
    return true
  }
}

function* walk(dir: string): Generator<string> {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) yield* walk(full)
    else yield full
  }
}
