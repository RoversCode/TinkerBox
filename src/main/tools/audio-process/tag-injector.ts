import { readFile, writeFile } from 'node:fs/promises'
import type { AudioTags } from '@shared/tools/audio-process/manifest'
import { sniffImageMime } from './sniffer'

export interface TagInjectionInput {
  tags?: AudioTags
  cover?: Uint8Array
}

function encodeSynchsafeInt(value: number): Buffer {
  const out = Buffer.alloc(4)
  out[0] = (value >>> 21) & 0x7f
  out[1] = (value >>> 14) & 0x7f
  out[2] = (value >>> 7) & 0x7f
  out[3] = value & 0x7f
  return out
}

function decodeSynchsafeInt(buf: Buffer, offset: number): number {
  return (
    ((buf[offset] & 0x7f) << 21) |
    ((buf[offset + 1] & 0x7f) << 14) |
    ((buf[offset + 2] & 0x7f) << 7) |
    (buf[offset + 3] & 0x7f)
  )
}

function encodeUtf16LeWithBom(text: string): Buffer {
  return Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')])
}

function buildId3v23Frame(frameId: string, body: Buffer): Buffer {
  const header = Buffer.alloc(10)
  header.write(frameId, 0, 4, 'ascii')
  header.writeUInt32BE(body.length, 4)
  // Flags = 0x0000
  return Buffer.concat([header, body])
}

function buildId3v23TextFrame(frameId: string, value: string): Buffer {
  // Encoding 0x01 = UTF-16 with BOM (best cross-platform compatibility on Windows/macOS/car stereos)
  const payload = Buffer.concat([Buffer.from([0x01]), encodeUtf16LeWithBom(value)])
  return buildId3v23Frame(frameId, payload)
}

function buildId3v23ApicFrame(cover: Uint8Array, mime: string): Buffer {
  const mimeBuf = Buffer.from(mime, 'ascii')
  // Encoding 0x00 (ISO-8859-1) + mime + 0x00 + pictureType (0x03 Front Cover) + empty description 0x00 + image bytes
  const payload = Buffer.concat([
    Buffer.from([0x00]),
    mimeBuf,
    Buffer.from([0x00, 0x03, 0x00]),
    Buffer.from(cover)
  ])
  return buildId3v23Frame('APIC', payload)
}

interface ParsedId3v2 {
  totalHeaderSize: number
  frames: Map<string, Buffer>
  unparseable: boolean
}

function normalizeId3v24FrameToV23(id: string, body: Buffer): Buffer {
  // Convert ID3v2.4 UTF-8 (0x03) text frames to ID3v2.3 UTF-16LE w/ BOM (0x01)
  if (id.startsWith('T') && id !== 'TXXX' && body.length >= 1 && body[0] === 0x03) {
    const text = body.subarray(1).toString('utf8').replace(/\0+$/g, '')
    return buildId3v23TextFrame(id, text)
  }
  return buildId3v23Frame(id, body)
}

