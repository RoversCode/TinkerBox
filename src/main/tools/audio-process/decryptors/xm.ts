import { open } from 'node:fs/promises'
import { bytesEqualAt, runStreamingDecrypt } from './stream-utils'
import type { DecryptToFileOptions, DecryptToFileResult, EncryptedProbeResult } from './types'

const XM_MAGIC_1 = [0x69, 0x66, 0x6d, 0x74] as const // "ifmt"
const XM_MAGIC_2 = [0xfe, 0xfe, 0xfe, 0xfe] as const

const XM_TYPE_MAP: Record<string, string> = {
  ' WAV': 'wav',
  FLAC: 'flac',
  ' MP3': 'mp3',
  ' A4M': 'm4a'
}

interface ParsedXmHeader {
  key: number
  dataOffset: number
  fallbackExt: string
}

async function parseXmHeader(inputPath: string): Promise<ParsedXmHeader> {
  const fh = await open(inputPath, 'r')
  try {
    const hdr = Buffer.alloc(16)
    const { bytesRead } = await fh.read(hdr, 0, 16, 0)
    if (
      bytesRead < 16 ||
      !bytesEqualAt(hdr, 0, XM_MAGIC_1) ||
      !bytesEqualAt(hdr, 8, XM_MAGIC_2)
    ) {
      throw new Error('无效的虾米 .xm 文件头（缺少 ifmt 标识）')
    }
    const typeText = hdr.toString('ascii', 4, 8)
    const fallbackExt = XM_TYPE_MAP[typeText]
    if (!fallbackExt) {
      throw new Error(`未知的虾米 .xm 内嵌格式标识：${typeText}`)
    }
    const dataOffset = hdr[0x0c] | (hdr[0x0d] << 8) | (hdr[0x0e] << 16)
    const key = hdr[0x0f]
    return { key, dataOffset, fallbackExt }
  } finally {
    await fh.close()
  }
}

export async function probeXmFile(inputPath: string): Promise<EncryptedProbeResult> {
  try {
    const parsed = await parseXmHeader(inputPath)
    return {
      isEncrypted: true,
      platform: 'xiami-xm',
      platformLabel: '虾米 XM',
      unlockability: 'ready',
      detectedContainer: parsed.fallbackExt
    }
  } catch (err) {
    return {
      isEncrypted: true,
      platform: 'xiami-xm',
      platformLabel: '虾米 XM',
      unlockability: 'unsupported-drm',
      unlockHint: err instanceof Error ? err.message : '无法解析 .xm 文件头'
    }
  }
}

export async function decryptXmToFile(opts: DecryptToFileOptions): Promise<DecryptToFileResult> {
  const { key, dataOffset, fallbackExt } = await parseXmHeader(opts.inputPath)

  const sniffed = await runStreamingDecrypt({
    inputPath: opts.inputPath,
    outputPath: opts.outputPath,
    startOffset: 0x10,
    fallbackExt,
    signal: opts.signal,
    onProgress: opts.onProgress,
    transformChunk(chunk, payloadOffset) {
      if (payloadOffset + chunk.length <= dataOffset) {
        return chunk
      }
      const startIdx = Math.max(0, dataOffset - payloadOffset)
      for (let i = startIdx; i < chunk.length; i++) {
        chunk[i] = ((chunk[i] - key) & 0xff) ^ 0xff
      }
      return chunk
    }
  })

  return {
    platform: 'xiami-xm',
    platformLabel: '虾米 XM',
    sniffed
  }
}
