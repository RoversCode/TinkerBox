import { createCipheriv, createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  decryptAudioToFile,
  probeEncryptedAudio
} from '../src/main/tools/audio-process/decryptors'
import { buildNcmKeyStream } from '../src/main/tools/audio-process/decryptors/ncm'
import {
  QmcMapCipher,
  QmcRc4Cipher,
  QmcStaticCipher,
  deriveQmcKey,
  simpleMakeKey
} from '../src/main/tools/audio-process/decryptors/qmc'

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
)

const NCM_CORE_KEY = Buffer.from([
  0x68, 0x7a, 0x48, 0x52, 0x41, 0x6d, 0x73, 0x6f, 0x35, 0x6b, 0x49, 0x6e, 0x62, 0x61, 0x78, 0x57
])
const NCM_META_KEY = Buffer.from([
  0x23, 0x31, 0x34, 0x6c, 0x6a, 0x6b, 0x5f, 0x21, 0x5c, 0x5d, 0x26, 0x30, 0x55, 0x3c, 0x27, 0x28
])

function aes128EcbEncrypt(plain: Buffer, key: Buffer): Buffer {
  const cipher = createCipheriv('aes-128-ecb', key, null)
  cipher.setAutoPadding(true)
  return Buffer.concat([cipher.update(plain), cipher.final()])
}

function synthesizeNcmFile(params: {
  audioPlain: Buffer
  meta?: Record<string, unknown>
  cover?: Buffer
  framePaddingBytes?: number
}): Buffer {
  const rawCore = Buffer.from('test-core-secret-key-2026', 'ascii')
  const keyEnc = aes128EcbEncrypt(
    Buffer.concat([Buffer.from('neteasecloudmusic', 'ascii'), rawCore]),
    NCM_CORE_KEY
  )
  for (let i = 0; i < keyEnc.length; i++) keyEnc[i] ^= 0x64

  const keyLen = Buffer.alloc(4)
  keyLen.writeUInt32LE(keyEnc.length, 0)

  let metaSection: Buffer
  if (params.meta) {
    const jsonPlain = Buffer.from(`music:${JSON.stringify(params.meta)}`, 'utf8')
    const metaEnc = aes128EcbEncrypt(jsonPlain, NCM_META_KEY)
    const metaBody = Buffer.from(`163 key(Don't modify):${metaEnc.toString('base64')}`, 'utf8')
    for (let i = 0; i < metaBody.length; i++) metaBody[i] ^= 0x63
    const metaLen = Buffer.alloc(4)
    metaLen.writeUInt32LE(metaBody.length, 0)
    metaSection = Buffer.concat([metaLen, metaBody])
  } else {
    metaSection = Buffer.alloc(4)
  }

  const crcAndGap = Buffer.alloc(5)
  const cover = params.cover ?? Buffer.alloc(0)
  const padLen = params.framePaddingBytes ?? 0
  const coverFrameLen = cover.length + padLen

  const frameHeader = Buffer.alloc(8)
  frameHeader.writeUInt32LE(coverFrameLen, 0)
  frameHeader.writeUInt32LE(cover.length, 4)

  const keyStream = buildNcmKeyStream(rawCore)
  const encAudio = Buffer.from(params.audioPlain)
  for (let i = 0; i < encAudio.length; i++) {
    encAudio[i] ^= keyStream[i & 0xff]
  }

  return Buffer.concat([
    Buffer.from('CTENFDAM', 'ascii'),
    Buffer.alloc(2),
    keyLen,
    keyEnc,
    metaSection,
    crcAndGap,
    frameHeader,
    cover,
    Buffer.alloc(padLen),
    encAudio
  ])
}

