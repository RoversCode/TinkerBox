import { createDecipheriv } from 'node:crypto'
import { open, stat } from 'node:fs/promises'
import type { AudioTags } from '@shared/tools/audio-process/manifest'
import { bytesEqualAt, runStreamingDecrypt } from './stream-utils'
import type { DecryptToFileOptions, DecryptToFileResult, EncryptedProbeResult } from './types'

const NCM_MAGIC = [0x43, 0x54, 0x45, 0x4e, 0x46, 0x44, 0x41, 0x4d] as const // "CTENFDAM"
const NCM_CORE_KEY = Buffer.from([
  0x68, 0x7a, 0x48, 0x52, 0x41, 0x6d, 0x73, 0x6f, 0x35, 0x6b, 0x49, 0x6e, 0x62, 0x61, 0x78, 0x57
])
const NCM_META_KEY = Buffer.from([
  0x23, 0x31, 0x34, 0x6c, 0x6a, 0x6b, 0x5f, 0x21, 0x5c, 0x5d, 0x26, 0x30, 0x55, 0x3c, 0x27, 0x28
])

interface NcmRawMeta {
  musicName?: string
  artist?: string | Array<string | Array<string | number>>
  album?: string
  format?: string
  bitrate?: number
  duration?: number
  mainMusic?: NcmRawMeta
}

export interface ParsedNcmHeader {
  keyStream: Uint8Array
  audioOffset: number
  formatHint?: string
  tags?: AudioTags
  cover?: Uint8Array
  durationSec?: number
  bitrateKbps?: number
}

function decryptAes128Ecb(ciphertext: Buffer, key: Buffer): Buffer {
  const decipher = createDecipheriv('aes-128-ecb', key, null)
  decipher.setAutoPadding(true)
  return Buffer.concat([decipher.update(ciphertext), decipher.final()])
}

export function buildNcmKeyStream(coreKeyData: Uint8Array): Uint8Array {
  if (coreKeyData.length === 0) {
    throw new Error('NCM 核心密钥为空')
  }
  const box = new Uint8Array(256)
  for (let i = 0; i < 256; i++) {
    box[i] = i
  }

  let c = 0
  let keyOffset = 0
  for (let i = 0; i < 256; i++) {
    const swap = box[i]
    c = (swap + c + coreKeyData[keyOffset]) & 0xff
    keyOffset++
    if (keyOffset >= coreKeyData.length) {
      keyOffset = 0
    }
    box[i] = box[c]
    box[c] = swap
  }

  // NCM's PRGA only depends on (idx + 1) & 0xff, so we precompute the 256-byte cyclic keystream.
  const stream = new Uint8Array(256)
  for (let i = 0; i < 256; i++) {
    const j = (i + 1) & 0xff
    const sj = box[j]
    const sk = box[(j + sj) & 0xff]
    stream[i] = box[(sj + sk) & 0xff]
  }
  return stream
}

function extractNcmTags(rawMeta: NcmRawMeta): {
  tags?: AudioTags
  formatHint?: string
  durationSec?: number
  bitrateKbps?: number
} {
  const target = rawMeta.mainMusic ?? rawMeta
  const artists: string[] = []
  if (typeof target.artist === 'string' && target.artist.trim()) {
    artists.push(target.artist.trim())
  } else if (Array.isArray(target.artist)) {
    for (const entry of target.artist) {
      if (typeof entry === 'string' && entry.trim()) {
        artists.push(entry.trim())
      } else if (Array.isArray(entry) && typeof entry[0] === 'string' && entry[0].trim()) {
        artists.push(entry[0].trim())
      }
    }
  }

  const tags: AudioTags = {}
  if (typeof target.musicName === 'string' && target.musicName.trim()) {
    tags.title = target.musicName.trim()
  }
  if (artists.length > 0) {
    tags.artist = artists.join(' / ')
  }
  if (typeof target.album === 'string' && target.album.trim()) {
    tags.album = target.album.trim()
  }

  const hasTags = Boolean(tags.title || tags.artist || tags.album)
  const formatHint =
    typeof target.format === 'string' && target.format.trim()
      ? target.format.trim().toLowerCase()
      : undefined
  const durationSec =
    typeof target.duration === 'number' && Number.isFinite(target.duration) && target.duration > 0
      ? target.duration / 1000
      : undefined
  const bitrateKbps =
    typeof target.bitrate === 'number' && Number.isFinite(target.bitrate) && target.bitrate > 0
      ? Math.round(target.bitrate / 1000)
      : undefined

  return {
    tags: hasTags ? tags : undefined,
    formatHint,
    durationSec,
    bitrateKbps
  }
}

async function readExact(
  fh: Awaited<ReturnType<typeof open>>,
  length: number,
  position: number
): Promise<Buffer> {
  if (length < 0 || length > 64 * 1024 * 1024) {
    throw new Error(`NCM 头部块大小异常（${length} 字节）`)
  }
  const buf = Buffer.alloc(length)
  if (length === 0) return buf
  const { bytesRead } = await fh.read(buf, 0, length, position)
  if (bytesRead < length) {
    throw new Error('NCM 文件头部不完整或已截断')
  }
  return buf
}

