import type {
  AudioBitDepth,
  AudioOutputFormat,
  AudioProcessOptions,
  AudioSampleRate,
  AudioTags
} from '@shared/tools/audio-process/manifest'
import { runProcess } from '../../core/process-runner'

export interface AudioFormatSpec {
  format: AudioOutputFormat
  extension: string
  muxer: string
  lossless: boolean
  supportsAttachedPic: boolean
  validSampleRates?: readonly number[]
  maxSampleRate?: number
}

const OPUS_SAMPLE_RATES = [8000, 12000, 16000, 24000, 48000] as const
const MP3_SAMPLE_RATES = [8000, 11025, 12000, 16000, 22050, 24000, 32000, 44100, 48000] as const
const AAC_SAMPLE_RATES = [
  8000, 11025, 12000, 16000, 22050, 24000, 32000, 44100, 48000, 64000, 88200, 96000
] as const

export const AUDIO_FORMAT_SPECS: Record<AudioOutputFormat, AudioFormatSpec> = {
  mp3: {
    format: 'mp3',
    extension: '.mp3',
    muxer: 'mp3',
    lossless: false,
    supportsAttachedPic: true,
    validSampleRates: MP3_SAMPLE_RATES,
    maxSampleRate: 48000
  },
  flac: {
    format: 'flac',
    extension: '.flac',
    muxer: 'flac',
    lossless: true,
    supportsAttachedPic: true
  },
  aac: {
    format: 'aac',
    extension: '.m4a',
    muxer: 'ipod',
    lossless: false,
    supportsAttachedPic: true,
    validSampleRates: AAC_SAMPLE_RATES,
    maxSampleRate: 96000
  },
  alac: {
    format: 'alac',
    extension: '.m4a',
    muxer: 'ipod',
    lossless: true,
    supportsAttachedPic: true
  },
  wav: {
    format: 'wav',
    extension: '.wav',
    muxer: 'wav',
    lossless: true,
    supportsAttachedPic: false
  },
  aiff: {
    format: 'aiff',
    extension: '.aiff',
    muxer: 'aiff',
    lossless: true,
    supportsAttachedPic: true
  },
  ogg: {
    format: 'ogg',
    extension: '.ogg',
    muxer: 'ogg',
    lossless: false,
    supportsAttachedPic: false
  },
  opus: {
    format: 'opus',
    extension: '.opus',
    muxer: 'opus',
    lossless: false,
    supportsAttachedPic: false,
    validSampleRates: OPUS_SAMPLE_RATES,
    maxSampleRate: 48000
  }
}

export interface ResolveSampleRateContext {
  normalizeLoudness?: boolean
  bitrateMode?: 'cbr' | 'vbr'
}

function snapToValidSampleRate(rate: number, validRates: readonly number[]): number {
  const maxRate = validRates[validRates.length - 1]
  if (rate >= maxRate) return maxRate
  for (const valid of validRates) {
    if (rate <= valid) return valid
  }
  return maxRate
}

export function resolveSafeSampleRate(
  format: AudioOutputFormat,
  requested: AudioSampleRate,
  sourceSampleRate?: number,
  ctx?: ResolveSampleRateContext
): number | undefined {
  // FFmpeg's loudnorm filter internally upsamples output to 192 kHz, so when loudnorm is enabled
  // we MUST explicitly pass `-ar` to prevent accidental 192 kHz bloat or codec crashes (AAC/MP3/OGG).
  const forceExplicit = Boolean(ctx?.normalizeLoudness)
  const effectiveInput =
    requested === 'original' ? (sourceSampleRate ?? (forceExplicit ? 48000 : undefined)) : requested

  if (format === 'opus') {
    if (!effectiveInput) return undefined
    const mapped = snapToValidSampleRate(effectiveInput, OPUS_SAMPLE_RATES)
    if (requested !== 'original' || forceExplicit || mapped !== sourceSampleRate) {
      return mapped
    }
    return undefined
  }

  if (format === 'mp3') {
    if (!effectiveInput) return undefined
    const mapped = snapToValidSampleRate(effectiveInput, MP3_SAMPLE_RATES)
    if (requested !== 'original' || forceExplicit || mapped !== sourceSampleRate) {
      return mapped
    }
    return undefined
  }

  if (format === 'aac') {
    if (!effectiveInput) return undefined
    const mapped = snapToValidSampleRate(effectiveInput, AAC_SAMPLE_RATES)
    if (requested !== 'original' || forceExplicit || mapped !== sourceSampleRate) {
      return mapped
    }
    return undefined
  }

  if (format === 'ogg') {
    if (!effectiveInput) return undefined
    // libvorbis ABR/CBR rate-management templates only support <= 48 kHz (setup_X > 50 kHz fails with OV_EIMPL)
    const maxCbrRate = ctx?.bitrateMode === 'cbr' ? 48000 : 192000
    const clamped = Math.min(effectiveInput, maxCbrRate)
    if (requested !== 'original' || forceExplicit || clamped !== sourceSampleRate) {
      return clamped
    }
    return undefined
  }

  if (requested !== 'original' || forceExplicit) {
    return effectiveInput
  }
  return undefined
}