// Forward Tencent TEA encryption for constructing valid QMCv2 EKey vectors in unit tests
function teaEncryptBlock32(block: Buffer, key: Buffer): Buffer {
  let v0 = block.readUInt32BE(0)
  let v1 = block.readUInt32BE(4)
  const k0 = key.readUInt32BE(0)
  const k1 = key.readUInt32BE(4)
  const k2 = key.readUInt32BE(8)
  const k3 = key.readUInt32BE(12)
  const delta = 0x9e3779b9
  let sum = 0

  for (let i = 0; i < 16; i++) {
    sum = (sum + delta) >>> 0
    v0 = (v0 + ((((v1 << 4) + k0) >>> 0) ^ ((v1 + sum) >>> 0) ^ (((v1 >>> 5) + k1) >>> 0))) >>> 0
    v1 = (v1 + ((((v0 << 4) + k2) >>> 0) ^ ((v0 + sum) >>> 0) ^ (((v0 >>> 5) + k3) >>> 0))) >>> 0
  }

  const out = Buffer.alloc(8)
  out.writeUInt32BE(v0, 0)
  out.writeUInt32BE(v1, 4)
  return out
}

function encryptTencentTea(plain: Buffer, key: Buffer): Buffer {
  const padLen = (8 - ((plain.length + 10) % 8)) % 8
  const padded = Buffer.alloc(1 + padLen + 2 + plain.length + 7)
  padded[0] = (0xa8 & 0xf8) | padLen
  for (let i = 1; i < 1 + padLen + 2; i++) padded[i] = (i * 17) & 0xff
  plain.copy(padded, 1 + padLen + 2)
  // Trailing 7 bytes remain 0

  const out = Buffer.alloc(padded.length)
  let prevPlain = Buffer.alloc(8)
  let prevCipher = Buffer.alloc(8)

  for (let pos = 0; pos < padded.length; pos += 8) {
    const curPlain = Buffer.alloc(8)
    for (let i = 0; i < 8; i++) {
      curPlain[i] = padded[pos + i] ^ prevCipher[i]
    }
    const enc = teaEncryptBlock32(curPlain, key)
    const curCipher = Buffer.alloc(8)
    for (let i = 0; i < 8; i++) {
      curCipher[i] = enc[i] ^ prevPlain[i]
    }
    curCipher.copy(out, pos)
    prevPlain = curPlain
    prevCipher = curCipher
  }
  return out
}

function makeSyntheticQmcEKey(masterKey: Buffer): string {
  const prefix8 = masterKey.subarray(0, 8)
  const simpleKey = simpleMakeKey(106, 8)
  const teaKey = Buffer.alloc(16)
  for (let i = 0; i < 8; i++) {
    teaKey[i * 2] = simpleKey[i]
    teaKey[i * 2 + 1] = prefix8[i]
  }
  const encTail = encryptTencentTea(masterKey.subarray(8), teaKey)
  return Buffer.concat([prefix8, encTail]).toString('base64')
}

function makeFakeFlacPayload(length: number): Buffer {
  const buf = Buffer.alloc(length)
  buf.write('fLaC', 0, 4, 'ascii')
  for (let i = 4; i < length; i++) {
    buf[i] = (i * 31 + 7) & 0xff
  }
  return buf
}

function makeFakeMp3Payload(length: number): Buffer {
  const buf = Buffer.alloc(length)
  buf.write('ID3', 0, 3, 'ascii')
  buf[3] = 3
  for (let i = 4; i < length; i++) {
    buf[i] = (i * 19 + 3) & 0xff
  }
  return buf
}

