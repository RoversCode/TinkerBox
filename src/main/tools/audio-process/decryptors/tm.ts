import { open } from 'node:fs/promises'
import { sniffAudioContainer } from '../sniffer'
import { bytesEqualAt, runStreamingDecrypt } from './stream-utils'
import type { DecryptToFileOptions, DecryptToFileResult, EncryptedProbeResult } from './types'

// QQ Music .tm2/.tm6 replace the first 8 bytes of an M4A container with "QQMU...."
const TM_QQMU_MAGIC = [0x51, 0x51, 0x4d, 0x55] as const // "QQMU"
const TM_M4A_HEADER = [0x00, 0x00, 0x00, 0x20, 0x66, 0x74, 0x79, 0x70] as const

async function inspectTmHeader(inputPath: string): Promise<{
  needsHeaderPatch: boolean
  detectedContainer: string
}> {
  const fh = await open(inputPath, 'r')
  try {
    const sample = Buffer.alloc(64)
    const { bytesRead } = await fh.read(sample, 0, 64, 0)
    const slice = sample.subarray(0, bytesRead)

    if (bytesEqualAt(slice, 0, TM_QQMU_MAGIC)) {
      return { needsHeaderPatch: true, detectedContainer: 'm4a' }
    }

    // .tm0 / .tm3 are typically plain unencrypted MP3 (starting with "ID3" or MPEG sync)
    const sniffed = sniffAudioContainer(slice, 'mp3')
    return { needsHeaderPatch: false, detectedContainer: sniffed.container }
  } finally {
    await fh.close()
  }
}

export async function probeTmFile(inputPath: string): Promise<EncryptedProbeResult> {
  const info = await inspectTmHeader(inputPath)
  return {
    isEncrypted: true,
    platform: 'qq-tm',
    platformLabel: info.needsHeaderPatch ? 'QQ 音乐 TM (M4A)' : 'QQ 音乐 TM (明文)',
    unlockability: 'ready',
    detectedContainer: info.detectedContainer
  }
}

export async function decryptTmToFile(opts: DecryptToFileOptions): Promise<DecryptToFileResult> {
  const info = await inspectTmHeader(opts.inputPath)

  const sniffed = await runStreamingDecrypt({
    inputPath: opts.inputPath,
    outputPath: opts.outputPath,
    fallbackExt: info.detectedContainer,
    signal: opts.signal,
    onProgress: opts.onProgress,
    transformChunk(chunk, payloadOffset) {
      if (info.needsHeaderPatch && payloadOffset < TM_M4A_HEADER.length) {
        const limit = Math.min(chunk.length, TM_M4A_HEADER.length - payloadOffset)
        for (let i = 0; i < limit; i++) {
          chunk[i] = TM_M4A_HEADER[payloadOffset + i]
        }
      }
      return chunk
    }
  })

  return {
    platform: 'qq-tm',
    platformLabel: info.needsHeaderPatch ? 'QQ 音乐 TM (M4A)' : 'QQ 音乐 TM',
    sniffed
  }
}
