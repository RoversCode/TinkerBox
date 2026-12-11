import { open, stat } from 'node:fs/promises'
import { basename, extname } from 'node:path'
import { sniffAudioContainer } from '../sniffer'
import { runStreamingDecrypt } from './stream-utils'
import type { DecryptToFileOptions, DecryptToFileResult, EncryptedProbeResult } from './types'

// 256-byte static cipher lookup table for QMCv1 (MIT reference from unlock-music)
const QMC_STATIC_CIPHER_BOX = new Uint8Array([
  0x77, 0x48, 0x32, 0x73, 0xde, 0xf2, 0xc0, 0xc8, 0x95, 0xec, 0x30, 0xb2, 0x51, 0xc3, 0xe1, 0xa0,
  0x9e, 0xe6, 0x9d, 0xcf, 0xfa, 0x7f, 0x14, 0xd1, 0xce, 0xb8, 0xdc, 0xc3, 0x4a, 0x67, 0x93, 0xd6,
  0x28, 0xc2, 0x91, 0x70, 0xca, 0x8d, 0xa2, 0xa4, 0xf0, 0x08, 0x61, 0x90, 0x7e, 0x6f, 0xa2, 0xe0,
  0xeb, 0xae, 0x3e, 0xb6, 0x67, 0xc7, 0x92, 0xf4, 0x91, 0xb5, 0xf6, 0x6c, 0x5e, 0x84, 0x40, 0xf7,
  0xf3, 0x1b, 0x02, 0x7f, 0xd5, 0xab, 0x41, 0x89, 0x28, 0xf4, 0x25, 0xcc, 0x52, 0x11, 0xad, 0x43,
  0x68, 0xa6, 0x41, 0x8b, 0x84, 0xb5, 0xff, 0x2c, 0x92, 0x4a, 0x26, 0xd8, 0x47, 0x6a, 0x7c, 0x95,
  0x61, 0xcc, 0xe6, 0xcb, 0xbb, 0x3f, 0x47, 0x58, 0x89, 0x75, 0xc3, 0x75, 0xa1, 0xd9, 0xaf, 0xcc,
  0x08, 0x73, 0x17, 0xdc, 0xaa, 0x9a, 0xa2, 0x16, 0x41, 0xd8, 0xa2, 0x06, 0xc6, 0x8b, 0xfc, 0x66,
  0x34, 0x9f, 0xcf, 0x18, 0x23, 0xa0, 0x0a, 0x74, 0xe7, 0x2b, 0x27, 0x70, 0x92, 0xe9, 0xaf, 0x37,
  0xe6, 0x8c, 0xa7, 0xbc, 0x62, 0x65, 0x9c, 0xc2, 0x08, 0xc9, 0x88, 0xb3, 0xf3, 0x43, 0xac, 0x74,
  0x2c, 0x0f, 0xd4, 0xaf, 0xa1, 0xc3, 0x01, 0x64, 0x95, 0x4e, 0x48, 0x9f, 0xf4, 0x35, 0x78, 0x95,
  0x7a, 0x39, 0xd6, 0x6a, 0xa0, 0x6d, 0x40, 0xe8, 0x4f, 0xa8, 0xef, 0x11, 0x1d, 0xf3, 0x1b, 0x3f,
  0x3f, 0x07, 0xdd, 0x6f, 0x5b, 0x19, 0x30, 0x19, 0xfb, 0xef, 0x0e, 0x37, 0xf0, 0x0e, 0xcd, 0x16,
  0x49, 0xfe, 0x53, 0x47, 0x13, 0x1a, 0xbd, 0xa4, 0xf1, 0x40, 0x19, 0x60, 0x0e, 0xed, 0x68, 0x09,
  0x06, 0x5f, 0x4d, 0xcf, 0x3d, 0x1a, 0xfe, 0x20, 0x77, 0xe4, 0xd9, 0xda, 0xf9, 0xa4, 0x2b, 0x76,
  0x1c, 0x71, 0xdb, 0x00, 0xbc, 0xfd, 0x0c, 0x6c, 0xa5, 0x47, 0xf7, 0xf6, 0x00, 0x79, 0x4a, 0x11
])

