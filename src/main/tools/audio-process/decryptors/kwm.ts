import { open } from 'node:fs/promises'
import { sniffAudioContainer } from '../sniffer'
import { createQmcCipherFromEKey, lookupExternalEKey } from './qmc'
import { bytesEqualAt, runStreamingDecrypt } from './stream-utils'
import type { DecryptToFileOptions, DecryptToFileResult, EncryptedProbeResult } from './types'

const KWM_MAGIC_1 = [
  0x79, 0x65, 0x65, 0x6c, 0x69, 0x6f, 0x6e, 0x2d, 0x6b, 0x75, 0x77, 0x6f, 0x2d, 0x74, 0x6d, 0x65
] as const // "yeelion-kuwo-tme"
const KWM_MAGIC_2 = [
  0x79, 0x65, 0x65, 0x6c, 0x69, 0x6f, 0x6e, 0x2d, 0x6b, 0x75, 0x77, 0x6f, 0x00, 0x00, 0x00, 0x00
] as const // "yeelion-kuwo\0\0\0\0"

const KWM_PREDEFINED_KEY = 'MoOtOiTvINGwd2E6n0E1i7L5t2IoOoNk'
const KWM_HEADER_SIZE = 0x400

function createKwmMask(keyBytes: Buffer): Uint8Array {
  const keyNum = keyBytes.readBigUInt64LE(0)
  let keyStr = keyNum.toString()
  if (keyStr.length > 32) {
    keyStr = keyStr.slice(0, 32)
  } else if (keyStr.length < 32) {
    keyStr = keyStr.padEnd(32, keyStr)
  }
  const mask = new Uint8Array(32)
  for (let i = 0; i < 32; i++) {
    mask[i] = KWM_PREDEFINED_KEY.charCodeAt(i) ^ keyStr.charCodeAt(i)
  }
  return mask
}

export interface ParsedKwmHeader {
  isLegacyKwm: boolean
  isRawAac: boolean
  version: number
  mask?: Uint8Array
  detectedFormatHint?: string
  bitrateKbps?: number
}

function parseKwmBitrateAndExt(buf: Buffer): { bitrateKbps?: number; extHint?: string } {
  const raw = buf.toString('ascii').replace(/\0+$/g, '').trim()
  const match = /^(\d+)([a-zA-Z0-9]+)$/.exec(raw)
  if (!match) return {}
  const br = Number(match[1])
  return {
    bitrateKbps: Number.isFinite(br) && br > 0 ? br : undefined,
    extHint: match[2].toLowerCase()
  }
}

export async function inspectKwmHeader(inputPath: string): Promise<ParsedKwmHeader> {
  const fh = await open(inputPath, 'r')
  try {
    const hdr = Buffer.alloc(0x40)
    const { bytesRead } = await fh.read(hdr, 0, 0x40, 0)
    const hasMagic = bytesEqualAt(hdr, 0, KWM_MAGIC_1) || bytesEqualAt(hdr, 0, KWM_MAGIC_2)
    if (!hasMagic) {
      const sniffed = sniffAudioContainer(hdr.subarray(0, bytesRead))
      return {
        isLegacyKwm: false,
        isRawAac: sniffed.container === 'aac',
        version: 0
      }
    }

    const version = bytesRead >= 0x14 ? hdr.readUInt32LE(0x10) : 1
    const meta = bytesRead >= 0x38 ? parseKwmBitrateAndExt(hdr.subarray(0x30, 0x38)) : {}

    // Version 2 KWM uses TME QMCv2 / external ekey
    if (version === 2) {
      return {
        isLegacyKwm: false,
        isRawAac: false,
        version: 2,
        detectedFormatHint: meta.extHint,
        bitrateKbps: meta.bitrateKbps
      }
    }

    const keyBytes = hdr.subarray(0x18, 0x20)
    const mask = createKwmMask(keyBytes)

    // Probe decrypted leading audio bytes at 0x400 for container detection
    const audioSample = Buffer.alloc(64)
    const { bytesRead: audioRead } = await fh.read(audioSample, 0, 64, KWM_HEADER_SIZE)
    for (let i = 0; i < audioRead; i++) {
      audioSample[i] ^= mask[i & 0x1f]
    }
    const sniffed = sniffAudioContainer(audioSample.subarray(0, audioRead), meta.extHint)

    return {
      isLegacyKwm: true,
      isRawAac: false,
      version,
      mask,
      detectedFormatHint: sniffed.container,
      bitrateKbps: meta.bitrateKbps
    }
  } finally {
    await fh.close()
  }
}

