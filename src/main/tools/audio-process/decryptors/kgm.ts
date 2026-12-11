import { createHash } from 'node:crypto'
import { open, stat } from 'node:fs/promises'
import { sniffAudioContainer } from '../sniffer'
import { createQmcCipherFromEKey, lookupExternalEKey } from './qmc'
import { bytesEqualAt, runStreamingDecrypt } from './stream-utils'
import type { DecryptToFileOptions, DecryptToFileResult, EncryptedProbeResult } from './types'

const KGM_MAGIC = [
  0x7c, 0xd5, 0x32, 0xeb, 0x86, 0x02, 0x7f, 0x4b, 0xa8, 0xaf, 0xa6, 0x8e, 0x0f, 0xff, 0x99, 0x14
] as const

const VPR_MAGIC = [
  0x05, 0x28, 0xbc, 0x96, 0xe9, 0xe4, 0x5a, 0x43, 0x91, 0xaa, 0xbd, 0xd0, 0x7a, 0xf5, 0x36, 0x31
] as const

const KGM_V3_SLOT_KEYS: Record<number, Buffer> = {
  1: Buffer.from([0x6c, 0x2c, 0x2f, 0x27])
}

function kugouMd5(input: Uint8Array): Buffer {
  const digest = createHash('md5').update(input).digest()
  const out = Buffer.alloc(16)
  for (let i = 0; i < 16; i += 2) {
    out[i] = digest[14 - i]
    out[i + 1] = digest[14 - i + 1]
  }
  return out
}

function decryptKgmV3Buffer(
  buf: Uint8Array,
  payloadOffset: number,
  fileBox: Uint8Array,
  slotBox: Uint8Array
): void {
  const fileBoxLen = fileBox.length
  const slotBoxLen = slotBox.length
  for (let i = 0; i < buf.length; i++) {
    const pos = payloadOffset + i
    let b = buf[i]
    b ^= fileBox[pos % fileBoxLen]
    b ^= (b << 4) & 0xff
    b ^= slotBox[pos % slotBoxLen]
    b ^= (pos ^ (pos >>> 8) ^ (pos >>> 16) ^ (pos >>> 24)) & 0xff
    buf[i] = b
  }
}

interface ParsedKgmHeader {
  isVpr: boolean
  audioOffset: number
  cryptoVersion: number
  cryptoSlot: number
  cryptoKey: Buffer
  audioHash?: string
}

async function parseKgmHeader(inputPath: string): Promise<ParsedKgmHeader> {
  const info = await stat(inputPath)
  if (info.size < 0x40) {
    throw new Error('酷狗音频文件体积过小或已损坏')
  }

  const fh = await open(inputPath, 'r')
  try {
    const hdr = Buffer.alloc(0x40)
    const { bytesRead } = await fh.read(hdr, 0, 0x40, 0)
    if (bytesRead < 0x3c) {
      throw new Error('酷狗音频文件头不完整')
    }

    const isKgm = bytesEqualAt(hdr, 0, KGM_MAGIC)
    const isVpr = bytesEqualAt(hdr, 0, VPR_MAGIC)
    if (!isKgm && !isVpr) {
      throw new Error('不是有效的酷狗 .kgm / .vpr 文件（文件头魔数不匹配）')
    }

    const audioOffset = hdr.readUInt32LE(0x10)
    const cryptoVersion = hdr.readUInt32LE(0x14)
    const cryptoSlot = hdr.readUInt32LE(0x18)
    const cryptoKey = Buffer.from(hdr.subarray(0x2c, 0x3c))

    if (audioOffset >= info.size) {
      throw new Error('酷狗音频数据偏移超出文件长度')
    }

    let audioHash: string | undefined
    if (cryptoVersion === 5 && info.size >= 0x48) {
      const hashLenBuf = Buffer.alloc(4)
      await fh.read(hashLenBuf, 0, 4, 0x44)
      const hashLen = hashLenBuf.readUInt32LE(0)
      if (hashLen > 0 && hashLen <= 256 && 0x48 + hashLen <= info.size) {
        const hashBuf = Buffer.alloc(hashLen)
        await fh.read(hashBuf, 0, hashLen, 0x48)
        audioHash = hashBuf.toString('utf8')
      }
    }

    return {
      isVpr,
      audioOffset,
      cryptoVersion,
      cryptoSlot,
      cryptoKey,
      audioHash
    }
  } finally {
    await fh.close()
  }
}

