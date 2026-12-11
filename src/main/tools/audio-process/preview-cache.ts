import { createHash } from 'node:crypto'
import { access, mkdir, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { extname, join } from 'node:path'
import type { DependencyId } from '@shared/core/tool-manifest'
import type { AudioPreparePreviewResponse } from '@shared/tools/audio-process/manifest'
import {
  buildTempPartPath,
  renameWithWinRetry,
  safeUnlink,
  writeAtomically
} from '../../core/output-resolver'
import { runProcess } from '../../core/process-runner'
import { decryptAudioToFile, isEncryptedAudioFile } from './decryptors'

const PREVIEW_CACHE_DIR = join(tmpdir(), 'tinkerbox-audio-preview')
const MAX_CACHED_PREVIEWS = 24

// Official prebuilt Electron ships open codecs only (proprietary_codecs=false):
// `.m4a` (AAC/ALAC) and `.aac` are intentionally excluded here so preview transcodes to MP3 when FFmpeg exists.
const CHROMIUM_NATIVE_AUDIO_EXTS = new Set([
  '.mp3',
  '.flac',
  '.wav',
  '.ogg',
  '.oga',
  '.opus',
  '.weba',
  '.webm'
])

const FALLBACK_DIRECT_EXTS = new Set(['.m4a', '.aac'])

const cachedFilesOrder: string[] = []
const cacheKeyToEntry = new Map<string, { path: string; container: string }>()
const inFlightPreviews = new Map<string, Promise<AudioPreparePreviewResponse>>()

function buildCacheKey(filePath: string, size: number, mtimeMs: number, ekey?: string): string {
  return createHash('sha256')
    .update(`${filePath}|${size}|${mtimeMs}|${ekey ?? ''}`)
    .digest('hex')
    .slice(0, 24)
}

async function fileReadable(filePath: string): Promise<boolean> {
  try {
    await access(filePath)
    return true
  } catch {
    return false
  }
}

async function trackCachedFile(cacheKey: string, filePath: string, container: string): Promise<void> {
  cacheKeyToEntry.set(cacheKey, { path: filePath, container })
  const idx = cachedFilesOrder.indexOf(cacheKey)
  if (idx !== -1) cachedFilesOrder.splice(idx, 1)
  cachedFilesOrder.push(cacheKey)

  while (cachedFilesOrder.length > MAX_CACHED_PREVIEWS) {
    const oldestKey = cachedFilesOrder.shift()
    if (!oldestKey) break
    const oldest = cacheKeyToEntry.get(oldestKey)
    cacheKeyToEntry.delete(oldestKey)
    if (oldest) {
      await safeUnlink(oldest.path)
    }
  }
}

async function transcodeToPreviewMp3(
  ffmpegPath: string,
  sourcePath: string,
  targetMp3Path: string
): Promise<void> {
  await writeAtomically(targetMp3Path, async (tempPath) => {
    const res = await runProcess(ffmpegPath, [
      '-nostdin',
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-i',
      sourcePath,
      '-vn',
      '-c:a',
      'libmp3lame',
      '-b:a',
      '192k',
      '-f',
      'mp3',
      tempPath
    ])
    if (res.code !== 0) {
      throw new Error('生成试听音频失败')
    }
  })
}

async function prepareUncachedPreview(params: {
  cacheKey: string
  filePath: string
  ext: string
  ekey?: string
  allowOutputPath: (p: string) => Promise<void>
  resolveBinary: (id: DependencyId) => Promise<string | null>
}): Promise<AudioPreparePreviewResponse> {
  const { cacheKey, filePath, ext, ekey, allowOutputPath, resolveBinary } = params
  await mkdir(PREVIEW_CACHE_DIR, { recursive: true })

  // Encrypted audio -> fast decrypt to unique temp file
  if (isEncryptedAudioFile(filePath)) {
    const stageRaw = buildTempPartPath(join(PREVIEW_CACHE_DIR, `${cacheKey}.raw`))
    try {
      const dec = await decryptAudioToFile({
        inputPath: filePath,
        outputPath: stageRaw,
        ekey
      })

      if (CHROMIUM_NATIVE_AUDIO_EXTS.has(dec.sniffed.extension)) {
        const finalPath = join(PREVIEW_CACHE_DIR, `${cacheKey}${dec.sniffed.extension}`)
        await renameWithWinRetry(stageRaw, finalPath)
        await allowOutputPath(finalPath)
        await trackCachedFile(cacheKey, finalPath, dec.sniffed.container)
        return {
          playablePath: finalPath,
          playableUrl: `local-media://file?path=${encodeURIComponent(finalPath)}`,
          container: dec.sniffed.container
        }
      }

      // Decrypted container is non-Chromium (e.g. m4a/aac/wma/ape) -> transcode preview via FFmpeg if available
      const ffmpegPath = await resolveBinary('ffmpeg')
      if (!ffmpegPath) {
        if (FALLBACK_DIRECT_EXTS.has(dec.sniffed.extension)) {
          const finalPath = join(PREVIEW_CACHE_DIR, `${cacheKey}${dec.sniffed.extension}`)
          await renameWithWinRetry(stageRaw, finalPath)
          await allowOutputPath(finalPath)
          await trackCachedFile(cacheKey, finalPath, dec.sniffed.container)
          return {
            playablePath: finalPath,
            playableUrl: `local-media://file?path=${encodeURIComponent(finalPath)}`,
            container: dec.sniffed.container
          }
        }
        throw new Error(
          `解密后格式为 ${dec.sniffed.container.toUpperCase()}，浏览器无法直接试听且未检测到 FFmpeg`
        )
      }

      const previewMp3 = join(PREVIEW_CACHE_DIR, `${cacheKey}.mp3`)
      await transcodeToPreviewMp3(ffmpegPath, stageRaw, previewMp3)
      await allowOutputPath(previewMp3)
      await trackCachedFile(cacheKey, previewMp3, 'mp3')
      return {
        playablePath: previewMp3,
        playableUrl: `local-media://file?path=${encodeURIComponent(previewMp3)}`,
        container: 'mp3'
      }
    } finally {
      await safeUnlink(stageRaw)
    }
  }

  // Non-encrypted format Electron cannot reliably play natively (e.g. .m4a / .aac / .wma / .ape / .aiff / .wv)
  const ffmpegPath = await resolveBinary('ffmpeg')
  if (!ffmpegPath) {
    if (FALLBACK_DIRECT_EXTS.has(ext)) {
      return {
        playablePath: filePath,
        playableUrl: `local-media://file?path=${encodeURIComponent(filePath)}`,
        container: ext.replace(/^\./, '')
      }
    }
    throw new Error(`浏览器无法直接播放 ${ext || '该格式'}，需要 FFmpeg 转码试听`)
  }

  const previewMp3 = join(PREVIEW_CACHE_DIR, `${cacheKey}.mp3`)
  await transcodeToPreviewMp3(ffmpegPath, filePath, previewMp3)
  await allowOutputPath(previewMp3)
  await trackCachedFile(cacheKey, previewMp3, 'mp3')
  return {
    playablePath: previewMp3,
    playableUrl: `local-media://file?path=${encodeURIComponent(previewMp3)}`,
    container: 'mp3'
  }
}

export async function prepareAudioPreviewFile(params: {
  filePath: string
  ekey?: string
  allowOutputPath: (p: string) => Promise<void>
  resolveBinary: (id: DependencyId) => Promise<string | null>
}): Promise<AudioPreparePreviewResponse> {
  const { filePath, ekey, allowOutputPath, resolveBinary } = params
  const ext = extname(filePath).toLowerCase()

  // Fast path: standard open-codec audio natively playable in Electron <audio>
  if (!isEncryptedAudioFile(filePath) && CHROMIUM_NATIVE_AUDIO_EXTS.has(ext)) {
    return {
      playablePath: filePath,
      playableUrl: `local-media://file?path=${encodeURIComponent(filePath)}`,
      container: ext.replace(/^\./, '')
    }
  }

  const info = await stat(filePath)
  const cacheKey = buildCacheKey(filePath, info.size, info.mtimeMs, ekey)
  const existing = cacheKeyToEntry.get(cacheKey)
  if (existing && (await fileReadable(existing.path))) {
    await allowOutputPath(existing.path)
    return {
      playablePath: existing.path,
      playableUrl: `local-media://file?path=${encodeURIComponent(existing.path)}`,
      container: existing.container
    }
  }

  // Deduplicate concurrent requests for the same cacheKey (e.g. React StrictMode double mount or rapid clicks)
  const inflight = inFlightPreviews.get(cacheKey)
  if (inflight) {
    return inflight
  }

  const promise = prepareUncachedPreview({
    cacheKey,
    filePath,
    ext,
    ekey,
    allowOutputPath,
    resolveBinary
  }).finally(() => {
    inFlightPreviews.delete(cacheKey)
  })

  inFlightPreviews.set(cacheKey, promise)
  return promise
}

export async function cleanupAudioPreviewCache(): Promise<void> {
  inFlightPreviews.clear()
  cachedFilesOrder.length = 0
  cacheKeyToEntry.clear()
  try {
    await rm(PREVIEW_CACHE_DIR, { recursive: true, force: true })
  } catch {
    // Ignore cleanup errors on shutdown
  }
}