const DERIVE_V2_KEY1 = Buffer.from([
  0x33, 0x38, 0x36, 0x5a, 0x4a, 0x59, 0x21, 0x40, 0x23, 0x2a, 0x24, 0x25, 0x5e, 0x26, 0x29, 0x28
])
const DERIVE_V2_KEY2 = Buffer.from([
  0x2a, 0x2a, 0x23, 0x21, 0x28, 0x23, 0x24, 0x25, 0x26, 0x5e, 0x61, 0x31, 0x63, 0x5a, 0x2c, 0x54
])
const RAW_KEY_PREFIX_V2 = Buffer.from('QQMusic EncV2,Key:', 'ascii')

const QMC_FALLBACK_EXT: Record<string, string> = {
  '.qmc0': 'mp3',
  '.qmc3': 'mp3',
  '.qmc2': 'm4a',
  '.qmcflac': 'flac',
  '.qmcogg': 'ogg',
  '.tkm': 'm4a',
  '.mflac': 'flac',
  '.mflac0': 'flac',
  '.mgg': 'ogg',
  '.mgg1': 'ogg',
  '.mggl': 'ogg',
  '.mmp4': 'm4a',
  '.bkcmp3': 'mp3',
  '.bkcflac': 'flac',
  '.bkcm4a': 'm4a',
  '.bkcogg': 'ogg',
  '.bkcwma': 'wma',
  '.bkcwav': 'wav',
  '.bkcape': 'ape'
}

export interface QmcStreamCipher {
  decrypt(buf: Uint8Array, offset: number): void
}

export class QmcStaticCipher implements QmcStreamCipher {
  decrypt(buf: Uint8Array, offset: number): void {
    for (let i = 0; i < buf.length; i++) {
      let off = offset + i
      if (off > 0x7fff) {
        off %= 0x7fff
      }
      const idx = (off * off + 27) & 0xff
      buf[i] ^= QMC_STATIC_CIPHER_BOX[idx]
    }
  }
}

export class QmcMapCipher implements QmcStreamCipher {
  private readonly key: Uint8Array
  private readonly size: number

  constructor(key: Uint8Array) {
    if (key.length === 0) {
      throw new Error('QMC Map 密钥为空')
    }
    this.key = key
    this.size = key.length
  }

  private getMask(offset: number): number {
    let off = offset
    if (off > 0x7fff) {
      off %= 0x7fff
    }
    const idx = (off * off + 71214) % this.size
    const value = this.key[idx]
    // Preserves QQ Music's exact bit-shift formula: left = val << rot, right = val >>> rot
    const rot = ((idx & 0x7) + 4) % 8
    return (((value << rot) & 0xff) | (value >>> rot)) & 0xff
  }

  decrypt(buf: Uint8Array, offset: number): void {
    for (let i = 0; i < buf.length; i++) {
      buf[i] ^= this.getMask(offset + i)
    }
  }
}

const RC4_SEGMENT_SIZE = 5120
const RC4_FIRST_SEGMENT_SIZE = 128

export class QmcRc4Cipher implements QmcStreamCipher {
  private readonly key: Uint8Array
  private readonly box: Uint8Array
  private readonly n: number
  private readonly hash: number

  constructor(key: Uint8Array) {
    const n = key.length
    if (n === 0) {
      throw new Error('QMC RC4 密钥为空')
    }
    this.key = key
    this.n = n
    this.box = new Uint8Array(n)
    for (let i = 0; i < n; i++) {
      this.box[i] = i & 0xff
    }
    let j = 0
    for (let i = 0; i < n; i++) {
      j = (j + this.box[i] + key[i % n]) % n
      const tmp = this.box[i]
      this.box[i] = this.box[j]
      this.box[j] = tmp
    }

    let hash = 1
    for (let i = 0; i < n; i++) {
      const v = key[i]
      if (v === 0) continue
      const nextHash = Math.imul(hash, v) >>> 0
      if (nextHash === 0 || nextHash <= hash) {
        break
      }
      hash = nextHash
    }
    this.hash = hash
  }