describe('audio streaming decryptors', () => {
  let tempDir: string

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'tw-audio-dec-'))
  })

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true })
  })

  it('probes and decrypts both NetEase NCM 2.x (with cover) and NCM 3.x (zero cover + padded frame)', async () => {
    const plainAudio = makeFakeFlacPayload(100_000)

    // 2.x with embedded cover
    const ncm2Path = join(tempDir, 'track_v2.ncm')
    const ncm2Bytes = synthesizeNcmFile({
      audioPlain: plainAudio,
      meta: {
        musicName: '七里香',
        artist: [['周杰伦', 6452]],
        album: '七里香',
        format: 'flac',
        duration: 299000,
        bitrate: 960000
      },
      cover: TINY_PNG
    })
    await writeFile(ncm2Path, ncm2Bytes)

    const probe2 = await probeEncryptedAudio(ncm2Path)
    expect(probe2.isEncrypted).toBe(true)
    expect(probe2.platform).toBe('netease-ncm')
    expect(probe2.unlockability).toBe('ready')
    expect(probe2.tags).toEqual({ title: '七里香', artist: '周杰伦', album: '七里香' })
    expect(probe2.cover && Buffer.from(probe2.cover).equals(TINY_PNG)).toBe(true)
    expect(probe2.durationSec).toBe(299)
    expect(probe2.bitrateKbps).toBe(960)

    const out2 = join(tempDir, 'out_v2.flac')
    const dec2 = await decryptAudioToFile({ inputPath: ncm2Path, outputPath: out2 })
    expect(dec2.sniffed.container).toBe('flac')
    expect((await readFile(out2)).equals(plainAudio)).toBe(true)

    // 3.x with coverLen = 0 and 7680 bytes padding in coverFrameLen
    const ncm3Path = join(tempDir, 'track_v3.ncm')
    const ncm3Bytes = synthesizeNcmFile({
      audioPlain: plainAudio,
      meta: { musicName: '夜曲', artist: '周杰伦', album: '十一月的萧邦', format: 'flac' },
      cover: Buffer.alloc(0),
      framePaddingBytes: 7680
    })
    await writeFile(ncm3Path, ncm3Bytes)

    const out3 = join(tempDir, 'out_v3.flac')
    const dec3 = await decryptAudioToFile({ inputPath: ncm3Path, outputPath: out3 })
    expect(dec3.sniffed.container).toBe('flac')
    expect((await readFile(out3)).equals(plainAudio)).toBe(true)
  })

  it('decrypts NetEase UC / UC! cache files via XOR 0xA3 and sniffs format', async () => {
    const plain = makeFakeMp3Payload(70_000)
    const enc = Buffer.from(plain)
    for (let i = 0; i < enc.length; i++) enc[i] ^= 0xa3
    const ucPath = join(tempDir, '123456_320.uc!')
    await writeFile(ucPath, enc)

    const probe = await probeEncryptedAudio(ucPath)
    expect(probe.platform).toBe('netease-uc')
    expect(probe.detectedContainer).toBe('mp3')

    const out = join(tempDir, 'out.mp3')
    const res = await decryptAudioToFile({ inputPath: ucPath, outputPath: out })
    expect(res.sniffed.container).toBe('mp3')
    expect((await readFile(out)).equals(plain)).toBe(true)
  })

  it('matches QMC simpleMakeKey golden vector and decrypts QMCv1, QMCv2 Map/RC4 across segment & odd-chunk boundaries', async () => {
    expect(Array.from(simpleMakeKey(106, 8))).toEqual([
      0x69, 0x56, 0x46, 0x38, 0x2b, 0x20, 0x15, 0x0b
    ])

    // QMCv1 crossing 0x7FFF (32767) boundary
    const plainFlac = makeFakeFlacPayload(40_000)
    const qmc1Enc = Buffer.from(plainFlac)
    new QmcStaticCipher().decrypt(qmc1Enc, 0)
    const qmc1Path = join(tempDir, 'song.qmcflac')
    await writeFile(qmc1Path, qmc1Enc)
    const qmc1Out = join(tempDir, 'qmc1.flac')
    const qmc1Res = await decryptAudioToFile({ inputPath: qmc1Path, outputPath: qmc1Out })
    expect(qmc1Res.platform).toBe('qq-qmc1')
    expect((await readFile(qmc1Out)).equals(plainFlac)).toBe(true)

    // Verify odd prime-size chunking invariance for Map (256B key) and RC4 (512B key)
    const mapKey = Buffer.alloc(256, 0)
    for (let i = 0; i < mapKey.length; i++) mapKey[i] = ((i * 13 + 5) & 0xff) || 1
    const rc4Key = Buffer.alloc(512, 0)
    for (let i = 0; i < rc4Key.length; i++) rc4Key[i] = ((i * 29 + 11) & 0xff) || 1

    for (const [label, key, makeCipher] of [
      ['map', mapKey, (k: Uint8Array) => new QmcMapCipher(k)],
      ['rc4', rc4Key, (k: Uint8Array) => new QmcRc4Cipher(k)]
    ] as const) {
      const sample = makeFakeFlacPayload(12_000) // crosses 128B first segment & 5120B segments
      const encrypted = Buffer.from(sample)
      makeCipher(key).decrypt(encrypted, 0)

      // Decrypt in 17-byte prime chunks
      const chunked = Buffer.from(encrypted)
      const cipher = makeCipher(key)
      for (let off = 0; off < chunked.length; off += 17) {
        cipher.decrypt(chunked.subarray(off, Math.min(off + 17, chunked.length)), off)
      }
      expect(chunked.equals(sample), `odd-chunk invariance for ${label}`).toBe(true)
    }

    // QMCv2 embedded QTag footer with RC4 key (512B)
    const ekeyRc4 = makeSyntheticQmcEKey(rc4Key)
    expect(Buffer.from(deriveQmcKey(ekeyRc4)).equals(rc4Key)).toBe(true)

    const encBody = Buffer.from(plainFlac)
    new QmcRc4Cipher(rc4Key).decrypt(encBody, 0)
    const qtagMeta = Buffer.from(`${ekeyRc4},102030,2`, 'utf8')
    const qtagLen = Buffer.alloc(4)
    qtagLen.writeUInt32BE(qtagMeta.length, 0)
    const mflacPath = join(tempDir, 'embedded.mflac')
    await writeFile(mflacPath, Buffer.concat([encBody, qtagMeta, qtagLen, Buffer.from('QTag', 'ascii')]))

    const mflacProbe = await probeEncryptedAudio(mflacPath)
    expect(mflacProbe.platform).toBe('qq-qmc2')
    expect(mflacProbe.unlockability).toBe('ready')
    const mflacOut = join(tempDir, 'embedded.flac')
    await decryptAudioToFile({ inputPath: mflacPath, outputPath: mflacOut })
    expect((await readFile(mflacOut)).equals(plainFlac)).toBe(true)

    // Tier B MusicEx footer -> needs-ekey without map, ready & decrypts when ekeyMap supplied
    const musicExTag = Buffer.alloc(0xc0)
    const mediaFileName = 'real_song_id.mflac'
    for (let i = 0; i < mediaFileName.length; i++) {
      musicExTag[0x48 + i * 2] = mediaFileName.charCodeAt(i)
    }
    musicExTag.writeUInt32LE(0xc0, 0xc0 - 16)
    musicExTag.writeUInt32LE(1, 0xc0 - 12)
    musicExTag.write('musicex\0', 0xc0 - 8, 8, 'ascii')

    const musicExPath = join(tempDir, 'tier_b.mflac')
    await writeFile(musicExPath, Buffer.concat([encBody, musicExTag]))

    const tierBProbe = await probeEncryptedAudio(musicExPath)
    expect(tierBProbe.unlockability).toBe('needs-ekey')
    expect(tierBProbe.ekeyLookupKeys).toContain(mediaFileName)

    // Case-insensitive external EKey lookup must match uppercase key
    const tierBOut = join(tempDir, 'tier_b.flac')
    await decryptAudioToFile({
      inputPath: musicExPath,
      outputPath: tierBOut,
      ekeyMap: { [mediaFileName.toUpperCase()]: ekeyRc4 }
    })
    expect((await readFile(tierBOut)).equals(plainFlac)).toBe(true)

    // Tier B STag footer -> strips trailing STag metadata + exposes mediaMid in ekeyLookupKeys
    const stagMeta = Buffer.from('102030,2,0039MnYb0qxYhV', 'utf8')
    const stagLen = Buffer.alloc(4)
    stagLen.writeUInt32BE(stagMeta.length, 0)
    const stagPath = join(tempDir, 'tier_b_stag.mflac')
    await writeFile(
      stagPath,
      Buffer.concat([encBody, stagMeta, stagLen, Buffer.from('STag', 'ascii')])
    )

    const stagProbe = await probeEncryptedAudio(stagPath)
    expect(stagProbe.unlockability).toBe('needs-ekey')
    expect(stagProbe.ekeyLookupKeys).toContain('0039MnYb0qxYhV')

    const stagOut = join(tempDir, 'tier_b_stag.flac')
    await decryptAudioToFile({
      inputPath: stagPath,
      outputPath: stagOut,
      ekeyMap: { '0039mnyb0qxyhv': ekeyRc4 }
    })
    // Decrypted output must match exact plainFlac length & bytes (STag footer cleanly stripped)
    expect((await readFile(stagOut)).equals(plainFlac)).toBe(true)
  })

  it('decrypts Kuwo KWM v1, Kugou KGM v3, Xiami XM, Ximalaya X2M/X3M, and QQ TM cleanly', async () => {
    const plainMp3 = makeFakeMp3Payload(4096)

    // 1. Kuwo KWM v1
    const kwmHdr = Buffer.alloc(0x400)
    kwmHdr.write('yeelion-kuwo-tme', 0, 'ascii')
    kwmHdr.writeUInt32LE(1, 0x10)
    kwmHdr.writeBigUInt64LE(1234567890n, 0x18)
    kwmHdr.write('320mp3', 0x30, 'ascii')
    const keyStr = '1234567890'.padEnd(32, '1234567890')
    const predefined = 'MoOtOiTvINGwd2E6n0E1i7L5t2IoOoNk'
    const kwmEnc = Buffer.from(plainMp3)
    for (let i = 0; i < kwmEnc.length; i++) {
      const maskByte = predefined.charCodeAt(i & 0x1f) ^ keyStr.charCodeAt(i & 0x1f)
      kwmEnc[i] ^= maskByte
    }
    const kwmPath = join(tempDir, 'track.kwm')
    await writeFile(kwmPath, Buffer.concat([kwmHdr, kwmEnc]))
    const kwmProbe = await probeEncryptedAudio(kwmPath)
    expect(kwmProbe.platform).toBe('kuwo-kwm')
    expect(kwmProbe.bitrateKbps).toBe(320)
    const kwmOut = join(tempDir, 'kwm.mp3')
    await decryptAudioToFile({ inputPath: kwmPath, outputPath: kwmOut })
    expect((await readFile(kwmOut)).equals(plainMp3)).toBe(true)

    // 2. Kugou KGM v3 (invertible transform: undo steps in reverse order!)
    const kgmHdr = Buffer.alloc(0x40)
    Buffer.from([
      0x7c, 0xd5, 0x32, 0xeb, 0x86, 0x02, 0x7f, 0x4b, 0xa8, 0xaf, 0xa6, 0x8e, 0x0f, 0xff, 0x99, 0x14
    ]).copy(kgmHdr, 0)
    kgmHdr.writeUInt32LE(0x40, 0x10)
    kgmHdr.writeUInt32LE(3, 0x14)
    kgmHdr.writeUInt32LE(1, 0x18)
    const cryptoKey = Buffer.from('0123456789abcdef', 'ascii')
    cryptoKey.copy(kgmHdr, 0x2c)

    const kugouMd5 = (buf: Buffer): Buffer => {
      const d = createHash('md5').update(buf).digest()
      const out = Buffer.alloc(16)
      for (let i = 0; i < 16; i += 2) {
        out[i] = d[14 - i]
        out[i + 1] = d[14 - i + 1]
      }
      return out
    }
    const slotBox = kugouMd5(Buffer.from([0x6c, 0x2c, 0x2f, 0x27]))
    const fileBox = Buffer.concat([kugouMd5(cryptoKey), Buffer.from([0x6b])])
    const kgmEnc = Buffer.from(plainMp3)
    for (let i = 0; i < kgmEnc.length; i++) {
      let b = kgmEnc[i]
      b ^= (i ^ (i >>> 8) ^ (i >>> 16) ^ (i >>> 24)) & 0xff
      b ^= slotBox[i % slotBox.length]
      // b ^= (b << 4) is self-inverse!
      b ^= (b << 4) & 0xff
      b ^= fileBox[i % fileBox.length]
      kgmEnc[i] = b
    }
    const kgmPath = join(tempDir, 'track.kgm')
    await writeFile(kgmPath, Buffer.concat([kgmHdr, kgmEnc]))
    const kgmProbe = await probeEncryptedAudio(kgmPath)
    expect(kgmProbe.platform).toBe('kugou-kgm')
    expect(kgmProbe.unlockability).toBe('ready')
    const kgmOut = join(tempDir, 'kgm.mp3')
    await decryptAudioToFile({ inputPath: kgmPath, outputPath: kgmOut })
    expect((await readFile(kgmOut)).equals(plainMp3)).toBe(true)

    // 3. Xiami XM
    const xmHdr = Buffer.alloc(0x10)
    xmHdr.write('ifmt', 0, 'ascii')
    xmHdr.write(' MP3', 4, 'ascii')
    Buffer.from([0xfe, 0xfe, 0xfe, 0xfe]).copy(xmHdr, 8)
    const xmOffset = 16
    xmHdr[0x0c] = xmOffset
    const xmKey = 0x5a
    xmHdr[0x0f] = xmKey
    const xmEnc = Buffer.from(plainMp3)
    for (let i = xmOffset; i < xmEnc.length; i++) {
      xmEnc[i] = ((xmEnc[i] ^ 0xff) + xmKey) & 0xff
    }
    const xmPath = join(tempDir, 'track.xm')
    await writeFile(xmPath, Buffer.concat([xmHdr, xmEnc]))
    const xmOut = join(tempDir, 'xm.mp3')
    await decryptAudioToFile({ inputPath: xmPath, outputPath: xmOut })
    expect((await readFile(xmOut)).equals(plainMp3)).toBe(true)

    // 4. QQ TM: .tm2 with QQMU header restores M4A; .tm0 plain ID3 MP3 must stay intact MP3!
    const plainM4a = Buffer.concat([
      Buffer.from([0x00, 0x00, 0x00, 0x20, 0x66, 0x74, 0x79, 0x70]),
      Buffer.from('M4A \x00\x00\x00\x00isom', 'ascii')
    ])
    const tm2Broken = Buffer.from(plainM4a)
    tm2Broken.write('QQMU\x00\x00\x00\x00', 0, 'ascii')
    const tm2Path = join(tempDir, 'track.tm2')
    await writeFile(tm2Path, tm2Broken)
    const tm2Probe = await probeEncryptedAudio(tm2Path)
    expect(tm2Probe.detectedContainer).toBe('m4a')
    const tm2Out = join(tempDir, 'tm2.m4a')
    const tm2Res = await decryptAudioToFile({ inputPath: tm2Path, outputPath: tm2Out })
    expect(tm2Res.sniffed.container).toBe('m4a')
    expect((await readFile(tm2Out)).equals(plainM4a)).toBe(true)

    const tm0Path = join(tempDir, 'track.tm0')
    await writeFile(tm0Path, plainMp3)
    const tm0Probe = await probeEncryptedAudio(tm0Path)
    expect(tm0Probe.detectedContainer).toBe('mp3')
    const tm0Out = join(tempDir, 'tm0.mp3')
    const tm0Res = await decryptAudioToFile({ inputPath: tm0Path, outputPath: tm0Out })
    expect(tm0Res.sniffed.container).toBe('mp3')
    expect((await readFile(tm0Out)).equals(plainMp3)).toBe(true)
  })
})
