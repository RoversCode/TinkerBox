import { z } from 'zod'
import { ConflictPolicySchema, OutputLocationModeSchema } from '../../core/task-types'
import type { ToolManifest } from '../../core/tool-manifest'

export const ENCRYPTED_AUDIO_EXTENSIONS = [
  // NetEase Cloud Music
  '.ncm',
  '.uc',
  '.uc!',
  // QQ Music & Moo Music (QMCv1 / QMCv2 / TM / BKC)
  '.qmc0',
  '.qmc2',
  '.qmc3',
  '.qmcflac',
  '.qmcogg',
  '.tkm',
  '.tm0',
  '.tm2',
  '.tm3',
  '.tm6',
  '.mflac',
  '.mflac0',
  '.mgg',
  '.mgg1',
  '.mggl',
  '.mmp4',
  '.bkcmp3',
  '.bkcflac',
  '.bkcm4a',
  '.bkcogg',
  '.bkcwma',
  '.bkcwav',
  '.bkcape',
  // Kuwo Music
  '.kwm',
  // Kugou Music
  '.kgm',
  '.kgma',
  '.vpr',
  // Xiami Music
  '.xm',
  // Ximalaya
  '.x2m',
  '.x3m'
] as const

export const STANDARD_AUDIO_EXTENSIONS = [
  '.mp3',
  '.flac',
  '.wav',
  '.m4a',
  '.aac',
  '.ogg',
  '.oga',
  '.opus',
  '.aiff',
  '.aif',
  '.wma',
  '.ape',
  '.wv',
  '.ac3',
  '.dts',
  '.amr',
  '.mka',
  '.caf',
  '.weba',
  '.webm',
  '.m4b',
  '.m4r',
  '.mp2'
] as const

export const AUDIO_ACCEPT_EXTENSIONS: string[] = [
  ...ENCRYPTED_AUDIO_EXTENSIONS,
  ...STANDARD_AUDIO_EXTENSIONS
]

export const AudioWorkflowModeSchema = z.enum(['unlock-only', 'convert'])
export type AudioWorkflowMode = z.infer<typeof AudioWorkflowModeSchema>

export const AudioOutputFormatSchema = z.enum([
  'mp3',
  'flac',
  'aac', // outputs .m4a (LGPL native AAC in M4A container)
  'wav',
  'opus',
  'ogg',
  'alac', // outputs .m4a (Apple Lossless)
  'aiff'
])
export type AudioOutputFormat = z.infer<typeof AudioOutputFormatSchema>

export const AudioSampleRateSchema = z.union([
  z.literal('original'),
  z.literal(8000),
  z.literal(12000),
  z.literal(16000),
  z.literal(22050),
  z.literal(24000),
  z.literal(32000),
  z.literal(44100),
  z.literal(48000),
  z.literal(88200),
  z.literal(96000),
  z.literal(192000)
])
export type AudioSampleRate = z.infer<typeof AudioSampleRateSchema>

export const AudioChannelsSchema = z.union([z.literal('original'), z.literal(1), z.literal(2)])
export type AudioChannels = z.infer<typeof AudioChannelsSchema>

export const AudioBitDepthSchema = z.enum(['original', '16', '24', '32f'])
export type AudioBitDepth = z.infer<typeof AudioBitDepthSchema>

export const AudioNamingPatternSchema = z.enum([
  'original',
  'artist-title',
  'title-artist'
])
export type AudioNamingPattern = z.infer<typeof AudioNamingPatternSchema>

export const AudioProcessOptionsSchema = z.object({
  workflowMode: AudioWorkflowModeSchema.default('unlock-only'),
  format: AudioOutputFormatSchema.default('mp3'),
  bitrateMode: z.enum(['cbr', 'vbr']).default('cbr'),
  bitrateKbps: z.number().int().min(32).max(512).default(320),
  mp3VbrQuality: z.number().int().min(0).max(9).default(0), // 0 = V0 (best)
  oggQuality: z.number().int().min(0).max(10).default(6), // 6 ≈ 192kbps
  flacCompression: z.number().int().min(0).max(12).default(5),
  sampleRate: AudioSampleRateSchema.default('original'),
  channels: AudioChannelsSchema.default('original'),
  bitDepth: AudioBitDepthSchema.default('original'),
  preserveMetadata: z.boolean().default(true),
  preserveCover: z.boolean().default(true),
  copyLyrics: z.boolean().default(true),
  normalizeLoudness: z.boolean().default(false),
  namingPattern: AudioNamingPatternSchema.default('original'),
  ekeyMap: z.record(z.string(), z.string()).optional(),
  outputMode: OutputLocationModeSchema.default('source-dir'),
  customOutputDir: z.string().default(''),
  conflictPolicy: ConflictPolicySchema.default('auto-rename'),
  filenameSuffix: z.string().default('')
})

export type AudioProcessOptions = z.infer<typeof AudioProcessOptionsSchema>

export type EncryptedAudioPlatform =
  | 'netease-ncm'
  | 'netease-uc'
  | 'qq-qmc1'
  | 'qq-qmc2'
  | 'qq-tm'
  | 'kuwo-kwm'
  | 'kugou-kgm'
  | 'kugou-vpr'
  | 'xiami-xm'
  | 'ximalaya'
  | 'unknown'

export type EncryptionUnlockability = 'none' | 'ready' | 'needs-ekey' | 'unsupported-drm'

export interface AudioTags {
  title?: string
  artist?: string
  album?: string
  year?: string
  track?: string
}

export interface AudioProbeResult {
  path: string
  name: string
  size: number
  isEncrypted: boolean
  encryptedPlatform?: EncryptedAudioPlatform
  encryptedLabel?: string
  unlockability: EncryptionUnlockability
  unlockHint?: string
  ekeyLookupKeys?: string[]
  detectedContainer?: string
  codec?: string
  durationSec?: number
  sampleRate?: number
  bitrateKbps?: number
  channels?: number
  bitDepth?: number
  tags?: AudioTags
  coverDataUrl?: string
  hasCover?: boolean
}

export interface AudioPreparePreviewRequest {
  filePath: string
  ekey?: string
}

export interface AudioPreparePreviewResponse {
  playablePath: string
  playableUrl: string
  container: string
}

export const audioProcessManifest: ToolManifest<typeof AudioProcessOptionsSchema> = {
  id: 'audio-process',
  name: '音频解锁与转码',
  shortName: '音频处理',
  description:
    '解锁网易云/QQ/酷狗/酷我/虾米等加密音乐无损直出，或自由转换 MP3/FLAC/WAV/M4A/Opus/OGG/ALAC 并自定义采样率与码率',
  category: 'media',
  icon: 'music',
  keywords: [
    'audio',
    'music',
    'ncm',
    'ncmdump',
    'uc',
    'qmc',
    'mflac',
    'mgg',
    'kgm',
    'kwm',
    'xm',
    'mp3',
    'flac',
    'wav',
    'aac',
    'm4a',
    'opus',
    'ogg',
    'alac',
    'aiff',
    'ffmpeg',
    '网易云',
    'QQ音乐',
    '酷狗',
    '酷我',
    '音乐解锁',
    '音频转换',
    '音频解码',
    '采样率',
    '码率'
  ],
  executionMode: 'file-batch',
  acceptExtensions: AUDIO_ACCEPT_EXTENSIONS,
  requiredDeps: ['ffmpeg', 'ffprobe'],
  optionsSchema: AudioProcessOptionsSchema
}