  private getSegmentSkip(id: number): number {
    const seed = this.key[id % this.n]
    if (seed === 0) return 0
    const idx = Math.trunc((this.hash / ((id + 1) * seed)) * 100.0)
    return Math.abs(idx) % this.n
  }

  private decryptFirstSegment(buf: Uint8Array, start: number, len: number, offset: number): void {
    for (let i = 0; i < len; i++) {
      buf[start + i] ^= this.key[this.getSegmentSkip(offset + i)]
    }
  }

  private decryptSegment(buf: Uint8Array, start: number, len: number, offset: number): void {
    const box = new Uint8Array(this.box)
    const n = this.n
    let j = 0
    let k = 0
    const skipLen = (offset % RC4_SEGMENT_SIZE) + this.getSegmentSkip(Math.floor(offset / RC4_SEGMENT_SIZE))
    for (let i = -skipLen; i < len; i++) {
      j = (j + 1) % n
      k = (box[j] + k) % n
      const tmp = box[j]
      box[j] = box[k]
      box[k] = tmp
      if (i >= 0) {
        buf[start + i] ^= box[(box[j] + box[k]) % n]
      }
    }
  }

  decrypt(buf: Uint8Array, offset: number): void {
    let toProcess = buf.length
    let processed = 0
    let curOffset = offset

    const advance = (count: number): boolean => {
      curOffset += count
      toProcess -= count
      processed += count
      return toProcess === 0
    }

    if (curOffset < RC4_FIRST_SEGMENT_SIZE) {
      const blockSize = Math.min(toProcess, RC4_FIRST_SEGMENT_SIZE - curOffset)
      this.decryptFirstSegment(buf, processed, blockSize, curOffset)
      if (advance(blockSize)) return
    }

    if (curOffset % RC4_SEGMENT_SIZE !== 0) {
      const blockSize = Math.min(toProcess, RC4_SEGMENT_SIZE - (curOffset % RC4_SEGMENT_SIZE))
      this.decryptSegment(buf, processed, blockSize, curOffset)
      if (advance(blockSize)) return
    }

    while (toProcess > RC4_SEGMENT_SIZE) {
      this.decryptSegment(buf, processed, RC4_SEGMENT_SIZE, curOffset)
      advance(RC4_SEGMENT_SIZE)
    }

    if (toProcess > 0) {
      this.decryptSegment(buf, processed, toProcess, curOffset)
    }
  }
}

export function simpleMakeKey(salt: number, length: number): Uint8Array {
  const out = new Uint8Array(length)
  for (let i = 0; i < length; i++) {
    const tmp = Math.tan(salt + i * 0.1)
    out[i] = Math.trunc(Math.abs(tmp) * 100.0) & 0xff
  }
  return out
}

// 16-cycle (32 Feistel round) TEA block decryption (Big-Endian 32-bit words, matching golang.org/x/crypto/tea)
function teaDecryptBlock32(block: Buffer, key: Buffer): Buffer {
  let v0 = block.readUInt32BE(0)
  let v1 = block.readUInt32BE(4)
  const k0 = key.readUInt32BE(0)
  const k1 = key.readUInt32BE(4)
  const k2 = key.readUInt32BE(8)
  const k3 = key.readUInt32BE(12)
  const delta = 0x9e3779b9
  let sum = (delta * 16) >>> 0

  for (let i = 0; i < 16; i++) {
    v1 = (v1 - ((((v0 << 4) + k2) >>> 0) ^ ((v0 + sum) >>> 0) ^ (((v0 >>> 5) + k3) >>> 0))) >>> 0
    v0 = (v0 - ((((v1 << 4) + k0) >>> 0) ^ ((v1 + sum) >>> 0) ^ (((v1 >>> 5) + k1) >>> 0))) >>> 0
    sum = (sum - delta) >>> 0
  }

  const out = Buffer.alloc(8)
  out.writeUInt32BE(v0, 0)
  out.writeUInt32BE(v1, 4)
  return out
}

