import type {
  AudioTags,
  EncryptedAudioPlatform,
  EncryptionUnlockability
} from '@shared/tools/audio-process/manifest'
import type { SniffedAudioContainer } from '../sniffer'

export interface EncryptedProbeResult {
  isEncrypted: boolean
  platform?: EncryptedAudioPlatform
  platformLabel?: string
  unlockability: EncryptionUnlockability
  unlockHint?: string
  ekeyLookupKeys?: string[]
  detectedContainer?: string
  durationSec?: number
  bitrateKbps?: number
  tags?: AudioTags
  cover?: Uint8Array
}

export interface DecryptToFileOptions {
  inputPath: string
  outputPath: string
  ekey?: string
  ekeyMap?: Record<string, string>
  signal?: AbortSignal
  onProgress?: (fraction: number) => void
}

export interface DecryptToFileResult {
  platform: EncryptedAudioPlatform
  platformLabel: string
  sniffed: SniffedAudioContainer
  tags?: AudioTags
  cover?: Uint8Array
  durationSec?: number
  bitrateKbps?: number
}