export async function probeKwmFile(
  inputPath: string,
  ekey?: string,
  ekeyMap?: Record<string, string>
): Promise<EncryptedProbeResult> {
  const info = await inspectKwmHeader(inputPath)
  if (info.isLegacyKwm) {
    return {
      isEncrypted: true,
      platform: 'kuwo-kwm',
      platformLabel: '酷我 KWM',
      unlockability: 'ready',
      detectedContainer: info.detectedFormatHint,
      bitrateKbps: info.bitrateKbps
    }
  }
  if (info.isRawAac) {
    return {
      isEncrypted: true,
      platform: 'kuwo-kwm',
      platformLabel: '酷我 KWM (明文 AAC)',
      unlockability: 'ready',
      detectedContainer: 'aac'
    }
  }
  if (info.version === 2) {
    const extKey = lookupExternalEKey(inputPath, ekey, ekeyMap)
    if (extKey) {
      return {
        isEncrypted: true,
        platform: 'kuwo-kwm',
        platformLabel: '酷我 KWM v2',
        unlockability: 'ready',
        detectedContainer: info.detectedFormatHint,
        bitrateKbps: info.bitrateKbps
      }
    }
    return {
      isEncrypted: true,
      platform: 'kuwo-kwm',
      platformLabel: '酷我 KWM v2',
      unlockability: 'needs-ekey',
      detectedContainer: info.detectedFormatHint,
      bitrateKbps: info.bitrateKbps,
      unlockHint: '新版酷我 KWM v2 使用客户端外置密钥（TME EKey），请在右侧参数栏导入外部 EKey 映射表。'
    }
  }
  return {
    isEncrypted: true,
    platform: 'kuwo-kwm',
    platformLabel: '酷我 KWM',
    unlockability: 'unsupported-drm',
    unlockHint: '未识别到标准酷我 KWM 文件头（可能是新版或已损坏文件）'
  }
}

export async function decryptKwmToFile(opts: DecryptToFileOptions): Promise<DecryptToFileResult> {
  const info = await inspectKwmHeader(opts.inputPath)

  if (info.isRawAac) {
    const sniffed = await runStreamingDecrypt({
      inputPath: opts.inputPath,
      outputPath: opts.outputPath,
      fallbackExt: 'aac',
      signal: opts.signal,
      onProgress: opts.onProgress,
      transformChunk: (chunk) => chunk
    })
    return {
      platform: 'kuwo-kwm',
      platformLabel: '酷我 KWM (AAC)',
      sniffed
    }
  }

  if (info.version === 2) {
    const extKey = lookupExternalEKey(opts.inputPath, opts.ekey, opts.ekeyMap)
    if (!extKey) {
      throw new Error('新版酷我 KWM v2 缺少外部 EKey，请先在参数栏导入对应 EKey 映射表')
    }
    const cipher = createQmcCipherFromEKey(extKey)
    const sniffed = await runStreamingDecrypt({
      inputPath: opts.inputPath,
      outputPath: opts.outputPath,
      startOffset: KWM_HEADER_SIZE,
      fallbackExt: info.detectedFormatHint,
      signal: opts.signal,
      onProgress: opts.onProgress,
      transformChunk(chunk, payloadOffset) {
        cipher.decrypt(chunk, payloadOffset)
        return chunk
      }
    })
    return {
      platform: 'kuwo-kwm',
      platformLabel: '酷我 KWM v2',
      sniffed,
      bitrateKbps: info.bitrateKbps
    }
  }

  if (!info.isLegacyKwm || !info.mask) {
    throw new Error('无效的酷我 .kwm 文件头')
  }

  const mask = info.mask
  const sniffed = await runStreamingDecrypt({
    inputPath: opts.inputPath,
    outputPath: opts.outputPath,
    startOffset: KWM_HEADER_SIZE,
    fallbackExt: info.detectedFormatHint,
    signal: opts.signal,
    onProgress: opts.onProgress,
    transformChunk(chunk, payloadOffset) {
      for (let i = 0; i < chunk.length; i++) {
        chunk[i] ^= mask[(payloadOffset + i) & 0x1f]
      }
      return chunk
    }
  })

  return {
    platform: 'kuwo-kwm',
    platformLabel: '酷我 KWM',
    sniffed,
    bitrateKbps: info.bitrateKbps
  }
}