export function decryptTencentTea(inBuf: Buffer, key: Buffer): Buffer {
  const saltLen = 2
  const zeroLen = 7
  if (inBuf.length % 8 !== 0 || inBuf.length < 16) {
    throw new Error('Tencent TEA 密文长度非法')
  }

  let destBuf = teaDecryptBlock32(inBuf.subarray(0, 8), key)
  const padLen = destBuf[0] & 0x7
  const outLen = inBuf.length - 1 - padLen - saltLen - zeroLen
  if (outLen < 0) {
    throw new Error('Tencent TEA 填充长度非法')
  }

  const out = Buffer.alloc(outLen)
  let ivPrev: Buffer = Buffer.alloc(8)
  let ivCur: Buffer = inBuf.subarray(0, 8)
  let inPos = 8
  let destIdx = 1 + padLen

  const nextBlock = (): void => {
    if (inPos + 8 > inBuf.length) {
      throw new Error('Tencent TEA 密文块越界')
    }
    ivPrev = ivCur
    ivCur = inBuf.subarray(inPos, inPos + 8)
    const xored = Buffer.alloc(8)
    for (let i = 0; i < 8; i++) {
      xored[i] = destBuf[i] ^ ivCur[i]
    }
    destBuf = teaDecryptBlock32(xored, key)
    inPos += 8
    destIdx = 0
  }

  let saltSkipped = 0
  while (saltSkipped < saltLen) {
    if (destIdx < 8) {
      destIdx++
      saltSkipped++
    } else {
      nextBlock()
    }
  }

  let outPos = 0
  while (outPos < outLen) {
    if (destIdx < 8) {
      out[outPos++] = destBuf[destIdx] ^ ivPrev[destIdx]
      destIdx++
    } else {
      nextBlock()
    }
  }

  for (let i = 0; i < zeroLen; i++) {
    if (destIdx === 8) {
      nextBlock()
    }
    if ((destBuf[destIdx] ^ ivPrev[destIdx]) !== 0) {
      throw new Error('Tencent TEA 尾零校验失败（密钥不匹配）')
    }
    destIdx++
  }

  return out
}

function deriveKeyV1(rawKeyDec: Buffer): Uint8Array {
  if (rawKeyDec.length < 16) {
    throw new Error('QMC EKey 长度过短')
  }
  const simpleKey = simpleMakeKey(106, 8)
  const teaKey = Buffer.alloc(16)
  for (let i = 0; i < 8; i++) {
    teaKey[i * 2] = simpleKey[i]
    teaKey[i * 2 + 1] = rawKeyDec[i]
  }
  const decryptedTail = decryptTencentTea(rawKeyDec.subarray(8), teaKey)
  return Uint8Array.from(Buffer.concat([rawKeyDec.subarray(0, 8), decryptedTail]))
}

function deriveKeyV2(raw: Buffer): Buffer {
  const step1 = decryptTencentTea(raw, DERIVE_V2_KEY1)
  const step2 = decryptTencentTea(step1, DERIVE_V2_KEY2)
  return Buffer.from(step2.toString('ascii'), 'base64')
}

export function deriveQmcKey(rawEkey: string | Buffer): Uint8Array {
  const text = (typeof rawEkey === 'string' ? rawEkey : rawEkey.toString('ascii'))
    .replace(/\0+$/g, '')
    .trim()
  if (!text) {
    throw new Error('QMC EKey 为空')
  }
  let decoded: Buffer = Buffer.from(text, 'base64')
  if (
    decoded.length > RAW_KEY_PREFIX_V2.length &&
    decoded.subarray(0, RAW_KEY_PREFIX_V2.length).equals(RAW_KEY_PREFIX_V2)
  ) {
    decoded = deriveKeyV2(decoded.subarray(RAW_KEY_PREFIX_V2.length))
  }
  return deriveKeyV1(decoded)
}