export async function parseNcmHeader(inputPath: string): Promise<ParsedNcmHeader> {
  const fileInfo = await stat(inputPath)
  if (fileInfo.size < 32) {
    throw new Error('无效的 NCM 文件（体积过小）')
  }

  const fh = await open(inputPath, 'r')
  try {
    const magic = await readExact(fh, 10, 0)
    if (!bytesEqualAt(magic, 0, NCM_MAGIC)) {
      throw new Error('不是有效的网易云 .ncm 文件（文件头不匹配 CTENFDAM）')
    }

    let pos = 10

    // 1. Key data block
    const keyLenBuf = await readExact(fh, 4, pos)
    pos += 4
    const keyLen = keyLenBuf.readUInt32LE(0)
    if (keyLen === 0 || keyLen > 4096) {
      throw new Error('NCM 密钥块长度无效')
    }
    const rawKey = await readExact(fh, keyLen, pos)
    pos += keyLen
    for (let i = 0; i < rawKey.length; i++) {
      rawKey[i] ^= 0x64
    }
    const decryptedKey = decryptAes128Ecb(rawKey, NCM_CORE_KEY)
    // Prefix is "neteasecloudmusic" (17 bytes)
    if (decryptedKey.length <= 17) {
      throw new Error('NCM 核心密钥解密失败')
    }
    const keyStream = buildNcmKeyStream(decryptedKey.subarray(17))

    // 2. Metadata JSON block (optional, length may be 0)
    const metaLenBuf = await readExact(fh, 4, pos)
    pos += 4
    const metaLen = metaLenBuf.readUInt32LE(0)
    let tags: AudioTags | undefined
    let formatHint: string | undefined
    let durationSec: number | undefined
    let bitrateKbps: number | undefined

    if (metaLen > 0) {
      const rawMeta = await readExact(fh, metaLen, pos)
      pos += metaLen
      if (rawMeta.length > 22) {
        for (let i = 0; i < rawMeta.length; i++) {
          rawMeta[i] ^= 0x63
        }
        try {
          // Strip leading "163 key(Don't modify):" (22 bytes)
          const b64Text = rawMeta.subarray(22).toString('utf8')
          const metaCipher = Buffer.from(b64Text, 'base64')
          const metaPlain = decryptAes128Ecb(metaCipher, NCM_META_KEY).toString('utf8')
          const sep = metaPlain.indexOf(':')
          if (sep !== -1) {
            const parsed = JSON.parse(metaPlain.slice(sep + 1)) as NcmRawMeta
            const extracted = extractNcmTags(parsed)
            tags = extracted.tags
            formatHint = extracted.formatHint
            durationSec = extracted.durationSec
            bitrateKbps = extracted.bitrateKbps
          }
        } catch {
          // Non-fatal: corrupt metadata must not prevent audio decryption
        }
      }
    }

    // 3. CRC32 (4 bytes) + 1 byte gap = 5 bytes
    pos += 5

    // 4. Cover frame length + actual image length (handles both 2.x and 3.x padded frames)
    const frameAndCoverLen = await readExact(fh, 8, pos)
    const coverFrameLen = frameAndCoverLen.readUInt32LE(0)
    const coverLen = frameAndCoverLen.readUInt32LE(4)
    const coverDataStart = pos + 8

    let cover: Uint8Array | undefined
    if (coverLen > 0 && coverDataStart + coverLen <= fileInfo.size) {
      const coverBuf = await readExact(fh, coverLen, coverDataStart)
      cover = coverBuf
    }

    // 3.x clients may set coverLen=0 while allocating ~7.6KB in coverFrameLen; always advance by max(coverFrameLen, coverLen)
    const effectiveFrameLen = Math.max(coverFrameLen, coverLen)
    const audioOffset = coverDataStart + effectiveFrameLen
    if (audioOffset >= fileInfo.size) {
      throw new Error('NCM 音频数据区偏移超出文件末尾，文件可能已损坏')
    }

    return {
      keyStream,
      audioOffset,
      formatHint,
      tags,
      cover,
      durationSec,
      bitrateKbps
    }
  } finally {
    await fh.close()
  }
}

export async function probeNcmFile(inputPath: string): Promise<EncryptedProbeResult> {
  try {
    const parsed = await parseNcmHeader(inputPath)
    return {
      isEncrypted: true,
      platform: 'netease-ncm',
      platformLabel: '网易云 NCM',
      unlockability: 'ready',
      detectedContainer: parsed.formatHint,
      durationSec: parsed.durationSec,
      bitrateKbps: parsed.bitrateKbps,
      tags: parsed.tags,
      cover: parsed.cover
    }
  } catch (err) {
    return {
      isEncrypted: true,
      platform: 'netease-ncm',
      platformLabel: '网易云 NCM',
      unlockability: 'unsupported-drm',
      unlockHint: err instanceof Error ? err.message : '无法解析 .ncm 文件头'
    }
  }
}

export async function decryptNcmToFile(opts: DecryptToFileOptions): Promise<DecryptToFileResult> {
  const parsed = await parseNcmHeader(opts.inputPath)
  const { keyStream } = parsed

  const sniffed = await runStreamingDecrypt({
    inputPath: opts.inputPath,
    outputPath: opts.outputPath,
    startOffset: parsed.audioOffset,
    fallbackExt: parsed.formatHint,
    signal: opts.signal,
    onProgress: opts.onProgress,
    transformChunk(chunk, payloadOffset) {
      for (let i = 0; i < chunk.length; i++) {
        chunk[i] ^= keyStream[(payloadOffset + i) & 0xff]
      }
      return chunk
    }
  })

  return {
    platform: 'netease-ncm',
    platformLabel: '网易云 NCM',
    sniffed,
    tags: parsed.tags,
    cover: parsed.cover,
    durationSec: parsed.durationSec,
    bitrateKbps: parsed.bitrateKbps
  }
}
