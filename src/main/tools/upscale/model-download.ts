import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { MODEL_REPOSITORY } from '@shared/tools/upscale/library'
import type { ModelFile, ModelRelease } from './catalog'

const baseURL = MODEL_REPOSITORY + '/resolve/master/'
export type Request = (
  url: string,
  options: { signal: AbortSignal; credentials: 'omit'; cache: 'no-store' }
) => Promise<Response>

async function* download(request: Request, file: string, maximum: number, signal: AbortSignal) {
  const idle = new AbortController()
  const timeout = setTimeout(() => idle.abort(), 45000)
  const combined = AbortSignal.any([signal, idle.signal])
  try {
    const response = await request(baseURL + file, {
      signal: combined,
      credentials: 'omit',
      cache: 'no-store'
    })
    if (!response.ok || !response.body) throw new Error('ModelScope 下载失败，HTTP ' + response.status)
    const reader = response.body.getReader()
    let received = 0
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        timeout.refresh()
        received += value.byteLength
        if (received > maximum) throw new Error('下载文件超过大小上限')
        yield value
      }
    } finally {
      await reader.cancel().catch(() => {})
    }
  } catch (error) {
    signal.throwIfAborted()
    if (idle.signal.aborted) throw new Error('连接 ModelScope 超时，请检查网络后重试')
    if (error instanceof TypeError) throw new Error('连接 ModelScope 失败，请检查网络后重试')
    throw error
  } finally {
    clearTimeout(timeout)
  }
}

export async function fetchCatalog(request: Request, signal: AbortSignal) {
  const chunks: Uint8Array[] = []
  for await (const chunk of download(request, 'catalog.json', 128 * 1024, signal)) chunks.push(chunk)
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown
  } catch {
    throw new Error('无法读取 ModelScope 版本清单')
  }
}

export async function fetchFile(
  request: Request,
  entry: ModelRelease,
  file: ModelFile,
  folder: string,
  signal: AbortSignal,
  onBytes: (bytes: number) => void
) {
  const path = join(folder, file.path)
  const remote = ['models', entry.id, entry.version, file.path].join('/')
  const digest = createHash('sha256')
  let bytes = 0
  async function* stream() {
    for await (const data of download(request, remote, file.bytes, signal)) {
      digest.update(data)
      bytes += data.length
      onBytes(data.length)
      yield data
    }
  }
  await mkdir(dirname(path), { recursive: true })
  await pipeline(stream(), createWriteStream(path, { flags: 'wx' }), { signal })
  if (bytes !== file.bytes || digest.digest('hex') !== file.sha256) {
    throw new Error('模型文件校验失败，请重新下载 ' + file.path)
  }
}
