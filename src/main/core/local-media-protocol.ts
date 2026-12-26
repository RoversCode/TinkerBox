import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { extname, resolve } from 'node:path'
import { Readable } from 'node:stream'
import { protocol, type CustomScheme } from 'electron'
import type { SessionFileAllowlist } from './file-allowlist'

export const LOCAL_MEDIA_SCHEME = 'local-media'

export const LOCAL_MEDIA_CUSTOM_SCHEME: CustomScheme = {
  scheme: LOCAL_MEDIA_SCHEME,
  privileges: {
    standard: true,
    secure: true,
    supportFetchAPI: true,
    corsEnabled: true,
    stream: true
  }
}

const MIME_MAP: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.tif': 'image/tiff',
  '.tiff': 'image/tiff',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
  '.pdf': 'application/pdf',
  '.mp3': 'audio/mpeg',
  '.flac': 'audio/flac',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.m4b': 'audio/mp4',
  '.m4r': 'audio/mp4',
  '.aac': 'audio/aac',
  '.ogg': 'audio/ogg',
  '.oga': 'audio/ogg',
  '.opus': 'audio/ogg; codecs=opus',
  '.aiff': 'audio/aiff',
  '.aif': 'audio/aiff',
  '.weba': 'audio/webm',
  '.webm': 'video/webm',
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mov': 'video/quicktime',
  '.mkv': 'video/x-matroska',
  '.avi': 'video/x-msvideo',
  '.wma': 'audio/x-ms-wma',
  '.ape': 'audio/x-ape',
  '.wv': 'audio/x-wavpack',
  '.mka': 'audio/x-matroska',
  '.caf': 'audio/x-caf'
}

export function registerLocalMediaProtocolHandler(allowlist: SessionFileAllowlist): void {
  const corsHeaders: Record<string, string> = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
    'Access-Control-Allow-Headers': 'Range',
    'Access-Control-Expose-Headers': 'Accept-Ranges, Content-Length, Content-Range'
  }

  protocol.handle(LOCAL_MEDIA_SCHEME, async (request) => {
    if (request.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: corsHeaders
      })
    }

    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response('Method Not Allowed', { status: 405, headers: corsHeaders })
    }

    let rawPath: string | null = null
    try {
      const url = new URL(request.url)
      if (url.hostname !== 'file') {
        return new Response('Bad Request', { status: 400 })
      }
      rawPath = url.searchParams.get('path')
    } catch {
      return new Response('Bad Request', { status: 400 })
    }

    if (!rawPath) {
      return new Response('Missing path', { status: 400 })
    }

    const allowed = await allowlist.isAllowed(rawPath)
    if (!allowed) {
      return new Response('Forbidden', { status: 403 })
    }

    const absPath = resolve(rawPath)
    let fileStat
    try {
      fileStat = await stat(absPath)
    } catch {
      return new Response('Not Found', { status: 404 })
    }

    if (!fileStat.isFile()) {
      return new Response('Not Found', { status: 404 })
    }

    const mime = MIME_MAP[extname(absPath).toLowerCase()] ?? 'application/octet-stream'
    const totalSize = fileStat.size
    const baseHeaders: Record<string, string> = {
      ...corsHeaders,
      'Content-Type': mime,
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'no-store'
    }

    if (request.method === 'HEAD') {
      return new Response(null, {
        status: 200,
        headers: { ...baseHeaders, 'Content-Length': String(totalSize) }
      })
    }

    const rangeHeader = request.headers.get('range')
    if (rangeHeader && totalSize > 0) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim())
      if (!match) {
        return new Response('Range Not Satisfiable', {
          status: 416,
          headers: { 'Content-Range': `bytes */${totalSize}` }
        })
      }

      const start = match[1] ? Number(match[1]) : Math.max(0, totalSize - Number(match[2]))
      const end = match[2] && match[1] ? Math.min(totalSize - 1, Number(match[2])) : totalSize - 1

      if (Number.isNaN(start) || Number.isNaN(end) || start < 0 || start > end || start >= totalSize) {
        return new Response('Range Not Satisfiable', {
          status: 416,
          headers: { 'Content-Range': `bytes */${totalSize}` }
        })
      }

      const chunkSize = end - start + 1
      const stream = createReadStream(absPath, { start, end })
      const webStream = Readable.toWeb(stream) as ReadableStream<Uint8Array>

      return new Response(webStream, {
        status: 206,
        headers: {
          ...baseHeaders,
          'Content-Range': `bytes ${start}-${end}/${totalSize}`,
          'Content-Length': String(chunkSize)
        }
      })
    }

    const stream = createReadStream(absPath)
    const webStream = Readable.toWeb(stream) as ReadableStream<Uint8Array>

    return new Response(webStream, {
      status: 200,
      headers: {
        ...baseHeaders,
        'Content-Length': String(totalSize)
      }
    })
  })
}
