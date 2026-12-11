import { open, stat } from 'node:fs/promises'
import { basename, extname } from 'node:path'
import type { DependencyId } from '@shared/core/tool-manifest'
import type { AudioProbeResult, AudioTags } from '@shared/tools/audio-process/manifest'
import { runProcess } from '../../core/process-runner'
import { isEncryptedAudioFile, probeEncryptedAudio } from './decryptors'
import { imageBytesToDataUrl, sniffAudioContainer } from './sniffer'

export interface FfprobeAudioMetadata {
  container?: string
  codec?: string
  durationSec?: number
  sampleRate?: number
  bitrateKbps?: number
  channels?: number
  bitDepth?: number
  tags?: AudioTags
  hasCover: boolean
  coverCodec?: string
}

interface RawFfprobeStream {
  codec_type?: string
  codec_name?: string
  sample_rate?: string
  channels?: number
  bits_per_raw_sample?: string
  bits_per_sample?: number
  bit_rate?: string
  duration?: string
  disposition?: {
    attached_pic?: number
  }
  tags?: Record<string, string>
}

interface RawFfprobeFormat {
  format_name?: string
  duration?: string
  bit_rate?: string
  tags?: Record<string, string>
}

interface RawFfprobeOutput {
  streams?: RawFfprobeStream[]
  format?: RawFfprobeFormat
}

function pickTag(
  tags: Record<string, string> | undefined,
  keys: string[]
): string | undefined {
  if (!tags) return undefined
  const lowerMap = new Map<string, string>()
  for (const [k, v] of Object.entries(tags)) {
    if (typeof v === 'string' && v.trim()) {
      lowerMap.set(k.toLowerCase(), v.trim())
    }
  }
  for (const key of keys) {
    const found = lowerMap.get(key.toLowerCase())
    if (found) return found
  }
  return undefined
}

function extractTagsFromFfprobe(
  formatTags?: Record<string, string>,
  streamTags?: Record<string, string>
): AudioTags | undefined {
  const merged = { ...(streamTags ?? {}), ...(formatTags ?? {}) }
  const title = pickTag(merged, ['title'])
  const artist = pickTag(merged, ['artist', 'album_artist', 'performer'])
  const album = pickTag(merged, ['album'])
  const year = pickTag(merged, ['date', 'year', 'creation_time'])
  const track = pickTag(merged, ['track', 'tracknumber'])

  if (!title && !artist && !album && !year && !track) {
    return undefined
  }
  return { title, artist, album, year, track }
}

function parsePositiveNumber(val: unknown): number | undefined {
  if (typeof val === 'number') {
    return Number.isFinite(val) && val > 0 ? val : undefined
  }
  if (typeof val === 'string') {
    const n = Number(val)
    return Number.isFinite(n) && n > 0 ? n : undefined
  }
  return undefined
}

export async function probeWithFfprobe(
  filePath: string,
  ffprobePath: string
): Promise<FfprobeAudioMetadata | null> {
  const res = await runProcess(
    ffprobePath,
    ['-v', 'quiet', '-print_format', 'json', '-show_format', '-show_streams', filePath],
    { timeoutMs: 8000 }
  )
  if (res.code !== 0 || !res.stdout.trim()) {
    return null
  }

  let parsed: RawFfprobeOutput
  try {
    parsed = JSON.parse(res.stdout) as RawFfprobeOutput
  } catch {
    return null
  }

  const streams = parsed.streams ?? []
  const audioStream = streams.find((s) => s.codec_type === 'audio')
  const picStream = streams.find(
    (s) => s.codec_type === 'video' && s.disposition?.attached_pic === 1
  )

  const durationSec =
    parsePositiveNumber(parsed.format?.duration) ?? parsePositiveNumber(audioStream?.duration)
  const rawBitrate =
    parsePositiveNumber(audioStream?.bit_rate) ?? parsePositiveNumber(parsed.format?.bit_rate)
  const bitrateKbps = rawBitrate ? Math.round(rawBitrate / 1000) : undefined
  const sampleRate = parsePositiveNumber(audioStream?.sample_rate)
  const channels = parsePositiveNumber(audioStream?.channels)
  const bitDepth =
    parsePositiveNumber(audioStream?.bits_per_raw_sample) ??
    parsePositiveNumber(audioStream?.bits_per_sample)

  const ext = extname(filePath).replace(/^\./, '').toLowerCase()
  const formatName = parsed.format?.format_name?.split(',')[0]?.toLowerCase()
  const container = ext || formatName

  return {
    container,
    codec: audioStream?.codec_name?.toLowerCase(),
    durationSec,
    sampleRate,
    bitrateKbps,
    channels,
    bitDepth,
    tags: extractTagsFromFfprobe(parsed.format?.tags, audioStream?.tags),
    hasCover: Boolean(picStream),
    coverCodec: picStream?.codec_name?.toLowerCase()
  }
}

export async function probeAudioFile(
  filePath: string,
  resolveBinary: (id: DependencyId) => Promise<string | null>,
  ekeyMap?: Record<string, string>
): Promise<AudioProbeResult> {
  const fileInfo = await stat(filePath)
  const name = basename(filePath)

  if (isEncryptedAudioFile(filePath)) {
    const enc = await probeEncryptedAudio(filePath, undefined, ekeyMap)
    return {
      path: filePath,
      name,
      size: fileInfo.size,
      isEncrypted: true,
      encryptedPlatform: enc.platform,
      encryptedLabel: enc.platformLabel,
      unlockability: enc.unlockability,
      unlockHint: enc.unlockHint,
      ekeyLookupKeys: enc.ekeyLookupKeys,
      detectedContainer: enc.detectedContainer,
      durationSec: enc.durationSec,
      bitrateKbps: enc.bitrateKbps,
      tags: enc.tags,
      coverDataUrl: enc.cover ? imageBytesToDataUrl(enc.cover) : undefined,
      hasCover: Boolean(enc.cover && enc.cover.length > 0)
    }
  }

  const ffprobePath = await resolveBinary('ffprobe')
  if (ffprobePath) {
    const meta = await probeWithFfprobe(filePath, ffprobePath).catch(() => null)
    if (meta) {
      return {
        path: filePath,
        name,
        size: fileInfo.size,
        isEncrypted: false,
        unlockability: 'none',
        detectedContainer: meta.container,
        codec: meta.codec,
        durationSec: meta.durationSec,
        sampleRate: meta.sampleRate,
        bitrateKbps: meta.bitrateKbps,
        channels: meta.channels,
        bitDepth: meta.bitDepth,
        tags: meta.tags,
        hasCover: meta.hasCover
      }
    }
  }

  // Fallback without ffprobe: sniff magic bytes from first 512 bytes
  let container = extname(filePath).replace(/^\./, '').toLowerCase() || 'audio'
  const fh = await open(filePath, 'r')
  try {
    const sample = Buffer.alloc(512)
    const { bytesRead } = await fh.read(sample, 0, 512, 0)
    container = sniffAudioContainer(sample.subarray(0, bytesRead), container).container
  } finally {
    await fh.close()
  }

  return {
    path: filePath,
    name,
    size: fileInfo.size,
    isEncrypted: false,
    unlockability: 'none',
    detectedContainer: container
  }
}
