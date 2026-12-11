import { open } from 'node:fs/promises'
import { sniffAudioContainer } from '../sniffer'
import { runStreamingDecrypt } from './stream-utils'
import type { DecryptToFileOptions, DecryptToFileResult, EncryptedProbeResult } from './types'

const UC_XOR_KEY = 0xa3

export async function probeUcFile(inputPath: string): Promise<EncryptedProbeResult> {
  const fh = await open(inputPath, 'r')
  try {
    const sample = Buffer.alloc(512)
    const { bytesRead } = await fh.read(sample, 0, 512, 0)
    const decoded = Buffer.alloc(bytesRead)
    for (let i = 0; i < bytesRead; i++) {
      decoded[i] = sample[i] ^ UC_XOR_KEY
    }
    const sniffed = sniffAudioContainer(decoded)
    return {
      isEncrypted: true,
      platform: 'netease-uc',
      platformLabel: '网易云缓存 UC',
      unlockability: 'ready',
      detectedContainer: sniffed.container
    }
  } finally {
    await fh.close()
  }
}

export async function decryptUcToFile(opts: DecryptToFileOptions): Promise<DecryptToFileResult> {
  const sniffed = await runStreamingDecrypt({
    inputPath: opts.inputPath,
    outputPath: opts.outputPath,
    signal: opts.signal,
    onProgress: opts.onProgress,
    transformChunk(chunk) {
      for (let i = 0; i < chunk.length; i++) {
        chunk[i] ^= UC_XOR_KEY
      }
      return chunk
    }
  })

  return {
    platform: 'netease-uc',
    platformLabel: '网易云缓存 UC',
    sniffed
  }
}