export function createQmcCipherFromKey(key: Uint8Array | null): QmcStreamCipher {
  if (!key || key.length === 0) {
    return new QmcStaticCipher()
  }
  if (key.length > 300) {
    return new QmcRc4Cipher(key)
  }
  return new QmcMapCipher(key)
}

export function createQmcCipherFromEKey(ekey: string | Buffer): QmcStreamCipher {
  const key = deriveQmcKey(ekey)
  return createQmcCipherFromKey(key)
}

interface MusicExFooter {
  tagSize: number
  mediaId: string
  mediaFileName: string
}

function readUtf16LeAscii(buf: Buffer, offset: number, byteLen: number): string {
  let out = ''
  const end = Math.min(buf.length, offset + byteLen)
  for (let i = offset; i + 1 < end; i += 2) {
    const ch = buf[i]
    if (ch === 0) break
    out += String.fromCharCode(ch)
  }
  return out
}

async function parseMusicExFooter(
  fh: Awaited<ReturnType<typeof open>>,
  fileSize: number
): Promise<MusicExFooter | null> {
  if (fileSize < 0xc0) return null
  const tail16 = Buffer.alloc(16)
  const { bytesRead } = await fh.read(tail16, 0, 16, fileSize - 16)
  if (bytesRead < 16) return null

  const magic = tail16.subarray(8, 16).toString('ascii')
  if (magic !== 'musicex\0') return null

  const tagSize = tail16.readUInt32LE(0)
  const tagVersion = tail16.readUInt32LE(4)
  if (tagVersion !== 1 || tagSize < 0xc0 || tagSize > fileSize) {
    return null
  }

  const tagBuf = Buffer.alloc(tagSize)
  const { bytesRead: tagRead } = await fh.read(tagBuf, 0, tagSize, fileSize - tagSize)
  if (tagRead < tagSize) return null

  return {
    tagSize,
    mediaId: readUtf16LeAscii(tagBuf, 0x0c, 60),
    mediaFileName: readUtf16LeAscii(tagBuf, 0x48, 100)
  }
}

export function lookupExternalEKey(
  inputPath: string,
  ekey?: string,
  ekeyMap?: Record<string, string>,
  extraKeys: string[] = []
): string | undefined {
  if (ekey && ekey.trim()) return ekey.trim()
  if (!ekeyMap) return undefined

  const normalizedMap = new Map<string, string>()
  for (const [k, v] of Object.entries(ekeyMap)) {
    const trimmedKey = k.trim()
    const trimmedVal = typeof v === 'string' ? v.trim() : ''
    if (trimmedKey && trimmedVal) {
      normalizedMap.set(trimmedKey.toLowerCase(), trimmedVal)
    }
  }
  if (normalizedMap.size === 0) return undefined

  const base = basename(inputPath)
  const candidates = [inputPath, base, ...extraKeys]
  for (const cand of candidates) {
    const trimmed = cand?.trim()
    if (!trimmed) continue
    const hit = normalizedMap.get(trimmed.toLowerCase())
    if (hit) return hit
  }
  return undefined
}

interface ResolvedQmcPlan {
  platform: 'qq-qmc1' | 'qq-qmc2'
  platformLabel: string
  cipher: QmcStreamCipher | null
  audioLen: number
  needsEKey: boolean
  ekeyLookupKeys?: string[]
  hint?: string
  detectedContainer?: string
}