function parseExistingId3v2(data: Buffer): ParsedId3v2 | null {
  if (data.length < 10 || data.toString('ascii', 0, 3) !== 'ID3') {
    return null
  }
  const major = data[3]
  const flags = data[5]
  const tagSize = decodeSynchsafeInt(data, 6)
  const hasFooter = major === 4 && (flags & 0x10) !== 0
  const totalHeaderSize = Math.min(data.length, 10 + tagSize + (hasFooter ? 10 : 0))
  const frames = new Map<string, Buffer>()

  // Never strip/clobber unknown ID3 versions (e.g. ID3v2.2) or globally unsynchronized tags
  if ((major !== 3 && major !== 4) || (flags & 0x80) !== 0) {
    return { totalHeaderSize, frames, unparseable: true }
  }

  let pos = 10
  const end = Math.min(data.length, 10 + tagSize)
  if ((flags & 0x40) !== 0) {
    if (pos + 4 > end) {
      return { totalHeaderSize, frames, unparseable: true }
    }
    if (major === 3) {
      const extSize = data.readUInt32BE(pos)
      pos += 4 + extSize
    } else {
      // ID3v2.4 extended header size is synchsafe and includes the 4 size bytes
      const extSize = decodeSynchsafeInt(data, pos)
      if (extSize < 6) return { totalHeaderSize, frames, unparseable: true }
      pos += extSize
    }
  }

  while (pos + 10 <= end) {
    // Padding zeroes indicate end of frames
    if (data[pos] === 0) break

    const id = data.toString('ascii', pos, pos + 4)
    if (!/^[A-Z0-9]{4}$/.test(id)) {
      return { totalHeaderSize, frames, unparseable: true }
    }
    const frameSize =
      major === 4 ? decodeSynchsafeInt(data, pos + 4) : data.readUInt32BE(pos + 4)
    const frameFlagsLow = data[pos + 9]

    // Bail out safely if any frame uses compression, encryption, or per-frame unsynchronisation
    if (major === 3 && (frameFlagsLow & 0xc0) !== 0) {
      return { totalHeaderSize, frames, unparseable: true }
    }
    if (major === 4 && (frameFlagsLow & 0x0f) !== 0) {
      return { totalHeaderSize, frames, unparseable: true }
    }
    if (frameSize <= 0 || pos + 10 + frameSize > end) {
      return { totalHeaderSize, frames, unparseable: true }
    }

    if (!frames.has(id)) {
      const frameBody = data.subarray(pos + 10, pos + 10 + frameSize)
      // Complex v2.4 UTF-8 frames (TXXX/COMM/USLT) cannot be dropped raw into ID3v2.3 safely
      if (
        major === 4 &&
        (id === 'TXXX' || id === 'COMM' || id === 'USLT') &&
        frameBody.length > 0 &&
        frameBody[0] === 0x03
      ) {
        return { totalHeaderSize, frames, unparseable: true }
      }
      frames.set(
        id,
        major === 4
          ? normalizeId3v24FrameToV23(id, frameBody)
          : data.subarray(pos, pos + 10 + frameSize)
      )
    }
    pos += 10 + frameSize
  }

  return { totalHeaderSize, frames, unparseable: false }
}

/**
 * Injects missing ID3v2.3 metadata and/or front cover art into an MP3 buffer without re-encoding.
 * Existing tags/cover are preserved if already present; missing fields are filled from `input`.
 */
export function injectMp3TagsBuffer(mp3Data: Buffer, input: TagInjectionInput): Buffer {
  const tags = input.tags
  const cover = input.cover && input.cover.length > 0 ? input.cover : undefined
  const coverMime = cover ? sniffImageMime(cover) : null

  const hasTextTags = Boolean(tags?.title || tags?.artist || tags?.album || tags?.year || tags?.track)
  if (!hasTextTags && (!cover || !coverMime)) {
    return mp3Data
  }

  const existing = parseExistingId3v2(mp3Data)
  // If an existing tag cannot be parsed losslessly (e.g. ID3v2.2, unsync, compressed/encrypted frames),
  // preserve the original file untouched rather than stripping existing tags.
  if (existing?.unparseable) {
    return mp3Data
  }

  const frames = new Map<string, Buffer>(existing?.frames ?? [])
  let mutated = false

  const maybeSetText = (frameId: string, val?: string) => {
    const trimmed = val?.trim()
    if (!trimmed || frames.has(frameId)) return
    frames.set(frameId, buildId3v23TextFrame(frameId, trimmed))
    mutated = true
  }

  maybeSetText('TIT2', tags?.title)
  maybeSetText('TPE1', tags?.artist)
  maybeSetText('TALB', tags?.album)
  maybeSetText('TYER', tags?.year)
  maybeSetText('TRCK', tags?.track)

  if (cover && coverMime && !frames.has('APIC')) {
    frames.set('APIC', buildId3v23ApicFrame(cover, coverMime))
    mutated = true
  }

  if (!mutated) {
    return mp3Data
  }

  const allFrames = Buffer.concat(Array.from(frames.values()))
  const header = Buffer.concat([
    Buffer.from('ID3', 'ascii'),
    Buffer.from([0x03, 0x00, 0x00]), // v2.3.0, flags=0
    encodeSynchsafeInt(allFrames.length)
  ])

  const audioBody = existing ? mp3Data.subarray(existing.totalHeaderSize) : mp3Data
  return Buffer.concat([header, allFrames, audioBody])
}

