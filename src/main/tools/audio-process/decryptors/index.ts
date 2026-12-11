import { extname } from 'node:path'
import { ENCRYPTED_AUDIO_EXTENSIONS } from '@shared/tools/audio-process/manifest'
import { decryptKgmToFile, probeKgmFile } from './kgm'
import { decryptKwmToFile, probeKwmFile } from './kwm'
import { decryptNcmToFile, probeNcmFile } from './ncm'
import { decryptQmcToFile, probeQmcFile } from './qmc'
import { decryptTmToFile, probeTmFile } from './tm'
import type { DecryptToFileOptions, DecryptToFileResult, EncryptedProbeResult } from './types'
import { decryptUcToFile, probeUcFile } from './uc'
import { decryptXimalayaToFile, probeXimalayaFile } from './ximalaya'
import { decryptXmToFile, probeXmFile } from './xm'

const ENCRYPTED_EXT_SET = new Set<string>(ENCRYPTED_AUDIO_EXTENSIONS)

const QMC_EXT_SET = new Set<string>([
  '.qmc0',
  '.qmc2',
  '.qmc3',
  '.qmcflac',
  '.qmcogg',
  '.tkm',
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
  '.bkcape'
])

const TM_EXT_SET = new Set<string>(['.tm0', '.tm2', '.tm3', '.tm6'])
const KGM_EXT_SET = new Set<string>(['.kgm', '.kgma', '.vpr'])

export function isEncryptedAudioFile(filePath: string): boolean {
  const ext = extname(filePath).toLowerCase()
  return ENCRYPTED_EXT_SET.has(ext)
}

export async function probeEncryptedAudio(
  inputPath: string,
  ekey?: string,
  ekeyMap?: Record<string, string>
): Promise<EncryptedProbeResult> {
  const ext = extname(inputPath).toLowerCase()
  if (!ENCRYPTED_EXT_SET.has(ext)) {
    return {
      isEncrypted: false,
      unlockability: 'none'
    }
  }

  if (ext === '.ncm') {
    return probeNcmFile(inputPath)
  }
  if (ext === '.uc' || ext === '.uc!') {
    return probeUcFile(inputPath)
  }
  if (QMC_EXT_SET.has(ext)) {
    return probeQmcFile(inputPath, ekey, ekeyMap)
  }
  if (TM_EXT_SET.has(ext)) {
    return probeTmFile(inputPath)
  }
  if (ext === '.kwm') {
    return probeKwmFile(inputPath, ekey, ekeyMap)
  }
  if (KGM_EXT_SET.has(ext)) {
    return probeKgmFile(inputPath, ekey, ekeyMap)
  }
  if (ext === '.xm') {
    return probeXmFile(inputPath)
  }
  if (ext === '.x2m' || ext === '.x3m') {
    return probeXimalayaFile(inputPath)
  }

  return {
    isEncrypted: true,
    platform: 'unknown',
    platformLabel: `加密音频 (${ext})`,
    unlockability: 'unsupported-drm',
    unlockHint: `暂不支持的加密音频格式：${ext}`
  }
}

export async function decryptAudioToFile(
  opts: DecryptToFileOptions
): Promise<DecryptToFileResult> {
  const ext = extname(opts.inputPath).toLowerCase()

  if (ext === '.ncm') {
    return decryptNcmToFile(opts)
  }
  if (ext === '.uc' || ext === '.uc!') {
    return decryptUcToFile(opts)
  }
  if (QMC_EXT_SET.has(ext)) {
    return decryptQmcToFile(opts)
  }
  if (TM_EXT_SET.has(ext)) {
    return decryptTmToFile(opts)
  }
  if (ext === '.kwm') {
    return decryptKwmToFile(opts)
  }
  if (KGM_EXT_SET.has(ext)) {
    return decryptKgmToFile(opts)
  }
  if (ext === '.xm') {
    return decryptXmToFile(opts)
  }
  if (ext === '.x2m' || ext === '.x3m') {
    return decryptXimalayaToFile(opts)
  }

  throw new Error(`不支持解密该格式：${ext}`)
}
