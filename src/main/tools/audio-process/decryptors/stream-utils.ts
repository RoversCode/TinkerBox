import { createReadStream, createWriteStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { sniffAudioContainer, type SniffedAudioContainer } from '../sniffer'

export interface StreamDecryptRunOptions {
  inputPath: string
  outputPath: string
  startOffset?: number
  endOffset?: number // exclusive byte offset in input file
  fallbackExt?: string
  signal?: AbortSignal
  onProgress?: (fraction: number) => void
  /**
   * Transforms `chunk` in-place (or returns a transformed Buffer/Uint8Array) given the
   * 0-based byte offset within the encrypted audio payload (i.e. relative to `startOffset`).
   */
  transformChunk: (chunk: Buffer, payloadOffset: number) => Buffer | Uint8Array
}

export async function runStreamingDecrypt(
  opts: StreamDecryptRunOptions
): Promise<SniffedAudioContainer> {
  if (opts.signal?.aborted) {
    throw new Error('任务已取消')
  }

  const fileInfo = await stat(opts.inputPath)
  const start = Math.max(0, opts.startOffset ?? 0)
  const exclusiveEnd =
    opts.endOffset !== undefined ? Math.min(fileInfo.size, opts.endOffset) : fileInfo.size
  const totalBytes = Math.max(0, exclusiveEnd - start)

  if (totalBytes <= 0) {
    throw new Error('音频数据区为空或文件已损坏')
  }

  let payloadOffset = 0
  const sniffBuf = Buffer.alloc(512)
  let sniffFilled = 0

  const readStream = createReadStream(opts.inputPath, {
    start,
    end: exclusiveEnd - 1,
    highWaterMark: 64 * 1024
  })

  const writeStream = createWriteStream(opts.outputPath)

  const decryptTransform = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      if (opts.signal?.aborted) {
        callback(new Error('任务已取消'))
        return
      }
      try {
        // Copy chunk before mutating in case Node reuses pooled slab buffers
        const working = Buffer.from(chunk)
        const transformed = opts.transformChunk(working, payloadOffset)
        const outBuf = Buffer.isBuffer(transformed) ? transformed : Buffer.from(transformed)

        if (sniffFilled < sniffBuf.length) {
          const copyLen = Math.min(outBuf.length, sniffBuf.length - sniffFilled)
          outBuf.copy(sniffBuf, sniffFilled, 0, copyLen)
          sniffFilled += copyLen
        }

        payloadOffset += chunk.length
        if (opts.onProgress && totalBytes > 0) {
          opts.onProgress(Math.min(1, payloadOffset / totalBytes))
        }
        callback(null, outBuf)
      } catch (err) {
        callback(err instanceof Error ? err : new Error(String(err)))
      }
    }
  })

  await pipeline(readStream, decryptTransform, writeStream, {
    signal: opts.signal
  })

  return sniffAudioContainer(sniffBuf.subarray(0, sniffFilled), opts.fallbackExt)
}

export function bytesEqualAt(buf: Uint8Array, offset: number, expected: readonly number[]): boolean {
  if (buf.length < offset + expected.length) return false
  for (let i = 0; i < expected.length; i++) {
    if (buf[offset + i] !== expected[i]) return false
  }
  return true
}