interface FlacMetadataBlock {
  type: number
  data: Buffer
}

function parseFlacVorbisComments(blockData: Buffer): {
  vendor: string
  comments: Array<[string, string]>
} {
  if (blockData.length < 8) {
    return { vendor: 'TinkerBox', comments: [] }
  }
  let pos = 0
  const vendorLen = blockData.readUInt32LE(pos)
  pos += 4
  if (pos + vendorLen + 4 > blockData.length) {
    return { vendor: 'TinkerBox', comments: [] }
  }
  const vendor = blockData.toString('utf8', pos, pos + vendorLen)
  pos += vendorLen
  const count = blockData.readUInt32LE(pos)
  pos += 4
  const comments: Array<[string, string]> = []
  for (let i = 0; i < count; i++) {
    if (pos + 4 > blockData.length) break
    const len = blockData.readUInt32LE(pos)
    pos += 4
    if (pos + len > blockData.length) break
    const entry = blockData.toString('utf8', pos, pos + len)
    pos += len
    const eq = entry.indexOf('=')
    if (eq > 0) {
      comments.push([entry.slice(0, eq), entry.slice(eq + 1)])
    }
  }
  return { vendor: vendor || 'TinkerBox', comments }
}

function buildFlacVorbisCommentBlock(
  vendor: string,
  comments: Array<[string, string]>
): Buffer {
  const vendorBuf = Buffer.from(vendor, 'utf8')
  const parts: Buffer[] = []
  const vendorLen = Buffer.alloc(4)
  vendorLen.writeUInt32LE(vendorBuf.length, 0)
  parts.push(vendorLen, vendorBuf)

  const countBuf = Buffer.alloc(4)
  countBuf.writeUInt32LE(comments.length, 0)
  parts.push(countBuf)

  for (const [key, val] of comments) {
    const entryBuf = Buffer.from(`${key}=${val}`, 'utf8')
    const lenBuf = Buffer.alloc(4)
    lenBuf.writeUInt32LE(entryBuf.length, 0)
    parts.push(lenBuf, entryBuf)
  }

  return Buffer.concat(parts)
}

function buildFlacPictureBlock(cover: Uint8Array, mime: string): Buffer {
  const mimeBuf = Buffer.from(mime, 'ascii')
  const descBuf = Buffer.alloc(0)
  const out = Buffer.alloc(4 + 4 + mimeBuf.length + 4 + descBuf.length + 16 + 4 + cover.length)
  let pos = 0
  out.writeUInt32BE(3, pos) // Type 3: Cover (front)
  pos += 4
  out.writeUInt32BE(mimeBuf.length, pos)
  pos += 4
  mimeBuf.copy(out, pos)
  pos += mimeBuf.length
  out.writeUInt32BE(descBuf.length, pos)
  pos += 4
  // width, height, depth, indexed colors = 0 (allowed by FLAC spec)
  pos += 16
  out.writeUInt32BE(cover.length, pos)
  pos += 4
  Buffer.from(cover).copy(out, pos)
  return out
}

/**
 * Injects missing VORBIS_COMMENT metadata and/or PICTURE block into a FLAC buffer without re-encoding.
 */