export async function probeKgmFile(
  inputPath: string,
  ekey?: string,
  ekeyMap?: Record<string, string>
): Promise<EncryptedProbeResult> {
  try {
    const hdr = await parseKgmHeader(inputPath)
    const platform = hdr.isVpr ? 'kugou-vpr' : 'kugou-kgm'
    const platformLabel = hdr.isVpr ? '酷狗 VPR' : '酷狗 KGM'

    if (hdr.cryptoVersion === 3) {
      const slotKey = KGM_V3_SLOT_KEYS[hdr.cryptoSlot]
      if (!slotKey) {
        return {
          isEncrypted: true,
          platform,
          platformLabel,
          unlockability: 'unsupported-drm',
          unlockHint: `不支持的酷狗 v3 密钥槽位（slot=${hdr.cryptoSlot}）`
        }
      }
      const slotBox = kugouMd5(slotKey)
      const fileBox = Buffer.concat([kugouMd5(hdr.cryptoKey), Buffer.from([0x6b])])
      const fh = await open(inputPath, 'r')
      let container: string | undefined
      try {
        const sample = Buffer.alloc(64)
        const { bytesRead } = await fh.read(sample, 0, 64, hdr.audioOffset)
        const slice = sample.subarray(0, bytesRead)
        decryptKgmV3Buffer(slice, 0, fileBox, slotBox)
        container = sniffAudioContainer(slice).container
      } finally {
        await fh.close()
      }

      return {
        isEncrypted: true,
        platform,
        platformLabel: `${platformLabel} v3`,
        unlockability: 'ready',
        detectedContainer: container
      }
    }

    if (hdr.cryptoVersion === 5) {
      const lookupKeys = hdr.audioHash ? [hdr.audioHash] : undefined
      const extKey = lookupExternalEKey(
        inputPath,
        ekey,
        ekeyMap,
        lookupKeys ?? []
      )
      if (extKey) {
        return {
          isEncrypted: true,
          platform,
          platformLabel: `${platformLabel} v5`,
          unlockability: 'ready',
          ekeyLookupKeys: lookupKeys
        }
      }
      return {
        isEncrypted: true,
        platform,
        platformLabel: `${platformLabel} v5`,
        unlockability: 'needs-ekey',
        ekeyLookupKeys: lookupKeys,
        unlockHint: hdr.audioHash
          ? `酷狗 v5 加密文件（Hash: ${hdr.audioHash.slice(0, 12)}…）需外部 EKey，请在右侧导入 EKey 映射表。`
          : '酷狗 v5 加密文件需要客户端外部 EKey，请在右侧导入 EKey 映射表。'
      }
    }

    return {
      isEncrypted: true,
      platform,
      platformLabel,
      unlockability: 'unsupported-drm',
      unlockHint: `暂不支持的酷狗加密版本（version=${hdr.cryptoVersion}），当前支持 v3 及提供外部 EKey 的 v5。`
    }
  } catch (err) {
    return {
      isEncrypted: true,
      platform: 'kugou-kgm',
      platformLabel: '酷狗 KGM',
      unlockability: 'unsupported-drm',
      unlockHint: err instanceof Error ? err.message : '无法解析酷狗加密文件头'
    }
  }
}

export async function decryptKgmToFile(opts: DecryptToFileOptions): Promise<DecryptToFileResult> {
  const hdr = await parseKgmHeader(opts.inputPath)
  const platform = hdr.isVpr ? 'kugou-vpr' : 'kugou-kgm'
  const platformLabel = hdr.isVpr ? '酷狗 VPR' : '酷狗 KGM'

  if (hdr.cryptoVersion === 3) {
    const slotKey = KGM_V3_SLOT_KEYS[hdr.cryptoSlot]
    if (!slotKey) {
      throw new Error(`不支持的酷狗 v3 密钥槽位：${hdr.cryptoSlot}`)
    }
    const slotBox = kugouMd5(slotKey)
    const fileBox = Buffer.concat([kugouMd5(hdr.cryptoKey), Buffer.from([0x6b])])

    const sniffed = await runStreamingDecrypt({
      inputPath: opts.inputPath,
      outputPath: opts.outputPath,
      startOffset: hdr.audioOffset,
      signal: opts.signal,
      onProgress: opts.onProgress,
      transformChunk(chunk, payloadOffset) {
        decryptKgmV3Buffer(chunk, payloadOffset, fileBox, slotBox)
        return chunk
      }
    })

    return {
      platform,
      platformLabel: `${platformLabel} v3`,
      sniffed
    }
  }

  if (hdr.cryptoVersion === 5) {
    const extKey = lookupExternalEKey(
      opts.inputPath,
      opts.ekey,
      opts.ekeyMap,
      hdr.audioHash ? [hdr.audioHash] : []
    )
    if (!extKey) {
      throw new Error('酷狗 v5 加密文件缺少外部 EKey，请先在参数栏导入 EKey 映射表。')
    }
    const cipher = createQmcCipherFromEKey(extKey)
    const sniffed = await runStreamingDecrypt({
      inputPath: opts.inputPath,
      outputPath: opts.outputPath,
      startOffset: hdr.audioOffset,
      signal: opts.signal,
      onProgress: opts.onProgress,
      transformChunk(chunk, payloadOffset) {
        cipher.decrypt(chunk, payloadOffset)
        return chunk
      }
    })
    return {
      platform,
      platformLabel: `${platformLabel} v5`,
      sniffed
    }
  }

  throw new Error(`暂不支持的酷狗加密版本（version=${hdr.cryptoVersion}）`)
}
