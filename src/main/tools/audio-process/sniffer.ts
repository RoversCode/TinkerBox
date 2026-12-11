export interface SniffedAudioContainer {
  container: 'mp3' | 'flac' | 'ogg' | 'opus' | 'm4a' | 'wav' | 'aiff' | 'wma' | 'ape' | 'aac' | 'wv'
  extension: string
  mime: string
}

function matchesAt(buf: Uint8Array, offset: number, bytes: number[]): boolean {
  if (buf.length < offset + bytes.length) return false
  for (let i = 0; i < bytes.length; i++) {
    if (buf[offset + i] !== bytes[i]) return false
  }
  return true
}

function asciiAt(buf: Uint8Array, offset: number, text: string): boolean {
  if (buf.length < offset + text.length) return false
  for (let i = 0; i < text.length; i++) {
    if (buf[offset + i] !== text.charCodeAt(i)) return false
  }
  return true
}

/**
 * Sniffs the true audio container from the decrypted leading bytes (magic bytes).
 * Works reliably on streams as small as 64 bytes (pass up to 512 bytes for Ogg Opus/Vorbis distinction).
 */
export function sniffAudioContainer(
  header: Uint8Array,
  fallbackExt?: string
): SniffedAudioContainer {
  // FLAC: "fLaC"
  if (asciiAt(header, 0, 'fLaC')) {
    return { container: 'flac', extension: '.flac', mime: 'audio/flac' }
  }

  // MP3 with ID3v2 header: "ID3"
  if (asciiAt(header, 0, 'ID3')) {
    return { container: 'mp3', extension: '.mp3', mime: 'audio/mpeg' }
  }

  // Ogg container: "OggS" (distinguish Opus vs Vorbis)
  if (asciiAt(header, 0, 'OggS')) {
    const searchLen = Math.min(header.length, 256)
    const slice = Buffer.from(header.subarray(0, searchLen))
    if (slice.includes('OpusHead')) {
      return { container: 'opus', extension: '.opus', mime: 'audio/ogg; codecs=opus' }
    }
    return { container: 'ogg', extension: '.ogg', mime: 'audio/ogg' }
  }

  // WAV: "RIFF" .... "WAVE"
  if (asciiAt(header, 0, 'RIFF') && asciiAt(header, 8, 'WAVE')) {
    return { container: 'wav', extension: '.wav', mime: 'audio/wav' }
  }

  // AIFF / AIFC: "FORM" .... "AIFF" or "AIFC"
  if (
    asciiAt(header, 0, 'FORM') &&
    (asciiAt(header, 8, 'AIFF') || asciiAt(header, 8, 'AIFC'))
  ) {
    return { container: 'aiff', extension: '.aiff', mime: 'audio/aiff' }
  }

  // ISO Base Media (M4A / MP4): offset 4 == "ftyp"
  if (asciiAt(header, 4, 'ftyp')) {
    return { container: 'm4a', extension: '.m4a', mime: 'audio/mp4' }
  }

  // WMA (ASF GUID: 30 26 B2 75 8E 66 CF 11 A6 D9 00 AA 00 62 CE 6C)
  if (matchesAt(header, 0, [0x30, 0x26, 0xb2, 0x75, 0x8e, 0x66, 0xcf, 0x11])) {
    return { container: 'wma', extension: '.wma', mime: 'audio/x-ms-wma' }
  }

  // Monkey's Audio (APE): "MAC "
  if (asciiAt(header, 0, 'MAC ')) {
    return { container: 'ape', extension: '.ape', mime: 'audio/x-ape' }
  }

  // WavPack: "wvpk"
  if (asciiAt(header, 0, 'wvpk')) {
    return { container: 'wv', extension: '.wv', mime: 'audio/x-wavpack' }
  }

  // Raw ADTS AAC frame sync: 12-bit sync 0xFFF with layer bits == 00 (0xF0..0xF1 or 0xF8..0xF9)
  if (header.length >= 2 && header[0] === 0xff && (header[1] & 0xf6) === 0xf0) {
    return { container: 'aac', extension: '.aac', mime: 'audio/aac' }
  }

  // Raw MPEG Layer III frame sync (MP3 without ID3): 11-bit sync 0xFFE + non-zero layer (01 for Layer III)
  if (header.length >= 2 && header[0] === 0xff && (header[1] & 0xe0) === 0xe0) {
    const layer = (header[1] >> 1) & 0x03
    if (layer === 1 || layer === 2 || layer === 3) {
      return { container: 'mp3', extension: '.mp3', mime: 'audio/mpeg' }
    }
  }

  // Fallback based on caller hint
  const norm = (fallbackExt ?? '').replace(/^\./, '').toLowerCase()
  switch (norm) {
    case 'flac':
      return { container: 'flac', extension: '.flac', mime: 'audio/flac' }
    case 'ogg':
      return { container: 'ogg', extension: '.ogg', mime: 'audio/ogg' }
    case 'opus':
      return { container: 'opus', extension: '.opus', mime: 'audio/ogg; codecs=opus' }
    case 'm4a':
    case 'mp4':
      return { container: 'm4a', extension: '.m4a', mime: 'audio/mp4' }
    case 'wav':
      return { container: 'wav', extension: '.wav', mime: 'audio/wav' }
    case 'aiff':
    case 'aif':
      return { container: 'aiff', extension: '.aiff', mime: 'audio/aiff' }
    case 'wma':
      return { container: 'wma', extension: '.wma', mime: 'audio/x-ms-wma' }
    case 'ape':
      return { container: 'ape', extension: '.ape', mime: 'audio/x-ape' }
    case 'aac':
      return { container: 'aac', extension: '.aac', mime: 'audio/aac' }
    default:
      return { container: 'mp3', extension: '.mp3', mime: 'audio/mpeg' }
  }
}

export function sniffImageMime(data: Uint8Array): 'image/png' | 'image/jpeg' | 'image/webp' | null {
  if (matchesAt(data, 0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return 'image/png'
  }
  if (matchesAt(data, 0, [0xff, 0xd8, 0xff])) {
    return 'image/jpeg'
  }
  if (asciiAt(data, 0, 'RIFF') && asciiAt(data, 8, 'WEBP')) {
    return 'image/webp'
  }
  return null
}

export function imageBytesToDataUrl(data: Uint8Array): string | undefined {
  if (!data || data.length === 0) return undefined
  const mime = sniffImageMime(data)
  if (!mime) return undefined
  return `data:${mime};base64,${Buffer.from(data).toString('base64')}`
}