function resolvePcmCodec(format: 'wav' | 'aiff', bitDepth: AudioBitDepth): string {
  if (format === 'wav') {
    if (bitDepth === '24') return 'pcm_s24le'
    if (bitDepth === '32f') return 'pcm_f32le'
    return 'pcm_s16le'
  }
  // AIFF uses big-endian PCM
  if (bitDepth === '24') return 'pcm_s24be'
  return 'pcm_s16be'
}

/**
 * Computes safe libvorbis CBR bitrate or falls back to VBR quality when `(sampleRate, channels)`
 * falls outside libvorbis's compiled ABR rate-management templates (prevents `vorbis_encode_init` OV_EIMPL).
 */
export function resolveLibvorbisCbrSetting(
  requestedKbps: number,
  effectiveSampleRate: number,
  effectiveChannels: number
): { mode: 'abr'; bitrateKbps: number } | { mode: 'vbr'; quality: number } {
  if (effectiveChannels < 1 || effectiveChannels > 2 || effectiveSampleRate < 22050 || effectiveSampleRate > 48000) {
    const approxQ = Math.max(0, Math.min(10, Math.round(((requestedKbps - 48) / 272) * 9)))
    return { mode: 'vbr', quality: approxQ }
  }

  const isMono = effectiveChannels === 1
  let minKbps: number
  let maxKbps: number
  if (effectiveSampleRate >= 40000) {
    minKbps = isMono ? 48 : 64
    maxKbps = isMono ? 192 : 320
  } else if (effectiveSampleRate >= 30000) {
    minKbps = isMono ? 32 : 48
    maxKbps = isMono ? 128 : 240
  } else {
    minKbps = isMono ? 32 : 48
    maxKbps = isMono ? 96 : 160
  }

  return {
    mode: 'abr',
    bitrateKbps: Math.max(minKbps, Math.min(maxKbps, Math.round(requestedKbps)))
  }
}

const encoderCache = new Map<string, Set<string>>()

export async function detectFfmpegAudioEncoders(ffmpegPath: string): Promise<Set<string>> {
  const cached = encoderCache.get(ffmpegPath)
  if (cached) return cached

  const encoders = new Set<string>()
  try {
    const res = await runProcess(ffmpegPath, ['-hide_banner', '-encoders'], { timeoutMs: 5000 })
    if (res.code === 0) {
      for (const line of res.stdout.split(/\r?\n/)) {
        // Lines look like: " A....D libmp3lame           ..."
        const match = /^\s*A[A-Z.]{5}\s+([a-zA-Z0-9_]+)\s/.exec(line)
        if (match) {
          encoders.add(match[1])
        }
      }
    }
  } catch {
    // Fallback to empty set -> caller treats as default encoder availability
  }

  if (encoders.size > 0) {
    encoderCache.set(ffmpegPath, encoders)
  }
  return encoders
}

export interface BuildFfmpegArgsInput {
  inputPath: string
  outputTempPath: string
  options: AudioProcessOptions
  sourceSampleRate?: number
  sourceChannels?: number
  sourceHasAttachedPic?: boolean
  sourceCoverCodec?: string
  coverImagePath?: string
  coverImageMime?: 'image/png' | 'image/jpeg' | 'image/webp'
  extraTags?: AudioTags
  availableEncoders?: Set<string>
}

