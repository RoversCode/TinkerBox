import { readFile, stat } from 'node:fs/promises'
import { extname, resolve, sep } from 'node:path'
import { protocol, type CustomScheme } from 'electron'

export const WORKBENCH_APP_SCHEME = 'workbench-app'
export const WORKBENCH_APP_ORIGIN = `${WORKBENCH_APP_SCHEME}://app`

export const APP_CUSTOM_SCHEME: CustomScheme = {
  scheme: WORKBENCH_APP_SCHEME,
  privileges: {
    standard: true,
    secure: true,
    supportFetchAPI: true,
    corsEnabled: true,
    stream: true
  }
}

const APP_MIME_MAP: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.bcmap': 'application/octet-stream',
  '.pfb': 'application/octet-stream',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2'
}

/**
 * Serves the packaged renderer bundle over `workbench-app://app/...` so the document
 * runs in a real, secure, non-opaque origin (instead of `file://` origin "null").
 * This ensures PDF.js ES-module Web Workers, CMaps, standard fonts, and WASM decoders
 * all execute off-thread with deterministic MIME types across macOS and Windows.
 */
export function registerAppProtocolHandler(rendererDistDir: string): void {
  const rootDir = resolve(rendererDistDir)

  protocol.handle(WORKBENCH_APP_SCHEME, async (request) => {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response('Method Not Allowed', { status: 405 })
    }

    let pathname: string
    try {
      const url = new URL(request.url)
      if (url.hostname !== 'app') {
        return new Response('Bad Request', { status: 400 })
      }
      pathname = decodeURIComponent(url.pathname)
    } catch {
      return new Response('Bad Request', { status: 400 })
    }

    const relativePath = pathname === '/' || pathname === '' ? 'index.html' : pathname.replace(/^\/+/, '')
    const targetPath = resolve(rootDir, relativePath)

    if (targetPath !== rootDir && !targetPath.startsWith(rootDir + sep)) {
      return new Response('Forbidden', { status: 403 })
    }

    let info
    try {
      info = await stat(targetPath)
    } catch {
      return new Response('Not Found', { status: 404 })
    }

    if (!info.isFile()) {
      return new Response('Not Found', { status: 404 })
    }

    const mime = APP_MIME_MAP[extname(targetPath).toLowerCase()] ?? 'application/octet-stream'
    const headers: Record<string, string> = {
      'Content-Type': mime,
      'Content-Length': String(info.size),
      'Cache-Control': 'no-cache'
    }

    if (request.method === 'HEAD') {
      return new Response(null, { status: 200, headers })
    }

    const bytes = await readFile(targetPath)
    return new Response(new Uint8Array(bytes), { status: 200, headers })
  })
}