export function injectFlacTagsBuffer(flacData: Buffer, input: TagInjectionInput): Buffer {
  if (flacData.length < 42 || flacData.toString('ascii', 0, 4) !== 'fLaC') {
    return flacData
  }

  const tags = input.tags
  const cover = input.cover && input.cover.length > 0 ? input.cover : undefined
  const coverMime = cover ? sniffImageMime(cover) : null

  const hasTextTags = Boolean(tags?.title || tags?.artist || tags?.album || tags?.year || tags?.track)
  if (!hasTextTags && (!cover || !coverMime)) {
    return flacData
  }

  const blocks: FlacMetadataBlock[] = []
  let pos = 4
  let foundLast = false

  while (pos + 4 <= flacData.length) {
    const headerByte = flacData[pos]
    const isLast = (headerByte & 0x80) !== 0
    const blockType = headerByte & 0x7f
    const blockLen = (flacData[pos + 1] << 16) | (flacData[pos + 2] << 8) | flacData[pos + 3]
    pos += 4
    if (pos + blockLen > flacData.length) {
      return flacData // Malformed metadata chain; leave intact
    }
    blocks.push({
      type: blockType,
      data: flacData.subarray(pos, pos + blockLen)
    })
    pos += blockLen
    if (isLast) {
      foundLast = true
      break
    }
  }

  if (!foundLast || blocks.length === 0) {
    return flacData
  }

  const audioFrames = flacData.subarray(pos)
  let mutated = false

  // Merge missing Vorbis comments (block type 4)
  if (hasTextTags) {
    const vcIdx = blocks.findIndex((b) => b.type === 4)
    const parsed =
      vcIdx >= 0
        ? parseFlacVorbisComments(blocks[vcIdx].data)
        : { vendor: 'TinkerBox', comments: [] as Array<[string, string]> }
    const existingKeys = new Set(parsed.comments.map(([k]) => k.toUpperCase()))

    const maybePush = (key: string, val?: string) => {
      const trimmed = val?.trim()
      if (!trimmed || existingKeys.has(key)) return
      parsed.comments.push([key, trimmed])
      existingKeys.add(key)
      mutated = true
    }

    maybePush('TITLE', tags?.title)
    maybePush('ARTIST', tags?.artist)
    maybePush('ALBUM', tags?.album)
    maybePush('DATE', tags?.year)
    maybePush('TRACKNUMBER', tags?.track)

    if (mutated) {
      const newVcData = buildFlacVorbisCommentBlock(parsed.vendor, parsed.comments)
      if (newVcData.length <= 0xffffff) {
        if (vcIdx >= 0) {
          blocks[vcIdx] = { type: 4, data: newVcData }
        } else {
          blocks.push({ type: 4, data: newVcData })
        }
      }
    }
  }

  // Add PICTURE block (block type 6) if none exists
  if (cover && coverMime && !blocks.some((b) => b.type === 6)) {
    const picBlock = buildFlacPictureBlock(cover, coverMime)
    if (picBlock.length <= 0xffffff) {
      blocks.push({ type: 6, data: picBlock })
      mutated = true
    }
  }

  if (!mutated) {
    return flacData
  }

  const serializedParts: Buffer[] = [Buffer.from('fLaC', 'ascii')]
  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i]
    const isLast = i === blocks.length - 1
    const len = block.data.length
    const hdr = Buffer.alloc(4)
    hdr[0] = (isLast ? 0x80 : 0x00) | (block.type & 0x7f)
    hdr[1] = (len >>> 16) & 0xff
    hdr[2] = (len >>> 8) & 0xff
    hdr[3] = len & 0xff
    serializedParts.push(hdr, block.data)
  }
  serializedParts.push(audioFrames)

  return Buffer.concat(serializedParts)
}

/**
 * In-place metadata & cover injector for decrypted MP3/FLAC files when doing zero-FFmpeg direct unlock.
 */
export async function injectAudioFileTags(
  filePath: string,
  container: string,
  input: TagInjectionInput
): Promise<boolean> {
  if (container !== 'mp3' && container !== 'flac') {
    return false
  }
  const hasAny =
    Boolean(input.tags?.title || input.tags?.artist || input.tags?.album || input.tags?.year || input.tags?.track) ||
    Boolean(input.cover && input.cover.length > 0)
  if (!hasAny) {
    return false
  }

  const raw = await readFile(filePath)
  const updated =
    container === 'mp3' ? injectMp3TagsBuffer(raw, input) : injectFlacTagsBuffer(raw, input)

  if (updated === raw) {
    return false
  }

  await writeFile(filePath, updated)
  return true
}