export function buildFfmpegTranscodeArgs(input: BuildFfmpegArgsInput): string[] {
  const { options } = input
  const spec = AUDIO_FORMAT_SPECS[options.format]
  const args: string[] = [
    '-nostdin',
    '-hide_banner',
    '-loglevel',
    'error',
    '-y',
    '-i',
    input.inputPath
  ]

  const useExternalCover = Boolean(
    options.preserveCover && spec.supportsAttachedPic && input.coverImagePath
  )
  const useSourceCover = Boolean(
    options.preserveCover &&
      spec.supportsAttachedPic &&
      !useExternalCover &&
      input.sourceHasAttachedPic
  )

  if (useExternalCover && input.coverImagePath) {
    args.push('-i', input.coverImagePath)
  }

  // Always map the primary audio stream
  args.push('-map', '0:a:0')

  if (useExternalCover) {
    const safeExternalCopy =
      input.coverImageMime === 'image/png' ||
      input.coverImageMime === 'image/jpeg' ||
      (!input.coverImageMime && /\.(png|jpe?g)$/i.test(input.coverImagePath ?? ''))
    args.push(
      '-map',
      '1:v:0',
      '-c:v',
      safeExternalCopy ? 'copy' : 'mjpeg',
      '-disposition:v:0',
      'attached_pic'
    )
  } else if (useSourceCover) {
    const safeCoverCopy =
      !input.sourceCoverCodec ||
      input.sourceCoverCodec === 'mjpeg' ||
      input.sourceCoverCodec === 'png'
    args.push(
      '-map',
      '0:v:0?',
      '-c:v',
      safeCoverCopy ? 'copy' : 'mjpeg',
      '-disposition:v:0',
      'attached_pic'
    )
  } else {
    args.push('-vn')
  }

  // Metadata mapping
  if (options.preserveMetadata) {
    args.push('-map_metadata', '0')
    if (input.extraTags?.title) args.push('-metadata', `title=${input.extraTags.title}`)
    if (input.extraTags?.artist) args.push('-metadata', `artist=${input.extraTags.artist}`)
    if (input.extraTags?.album) args.push('-metadata', `album=${input.extraTags.album}`)
    if (input.extraTags?.year) args.push('-metadata', `date=${input.extraTags.year}`)
    if (input.extraTags?.track) args.push('-metadata', `track=${input.extraTags.track}`)
  } else {
    args.push('-map_metadata', '-1')
  }

  // Safe sample rate clamping (computed ahead so OGG libvorbis CBR bounds use effective rate)
  const targetSampleRate = resolveSafeSampleRate(
    options.format,
    options.sampleRate,
    input.sourceSampleRate,
    {
      normalizeLoudness: options.normalizeLoudness,
      bitrateMode: options.bitrateMode
    }
  )

  let forceChannels: number | undefined =
    options.channels !== 'original' ? options.channels : undefined

  const hasEncoder = (name: string): boolean =>
    !input.availableEncoders || input.availableEncoders.size === 0 || input.availableEncoders.has(name)

  // Audio codec & bitrate / bit-depth / compression settings
  switch (options.format) {
    case 'mp3':
      args.push('-c:a', 'libmp3lame')
      if (options.bitrateMode === 'vbr') {
        args.push('-q:a', String(options.mp3VbrQuality))
      } else {
        args.push('-b:a', `${options.bitrateKbps}k`)
      }
      args.push('-id3v2_version', '3')
      break

    case 'flac':
      args.push('-c:a', 'flac', '-compression_level', String(options.flacCompression))
      if (options.bitDepth === '16') {
        args.push('-sample_fmt', 's16')
      } else if (options.bitDepth === '24' || options.bitDepth === '32f') {
        args.push('-sample_fmt', 's32', '-bits_per_raw_sample', '24')
      }
      break

    case 'aac':
      args.push('-c:a', 'aac', '-b:a', `${options.bitrateKbps}k`, '-movflags', '+faststart')
      break

    case 'alac':
      args.push('-c:a', 'alac', '-movflags', '+faststart')
      if (options.bitDepth === '16') {
        args.push('-sample_fmt', 's16p')
      } else if (options.bitDepth === '24' || options.bitDepth === '32f') {
        args.push('-sample_fmt', 's32p')
      }
      break

    case 'wav':
      args.push('-c:a', resolvePcmCodec('wav', options.bitDepth))
      if (options.preserveMetadata) {
        args.push('-write_id3v2', '1')
      }
      break

    case 'aiff':
      args.push('-c:a', resolvePcmCodec('aiff', options.bitDepth))
      // AIFF requires ID3v2 header enabled whenever either metadata OR attached_pic cover is mapped
      if (options.preserveMetadata || useExternalCover || useSourceCover) {
        args.push('-write_id3v2', '1')
      }
      break

    case 'ogg': {
      if (hasEncoder('libvorbis')) {
        args.push('-c:a', 'libvorbis')
        if (options.bitrateMode === 'vbr') {
          args.push('-q:a', String(options.oggQuality))
        } else {
          const effRate = targetSampleRate ?? input.sourceSampleRate ?? 48000
          const effChannels =
            options.channels === 'original' ? (input.sourceChannels ?? 2) : options.channels
          const vorbisCfg = resolveLibvorbisCbrSetting(options.bitrateKbps, effRate, effChannels)
          if (vorbisCfg.mode === 'abr') {
            args.push('-b:a', `${vorbisCfg.bitrateKbps}k`)
          } else {
            args.push('-q:a', String(vorbisCfg.quality))
          }
        }
      } else {
        // Fallback for FFmpeg builds without libvorbis (e.g. Homebrew FFmpeg 8.x):
        // native FFmpeg vorbis encoder only supports 2 channels.
        const nativeKbps =
          options.bitrateMode === 'vbr'
            ? Math.max(64, Math.min(320, 64 + options.oggQuality * 24))
            : Math.max(64, Math.min(320, options.bitrateKbps))
        args.push('-c:a', 'vorbis', '-strict', '-2', '-b:a', `${nativeKbps}k`)
        forceChannels = 2
      }
      break
    }

    case 'opus':
      if (hasEncoder('libopus')) {
        args.push('-c:a', 'libopus', '-b:a', `${options.bitrateKbps}k`)
      } else {
        args.push('-c:a', 'opus', '-strict', '-2', '-b:a', `${options.bitrateKbps}k`)
      }
      break
  }

  if (targetSampleRate) {
    args.push('-ar', String(targetSampleRate))
  }

  if (forceChannels !== undefined) {
    args.push('-ac', String(forceChannels))
  }

  // Optional EBU R128 loudness normalization
  if (options.normalizeLoudness) {
    args.push('-af', 'loudnorm=I=-16:TP=-1.5:LRA=11')
  }

  // Progress output + explicit muxer (mandatory because writeAtomically uses `.part.<id>.tmp`)
  args.push('-progress', 'pipe:1', '-nostats', '-f', spec.muxer, input.outputTempPath)

  return args
}

