import { describe, expect, it } from 'vitest'
import {
  imageBytesToDataUrl,
  sniffAudioContainer,
  sniffImageMime
} from '../src/main/tools/audio-process/sniffer'
import {
  injectFlacTagsBuffer,
  injectMp3TagsBuffer
} from '../src/main/tools/audio-process/tag-injector'
import { parseEKeyImportText } from '../src/shared/tools/audio-process/ekey-parser'

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
)

function buildMinimalFlac(audioPayload: Buffer): Buffer {
  // "fLaC" + last metadata block (STREAMINFO type=0, len=34) + audioPayload
  const hdr = Buffer.from([0x66, 0x4c, 0x61, 0x43, 0x80, 0x00, 0x00, 0x22])
  const streamInfo = Buffer.alloc(34)
  return Buffer.concat([hdr, streamInfo, audioPayload])
}

describe('audio sniffer & offline tag injector', () => {
  it('sniffs major audio container magic bytes accurately', () => {
    expect(sniffAudioContainer(Buffer.from('fLaC\x00\x00\x00\x22')).container).toBe('flac')
    expect(sniffAudioContainer(Buffer.from('ID3\x03\x00\x00')).container).toBe('mp3')
    expect(sniffAudioContainer(Buffer.from([0xff, 0xfb, 0x90, 0x00])).container).toBe('mp3')
    expect(sniffAudioContainer(Buffer.from([0xff, 0xf1, 0x50, 0x80])).container).toBe('aac')
    expect(sniffAudioContainer(Buffer.from('OggS\x00\x02vorbis')).container).toBe('ogg')
    expect(sniffAudioContainer(Buffer.from('OggS\x00\x02\x00\x00OpusHead')).container).toBe('opus')
    expect(sniffAudioContainer(Buffer.from('\x00\x00\x00\x20ftypM4A ')).container).toBe('m4a')
    expect(sniffAudioContainer(Buffer.from('RIFF\x24\x00\x00\x00WAVEfmt ')).container).toBe('wav')
    expect(sniffAudioContainer(Buffer.from('FORM\x00\x00\x00\x10AIFF')).container).toBe('aiff')
    expect(sniffAudioContainer(Buffer.from('MAC \x00\x00')).container).toBe('ape')
    expect(sniffAudioContainer(Buffer.from('wvpk\x00\x00')).container).toBe('wv')
    expect(
      sniffAudioContainer(Buffer.from([0x30, 0x26, 0xb2, 0x75, 0x8e, 0x66, 0xcf, 0x11])).container
    ).toBe('wma')
    expect(sniffAudioContainer(Buffer.from([0x01, 0x02, 0x03]), 'flac').container).toBe('flac')
  })

  it('sniffs image MIME types and converts to DataURL', () => {
    expect(sniffImageMime(TINY_PNG)).toBe('image/png')
    expect(sniffImageMime(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg')
    expect(sniffImageMime(Buffer.from('RIFF\x00\x00\x00\x00WEBP'))).toBe('image/webp')
    expect(sniffImageMime(Buffer.from([0x00, 0x01, 0x02]))).toBeNull()
    expect(imageBytesToDataUrl(TINY_PNG)?.startsWith('data:image/png;base64,')).toBe(true)
  })

  it('injects UTF-16 ID3v2.3 tags and APIC cover into raw MP3 without corrupting audio frames', () => {
    const rawMp3Frame = Buffer.from([0xff, 0xfb, 0x90, 0x64, 0xaa, 0xbb, 0xcc, 0xdd])
    const tagged = injectMp3TagsBuffer(rawMp3Frame, {
      tags: { title: '稻香', artist: '周杰伦', album: '魔杰座' },
      cover: TINY_PNG
    })

    expect(tagged.toString('ascii', 0, 3)).toBe('ID3')
    expect(tagged[3]).toBe(3) // ID3v2.3
    expect(tagged.includes(Buffer.from('TIT2', 'ascii'))).toBe(true)
    expect(tagged.includes(Buffer.from('TPE1', 'ascii'))).toBe(true)
    expect(tagged.includes(Buffer.from('TALB', 'ascii'))).toBe(true)
    expect(tagged.includes(Buffer.from('APIC', 'ascii'))).toBe(true)
    expect(tagged.includes(TINY_PNG)).toBe(true)
    // Original MP3 audio frame must remain intact at the end
    expect(tagged.subarray(tagged.length - rawMp3Frame.length).equals(rawMp3Frame)).toBe(true)

    // Re-running with same keys must be idempotent (no duplicate overwrite)
    const again = injectMp3TagsBuffer(tagged, {
      tags: { title: '不应覆盖', artist: '不应覆盖' },
      cover: TINY_PNG
    })
    expect(again.equals(tagged)).toBe(true)
  })

  it('preserves ID3v2.2 / unsync tags untouched and injects missing fields into ID3v2.4 NCM MP3s', () => {
    const rawAudio = Buffer.from([0xff, 0xfb, 0x90, 0x64, 0x11, 0x22, 0x33, 0x44])

    // 1. ID3v2.2 must NOT be stripped
    const id3v22 = Buffer.concat([
      Buffer.from('ID3', 'ascii'),
      Buffer.from([0x02, 0x00, 0x00, 0x00, 0x00, 0x00, 0x0a]),
      Buffer.from('TT2\x00\x00\x04\x00abc', 'ascii'),
      rawAudio
    ])
    const outV22 = injectMp3TagsBuffer(id3v22, { tags: { title: 'New' }, cover: TINY_PNG })
    expect(outV22.equals(id3v22)).toBe(true)

    // 2. Unsynchronized ID3v2.3 must NOT be stripped
    const unsyncV23 = Buffer.concat([
      Buffer.from('ID3', 'ascii'),
      Buffer.from([0x03, 0x00, 0x80, 0x00, 0x00, 0x00, 0x04]),
      Buffer.from([0xde, 0xad, 0xbe, 0xef]),
      rawAudio
    ])
    const outUnsync = injectMp3TagsBuffer(unsyncV23, { tags: { title: 'New' } })
    expect(outUnsync.equals(unsyncV23)).toBe(true)

    // 3. Standard ID3v2.4 header containing only TSSE (common in NCM MP3 streams) -> preserve TSSE & inject TIT2/APIC
    const tssePayload = Buffer.concat([Buffer.from([0x03]), Buffer.from('Lavf60', 'utf8')])
    const tsseHdr = Buffer.alloc(10)
    tsseHdr.write('TSSE', 0, 4, 'ascii')
    // Synchsafe 4-byte size (tssePayload.length = 7)
    tsseHdr[7] = tssePayload.length
    const v24Body = Buffer.concat([tsseHdr, tssePayload])
    const v24Hdr = Buffer.from([0x49, 0x44, 0x33, 0x04, 0x00, 0x00, 0x00, 0x00, 0x00, v24Body.length])
    const id3v24 = Buffer.concat([v24Hdr, v24Body, rawAudio])

    const injectedV24 = injectMp3TagsBuffer(id3v24, {
      tags: { title: '青花瓷', artist: '周杰伦' },
      cover: TINY_PNG
    })
    expect(injectedV24.toString('ascii', 0, 3)).toBe('ID3')
    expect(injectedV24[3]).toBe(3)
    expect(injectedV24.includes(Buffer.from('TSSE', 'ascii'))).toBe(true)
    expect(injectedV24.includes(Buffer.from('TIT2', 'ascii'))).toBe(true)
    expect(injectedV24.includes(Buffer.from('APIC', 'ascii'))).toBe(true)
    expect(injectedV24.includes(TINY_PNG)).toBe(true)
    expect(injectedV24.subarray(injectedV24.length - rawAudio.length).equals(rawAudio)).toBe(true)
  })

  it('injects VORBIS_COMMENT and PICTURE blocks into FLAC while keeping audio frames intact', () => {
    const audioPayload = Buffer.from([0xff, 0xf8, 0x69, 0x02, 0x11, 0x22, 0x33, 0x44])
    const flac = buildMinimalFlac(audioPayload)

    const tagged = injectFlacTagsBuffer(flac, {
      tags: { title: '晴天', artist: '周杰伦', album: '叶惠美' },
      cover: TINY_PNG
    })

    expect(tagged.toString('ascii', 0, 4)).toBe('fLaC')
    // STREAMINFO must no longer have isLast bit set
    expect(tagged[4] & 0x80).toBe(0)
    expect(tagged.includes(Buffer.from('TITLE=晴天', 'utf8'))).toBe(true)
    expect(tagged.includes(Buffer.from('ARTIST=周杰伦', 'utf8'))).toBe(true)
    expect(tagged.includes(Buffer.from('ALBUM=叶惠美', 'utf8'))).toBe(true)
    expect(tagged.includes(TINY_PNG)).toBe(true)
    // Verify metadata chain terminates cleanly right before audioPayload
    let pos = 4
    let blocks = 0
    while (pos < tagged.length) {
      const hdr = tagged[pos]
      const isLast = (hdr & 0x80) !== 0
      const len = (tagged[pos + 1] << 16) | (tagged[pos + 2] << 8) | tagged[pos + 3]
      pos += 4 + len
      blocks++
      if (isLast) break
    }
    expect(blocks).toBe(3) // STREAMINFO + VORBIS_COMMENT + PICTURE
    expect(tagged.subarray(pos).equals(audioPayload)).toBe(true)
  })

  it('parses external EKey maps from JSON objects, JSON arrays, and CSV/KV text', () => {
    const fromObj = parseEKeyImportText('{"a.mflac": "KEY_A", "hash123": "KEY_B"}')
    expect(fromObj.count).toBe(2)
    expect(fromObj.entries['a.mflac']).toBe('KEY_A')

    const fromArr = parseEKeyImportText('[{"filename":"b.mgg","ekey":"KEY_C"}]')
    expect(fromArr.count).toBe(1)
    expect(fromArr.entries['b.mgg']).toBe('KEY_C')

    const fromCsv = parseEKeyImportText('filename,ekey\n"c.mflac",KEY_D\nd.kwm=KEY_E\n# comment\n')
    expect(fromCsv.count).toBe(2)
    expect(fromCsv.entries['c.mflac']).toBe('KEY_D')
    expect(fromCsv.entries['d.kwm']).toBe('KEY_E')

    expect(parseEKeyImportText('').count).toBe(0)
    expect(parseEKeyImportText('{invalid json').error).toBeTruthy()
  })
})