function isKnownAudioMagic(header: Uint8Array): boolean {
  const s = sniffAudioContainer(header, 'unknown')
  // Check actual known header bytes rather than default mp3 fallback
  const b = Buffer.from(header)
  if (b.length >= 4 && b.toString('ascii', 0, 4) === 'fLaC') return true
  if (b.length >= 3 && b.toString('ascii', 0, 3) === 'ID3') return true
  if (b.length >= 4 && b.toString('ascii', 0, 4) === 'OggS') return true
  if (b.length >= 8 && b.toString('ascii', 4, 8) === 'ftyp') return true
  if (b.length >= 12 && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WAVE') return true
  if (b.length >= 4 && b.toString('ascii', 0, 4) === 'MAC ') return true
  if (b.length >= 4 && b.toString('ascii', 0, 4) === 'wvpk') return true
  if (b.length >= 8 && b[0] === 0x30 && b[1] === 0x26 && b[2] === 0xb2 && b[3] === 0x75) return true
  if (b.length >= 2 && b[0] === 0xff && (b[1] & 0xe0) === 0xe0) return true
  return s.container !== 'mp3'
}

async function resolveQmcPlan(
  inputPath: string,
  ekey?: string,
  ekeyMap?: Record<string, string>
): Promise<ResolvedQmcPlan> {
  const info = await stat(inputPath)
  const fileSize = info.size
  if (fileSize < 16) {
    throw new Error('QQ 音乐加密文件体积过小或已损坏')
  }

  const ext = extname(inputPath).toLowerCase()
  const fallbackExt = QMC_FALLBACK_EXT[ext] ?? 'mp3'
  const fh = await open(inputPath, 'r')

  try {
    const sampleRaw = Buffer.alloc(Math.min(512, fileSize))
    await fh.read(sampleRaw, 0, sampleRaw.length, 0)

    const testCipher = (cipher: QmcStreamCipher): { ok: boolean; container: string } => {
      const copy = Buffer.from(sampleRaw)
      cipher.decrypt(copy, 0)
      const sniffed = sniffAudioContainer(copy, fallbackExt)
      return { ok: isKnownAudioMagic(copy), container: sniffed.container }
    }

    const tail4 = Buffer.alloc(4)
    await fh.read(tail4, 0, 4, fileSize - 4)
    const suffixAscii = tail4.toString('ascii')

    // Case 1: Embedded QTag footer
    if (suffixAscii === 'QTag' && fileSize >= 12) {
      const lenBuf = Buffer.alloc(4)
      await fh.read(lenBuf, 0, 4, fileSize - 8)
      const rawMetaLen = lenBuf.readUInt32BE(0)
      if (rawMetaLen > 0 && rawMetaLen < fileSize - 8 && rawMetaLen <= 65536) {
        const audioLen = fileSize - 8 - rawMetaLen
        const metaBuf = Buffer.alloc(rawMetaLen)
        await fh.read(metaBuf, 0, rawMetaLen, audioLen)
        const parts = metaBuf.toString('utf8').split(',')
        if (parts.length >= 1 && parts[0]) {
          const cipher = createQmcCipherFromEKey(parts[0])
          const res = testCipher(cipher)
          return {
            platform: 'qq-qmc2',
            platformLabel: 'QQ 音乐 QMCv2',
            cipher,
            audioLen,
            needsEKey: false,
            detectedContainer: res.container
          }
        }
      }
    }

    // Case 2: STag footer (same TLV tail layout as QTag, but carries metadata/mediaMid instead of EKey)
    if (suffixAscii === 'STag') {
      let audioLen = fileSize
      const extraKeys: string[] = []
      if (fileSize >= 12) {
        const lenBuf = Buffer.alloc(4)
        await fh.read(lenBuf, 0, 4, fileSize - 8)
        const rawMetaLen = lenBuf.readUInt32BE(0)
        if (rawMetaLen > 0 && rawMetaLen < fileSize - 8 && rawMetaLen <= 65536) {
          audioLen = fileSize - 8 - rawMetaLen
          const metaBuf = Buffer.alloc(rawMetaLen)
          await fh.read(metaBuf, 0, rawMetaLen, audioLen)
          const parts = metaBuf
            .toString('utf8')
            .split(',')
            .map((p) => p.trim())
            .filter(Boolean)
          // STag fields typically include songId, version, mediaMid (e.g. 0039MnYb0qxYhV)
          for (const part of parts) {
            if (part.length >= 6) {
              extraKeys.push(part)
            }
          }
        }
      }

      const extKey = lookupExternalEKey(inputPath, ekey, ekeyMap, extraKeys)
      if (extKey) {
        const cipher = createQmcCipherFromEKey(extKey)
        const res = testCipher(cipher)
        return {
          platform: 'qq-qmc2',
          platformLabel: 'QQ 音乐 QMCv2',
          cipher,
          audioLen,
          needsEKey: false,
          ekeyLookupKeys: extraKeys.length > 0 ? extraKeys : undefined,
          detectedContainer: res.container
        }
      }
      return {
        platform: 'qq-qmc2',
        platformLabel: 'QQ 音乐 QMCv2 (STag)',
        cipher: null,
        audioLen,
        needsEKey: true,
        ekeyLookupKeys: extraKeys.length > 0 ? extraKeys : undefined,
        detectedContainer: fallbackExt,
        hint: '新版 QQ 音乐 STag 文件不含内嵌密钥，请在右侧导入外部 EKey 映射表（JSON/CSV）后解锁。'
      }
    }

    // Case 3: MusicEx footer ("musicex\0" ending with "cex\0")
    if (suffixAscii === 'cex\0') {
      const footer = await parseMusicExFooter(fh, fileSize)
      if (footer) {
        const audioLen = fileSize - footer.tagSize
        const lookupKeys = [footer.mediaFileName, footer.mediaId].filter(Boolean)
        const extKey = lookupExternalEKey(inputPath, ekey, ekeyMap, lookupKeys)
        if (extKey) {
          const cipher = createQmcCipherFromEKey(extKey)
          const res = testCipher(cipher)
          return {
            platform: 'qq-qmc2',
            platformLabel: 'QQ 音乐 QMCv2',
            cipher,
            audioLen,
            needsEKey: false,
            ekeyLookupKeys: lookupKeys.length > 0 ? lookupKeys : undefined,
            detectedContainer: res.container
          }
        }
        return {
          platform: 'qq-qmc2',
          platformLabel: 'QQ 音乐 QMCv2 (MusicEx)',
          cipher: null,
          audioLen,
          needsEKey: true,
          ekeyLookupKeys: lookupKeys.length > 0 ? lookupKeys : undefined,
          detectedContainer: fallbackExt,
          hint: footer.mediaFileName
            ? `新版 QQ 音乐文件（${footer.mediaFileName}）需外部 EKey，请在右侧导入 EKey 映射表。`
            : '新版 QQ 音乐 MusicEx 文件不含内嵌密钥，请在右侧导入外部 EKey 映射表后解锁。'
        }
      }
    }

    // Case 4: User explicitly provided an external EKey (e.g., QQ Music Mac legacy without footer)
    const explicitKey = lookupExternalEKey(inputPath, ekey, ekeyMap)
    if (explicitKey) {
      try {
        const cipher = createQmcCipherFromEKey(explicitKey)
        const res = testCipher(cipher)
        if (res.ok) {
          return {
            platform: 'qq-qmc2',
            platformLabel: 'QQ 音乐 QMCv2',
            cipher,
            audioLen: fileSize,
            needsEKey: false,
            detectedContainer: res.container
          }
        }
      } catch {
        // Fall through to embedded key / static cipher
      }
    }

    // Case 5: Trailing 4-byte LE embedded raw EKey length (classic mflac / mgg)
    const keyLen = tail4.readUInt32LE(0)
    if (keyLen > 0 && keyLen <= 0xffff && keyLen + 4 < fileSize) {
      const audioLen = fileSize - 4 - keyLen
      const rawKeyBuf = Buffer.alloc(keyLen)
      await fh.read(rawKeyBuf, 0, keyLen, audioLen)
      try {
        const cipher = createQmcCipherFromEKey(rawKeyBuf)
        const res = testCipher(cipher)
        if (res.ok) {
          return {
            platform: 'qq-qmc2',
            platformLabel: 'QQ 音乐 QMCv2',
            cipher,
            audioLen,
            needsEKey: false,
            detectedContainer: res.container
          }
        }
      } catch {
        // Not a valid embedded EKey; fall through to QMCv1 static cipher
      }
    }

    // Case 6: QMCv1 Static Cipher (qmc0 / qmc3 / qmcflac / qmcogg / bkc* / tkm)
    const staticCipher = new QmcStaticCipher()
    const staticRes = testCipher(staticCipher)
    if (staticRes.ok) {
      return {
        platform: 'qq-qmc1',
        platformLabel: 'QQ 音乐 QMCv1',
        cipher: staticCipher,
        audioLen: fileSize,
        needsEKey: false,
        detectedContainer: staticRes.container
      }
    }

    // If extension is modern mflac/mgg/mmp4 and static cipher failed, it likely requires an external EKey
    if (ext.startsWith('.mflac') || ext.startsWith('.mgg') || ext === '.mmp4') {
      return {
        platform: 'qq-qmc2',
        platformLabel: 'QQ 音乐 QMCv2',
        cipher: null,
        audioLen: fileSize,
        needsEKey: true,
        detectedContainer: fallbackExt,
        hint: '未能从文件尾解析出有效密钥（可能是新版客户端外置密钥文件），请在右侧导入外部 EKey 映射表。'
      }
    }

    // Fallback to static cipher for legacy extensions
    return {
      platform: 'qq-qmc1',
      platformLabel: 'QQ 音乐 QMC',
      cipher: staticCipher,
      audioLen: fileSize,
      needsEKey: false,
      detectedContainer: fallbackExt
    }
  } finally {
    await fh.close()
  }
}

export async function probeQmcFile(
  inputPath: string,
  ekey?: string,
  ekeyMap?: Record<string, string>
): Promise<EncryptedProbeResult> {
  try {
    const plan = await resolveQmcPlan(inputPath, ekey, ekeyMap)
    return {
      isEncrypted: true,
      platform: plan.platform,
      platformLabel: plan.platformLabel,
      unlockability: plan.needsEKey ? 'needs-ekey' : 'ready',
      unlockHint: plan.hint,
      ekeyLookupKeys: plan.ekeyLookupKeys,
      detectedContainer: plan.detectedContainer
    }
  } catch (err) {
    return {
      isEncrypted: true,
      platform: 'qq-qmc2',
      platformLabel: 'QQ 音乐 QMC',
      unlockability: 'unsupported-drm',
      unlockHint: err instanceof Error ? err.message : '无法解析 QQ 音乐加密文件'
    }
  }
}

export async function decryptQmcToFile(opts: DecryptToFileOptions): Promise<DecryptToFileResult> {
  const plan = await resolveQmcPlan(opts.inputPath, opts.ekey, opts.ekeyMap)
  if (plan.needsEKey || !plan.cipher) {
    throw new Error(
      plan.hint ?? '该 QQ 音乐加密文件需要外部 EKey，请先在参数栏导入 EKey 映射表。'
    )
  }

  const cipher = plan.cipher
  const fallbackExt = QMC_FALLBACK_EXT[extname(opts.inputPath).toLowerCase()] ?? 'mp3'
  const sniffed = await runStreamingDecrypt({
    inputPath: opts.inputPath,
    outputPath: opts.outputPath,
    startOffset: 0,
    endOffset: plan.audioLen,
    fallbackExt,
    signal: opts.signal,
    onProgress: opts.onProgress,
    transformChunk(chunk, payloadOffset) {
      cipher.decrypt(chunk, payloadOffset)
      return chunk
    }
  })

  return {
    platform: plan.platform,
    platformLabel: plan.platformLabel,
    sniffed
  }
}