/**
 * Parses a single line from `ffmpeg -progress pipe:1`.
 * Returns elapsed microseconds if the line contains a valid non-negative timestamp.
 */
export function parseFfmpegProgressLine(line: string): {
  outTimeUs?: number
  done?: boolean
} {
  const trimmed = line.trim()
  if (trimmed === 'progress=end') {
    return { done: true }
  }
  if (trimmed.startsWith('out_time_us=')) {
    const raw = trimmed.slice('out_time_us='.length).trim()
    if (!raw || raw === 'N/A') return {}
    const value = Number(raw)
    if (Number.isFinite(value) && value >= 0) {
      return { outTimeUs: value }
    }
  }
  return {}
}

export interface RunFfmpegTranscodeParams extends BuildFfmpegArgsInput {
  ffmpegPath: string
  durationSec?: number
  signal?: AbortSignal
  onProgress?: (fraction: number) => void
}

export async function runFfmpegTranscode(params: RunFfmpegTranscodeParams): Promise<void> {
  const availableEncoders =
    params.availableEncoders ?? (await detectFfmpegAudioEncoders(params.ffmpegPath))
  const args = buildFfmpegTranscodeArgs({ ...params, availableEncoders })
  const durationUs =
    params.durationSec && params.durationSec > 0 ? params.durationSec * 1_000_000 : 0
  let maxFraction = 0

  const result = await runProcess(params.ffmpegPath, args, {
    signal: params.signal,
    onStdoutLine: (line) => {
      const parsed = parseFfmpegProgressLine(line)
      if (parsed.done) {
        maxFraction = 1
        params.onProgress?.(1)
        return
      }
      if (parsed.outTimeUs !== undefined && durationUs > 0) {
        const next = Math.min(0.99, Math.max(maxFraction, parsed.outTimeUs / durationUs))
        if (next > maxFraction) {
          maxFraction = next
          params.onProgress?.(next)
        }
      }
    }
  })

  if (result.code !== 0) {
    const stderrTail = result.stderr
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .slice(-4)
      .join(' | ')
    throw new Error(
      stderrTail
        ? `FFmpeg 转码失败：${stderrTail}`
        : `FFmpeg 转码失败（退出码 ${result.code ?? 'unknown'}）`
    )
  }
}
