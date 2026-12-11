import { copyFile, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { TaskOutputArtifact } from '@shared/core/task-types'
import {
  AudioProcessOptionsSchema,
  type AudioNamingPattern,
  type AudioProcessOptions,
  type AudioTags
} from '@shared/tools/audio-process/manifest'
import {
  buildTempPartPath,
  fileExists,
  getStemWithoutExt,
  renameWithWinRetry,
  reserveTargetFilePath,
  resolveAndEnsureOutputDir,
  safeUnlink,
  sanitizeFilenameSegment,
  writeAtomically
} from '../../core/output-resolver'
import type { TaskExecutionContext } from '../../core/tool-handler'
import { decryptAudioToFile, isEncryptedAudioFile } from './decryptors'
import { AUDIO_FORMAT_SPECS, runFfmpegTranscode } from './ffmpeg-transcoder'
import { probeWithFfprobe } from './probe'
import { sniffImageMime } from './sniffer'
import { injectAudioFileTags } from './tag-injector'

export function resolveAudioBaseName(
  inputPath: string,
  pattern: AudioNamingPattern,
  suffix: string,
  tags?: AudioTags
): string {
  const fallbackStem = getStemWithoutExt(inputPath)
  const cleanTitle = tags?.title?.trim()
  const cleanArtist = tags?.artist?.trim()

  let stem = fallbackStem
  if (pattern === 'artist-title') {
    if (cleanArtist && cleanTitle) {
      stem = `${cleanArtist} - ${cleanTitle}`
    } else if (cleanTitle) {
      stem = cleanTitle
    }
  } else if (pattern === 'title-artist') {
    if (cleanTitle && cleanArtist) {
      stem = `${cleanTitle} - ${cleanArtist}`
    } else if (cleanTitle) {
      stem = cleanTitle
    }
  }

  const cleanSuffix = suffix.trim()
  return sanitizeFilenameSegment(`${stem}${cleanSuffix}`, fallbackStem || 'audio')
}

async function maybeCopyCompanionLyrics(
  inputPath: string,
  outputAudioPath: string,
  options: AudioProcessOptions
): Promise<string | undefined> {
  if (!options.copyLyrics) return undefined

  const sourceDir = dirname(inputPath)
  const sourceStem = getStemWithoutExt(inputPath)
  const sourceLrc = join(sourceDir, `${sourceStem}.lrc`)
  if (!(await fileExists(sourceLrc))) {
    return undefined
  }

  const outDir = dirname(outputAudioPath)
  const outStem = getStemWithoutExt(outputAudioPath)
  const targetLrc = join(outDir, `${outStem}.lrc`)

  // Same path -> nothing to copy
  if (
    process.platform === 'linux'
      ? sourceLrc === targetLrc
      : sourceLrc.toLowerCase() === targetLrc.toLowerCase()
  ) {
    return undefined
  }

  if (options.conflictPolicy === 'skip' && (await fileExists(targetLrc))) {
    return undefined
  }

  const reserved = await reserveTargetFilePath({
    outputDir: outDir,
    baseName: outStem,
    extension: '.lrc',
    conflictPolicy: options.conflictPolicy
  })
  try {
    if (reserved.skipped) return undefined
    await copyFile(sourceLrc, reserved.targetPath)
    return reserved.targetPath
  } catch {
    // Non-fatal: lyrics copy failure must not fail audio conversion
    return undefined
  } finally {
    reserved.release()
  }
}

function mergeTags(primary?: AudioTags, fallback?: AudioTags): AudioTags | undefined {
  if (!primary && !fallback) return undefined
  const merged: AudioTags = {
    title: primary?.title || fallback?.title,
    artist: primary?.artist || fallback?.artist,
    album: primary?.album || fallback?.album,
    year: primary?.year || fallback?.year,
    track: primary?.track || fallback?.track
  }
  if (!merged.title && !merged.artist && !merged.album && !merged.year && !merged.track) {
    return undefined
  }
  return merged
}

export async function processAudioFile(
  inputPath: string,
  rawOptions: Record<string, unknown>,
  ctx: TaskExecutionContext
): Promise<TaskOutputArtifact> {
  const options = AudioProcessOptionsSchema.parse(rawOptions)
  const inputStat = await stat(inputPath)
  const isEncrypted = isEncryptedAudioFile(inputPath)

  const outputDir = await resolveAndEnsureOutputDir({
    inputPath,
    outputMode: options.outputMode,
    customOutputDir: options.customOutputDir
  })

  // =========================================================================
  // Mode 1: Lossless direct unlock (zero re-encoding, zero FFmpeg required)
  // =========================================================================
  if (options.workflowMode === 'unlock-only') {
    if (!isEncrypted) {
      return {
        outputPath: inputPath,
        outputDir: dirname(inputPath),
        inputSize: inputStat.size,
        outputSize: inputStat.size,
        skipped: true,
        extra: {
          skipReason: '已是明文音频，无需解密（如需转换格式请切换至「格式转码」）'
        }
      }
    }

    ctx.reportProgress({ percent: 5, message: '正在解析加密音频头…' })
    const decryptTempPath = buildTempPartPath(join(outputDir, `${getStemWithoutExt(inputPath)}.dec`))
    const unregisterDecTemp = ctx.registerTempPath(decryptTempPath)

    try {
      const decResult = await decryptAudioToFile({
        inputPath,
        outputPath: decryptTempPath,
        ekeyMap: options.ekeyMap,
        signal: ctx.signal,
        onProgress: (frac) => {
          ctx.reportProgress({
            percent: 5 + Math.round(frac * 80),
            message: `正在无损解密（${decResultLabel(inputPath)}）…`
          })
        }
      })

      if (ctx.signal.aborted) {
        throw new Error('任务已取消')
      }

      // Offline ID3v2.3 / FLAC metadata & cover injection (zero FFmpeg needed)
      if (options.preserveMetadata || options.preserveCover) {
        ctx.reportProgress({ percent: 88, message: '正在写入元数据与封面…' })
        await injectAudioFileTags(decryptTempPath, decResult.sniffed.container, {
          tags: options.preserveMetadata ? decResult.tags : undefined,
          cover: options.preserveCover ? decResult.cover : undefined
        })
      }

      // Probe tags if needed for artist-title naming and decryption didn't have header tags (e.g. QMC/KWM)
      let finalTags = decResult.tags
      if (
        options.namingPattern !== 'original' &&
        (!finalTags?.title || !finalTags?.artist)
      ) {
        const ffprobePath = await ctx.resolveBinary('ffprobe')
        if (ffprobePath) {
          const probed = await probeWithFfprobe(decryptTempPath, ffprobePath).catch(() => null)
          finalTags = mergeTags(finalTags, probed?.tags)
        }
      }

      const baseName = resolveAudioBaseName(
        inputPath,
        options.namingPattern,
        options.filenameSuffix,
        finalTags
      )
      const reserved = await reserveTargetFilePath({
        outputDir,
        baseName,
        extension: decResult.sniffed.extension,
        conflictPolicy: options.conflictPolicy,
        inputPath
      })

      try {
        if (reserved.skipped) {
          await safeUnlink(decryptTempPath)
          return {
            outputPath: reserved.targetPath,
            outputDir,
            inputSize: inputStat.size,
            skipped: true
          }
        }

        if (ctx.signal.aborted) {
          throw new Error('任务已取消')
        }

        // Same-volume atomic move (decryptTempPath is already inside outputDir)
        await renameWithWinRetry(decryptTempPath, reserved.targetPath)
        unregisterDecTemp()

        const outStat = await stat(reserved.targetPath)
        await ctx.allowOutputPath(reserved.targetPath)
        const lyricsPath = await maybeCopyCompanionLyrics(inputPath, reserved.targetPath, options)

        return {
          outputPath: reserved.targetPath,
          outputDir,
          inputSize: inputStat.size,
          outputSize: outStat.size,
          extra: {
            outputFormat: decResult.sniffed.container,
            decryptedPlatform: decResult.platformLabel,
            lyricsPath
          }
        }
      } finally {
        reserved.release()
      }
    } catch (err) {
      await safeUnlink(decryptTempPath)
      throw err
    } finally {
      unregisterDecTemp()
    }
  }

  // =========================================================================
  // Mode 2: Transcode (Decrypt if encrypted -> FFmpeg encode to target format)
  // =========================================================================
  const ffmpegPath = await ctx.resolveBinary('ffmpeg')
  if (!ffmpegPath) {
    throw new Error(
      '未检测到 FFmpeg，无法进行音频格式转码或采样率/码率调整。请前往「设置与环境」配置 FFmpeg，或切换为「仅解锁还原」模式。'
    )
  }

  const ffprobePath = await ctx.resolveBinary('ffprobe')
  let sourceForFfmpeg = inputPath
  let decryptTempPath: string | null = null
  let unregisterDecTemp: (() => void) | null = null
  let coverTempPath: string | null = null
  let coverTempMime: 'image/png' | 'image/jpeg' | 'image/webp' | undefined
  let unregisterCoverTemp: (() => void) | null = null

  let decryptedTags: AudioTags | undefined
  let decryptedCover: Uint8Array | undefined
  let decryptedDurationSec: number | undefined
  let decryptedPlatformLabel: string | undefined

  try {
    // Stage 1: If encrypted, stream-decrypt to managed same-volume temp file
    if (isEncrypted) {
      ctx.reportProgress({ percent: 2, message: '阶段 1/2：正在解密加密音频…' })
      decryptTempPath = buildTempPartPath(join(outputDir, `${getStemWithoutExt(inputPath)}.stage1`))
      unregisterDecTemp = ctx.registerTempPath(decryptTempPath)

      const decResult = await decryptAudioToFile({
        inputPath,
        outputPath: decryptTempPath,
        ekeyMap: options.ekeyMap,
        signal: ctx.signal,
        onProgress: (frac) => {
          ctx.reportProgress({
            percent: 2 + Math.round(frac * 16),
            message: '阶段 1/2：正在解密加密音频…'
          })
        }
      })

      sourceForFfmpeg = decryptTempPath
      decryptedTags = decResult.tags
      decryptedCover = decResult.cover
      decryptedDurationSec = decResult.durationSec
      decryptedPlatformLabel = decResult.platformLabel
    }

    if (ctx.signal.aborted) {
      throw new Error('任务已取消')
    }

    // Probe source audio stream via ffprobe (for accurate progress, sample rate clamping, cover stream, and naming tags)
    const probed = ffprobePath
      ? await probeWithFfprobe(sourceForFfmpeg, ffprobePath).catch(() => null)
      : null

    const effectiveTags = mergeTags(probed?.tags, decryptedTags)
    const durationSec = probed?.durationSec ?? decryptedDurationSec
    const spec = AUDIO_FORMAT_SPECS[options.format]

    const baseName = resolveAudioBaseName(
      inputPath,
      options.namingPattern,
      options.filenameSuffix,
      effectiveTags
    )

    const reserved = await reserveTargetFilePath({
      outputDir,
      baseName,
      extension: spec.extension,
      conflictPolicy: options.conflictPolicy,
      inputPath
    })

    try {
      if (reserved.skipped) {
        return {
          outputPath: reserved.targetPath,
          outputDir,
          inputSize: inputStat.size,
          skipped: true
        }
      }

      // If decrypted header contains cover art and stream lacks an attached pic, stage cover image for FFmpeg
      if (
        options.preserveCover &&
        spec.supportsAttachedPic &&
        decryptedCover &&
        decryptedCover.length > 0 &&
        !probed?.hasCover
      ) {
        const mime = sniffImageMime(decryptedCover)
        if (mime) {
          const coverExt =
            mime === 'image/png' ? '.png' : mime === 'image/webp' ? '.webp' : '.jpg'
          coverTempPath = buildTempPartPath(join(outputDir, `cover${coverExt}`)).replace(
            /\.tmp$/,
            coverExt
          )
          coverTempMime = mime
          unregisterCoverTemp = ctx.registerTempPath(coverTempPath)
          await writeFile(coverTempPath, decryptedCover)
        }
      }

      const stagePrefix = isEncrypted ? '阶段 2/2：' : ''
      const basePercent = isEncrypted ? 20 : 5
      ctx.reportProgress({
        percent: basePercent,
        message: `${stagePrefix}正在转码为 ${options.format.toUpperCase()}…`
      })

      // Merge decrypted header tags (UTF-8) with ffprobe tags (including OGG/Opus stream-level Vorbis comments)
      const tagsForTranscode = mergeTags(decryptedTags, probed?.tags)

      const { size: outputSize } = await writeAtomically(
        reserved.targetPath,
        async (tempPath) => {
          await runFfmpegTranscode({
            ffmpegPath,
            inputPath: sourceForFfmpeg,
            outputTempPath: tempPath,
            options,
            sourceSampleRate: probed?.sampleRate,
            sourceChannels: probed?.channels,
            sourceHasAttachedPic: probed?.hasCover,
            sourceCoverCodec: probed?.coverCodec,
            coverImagePath: coverTempPath ?? undefined,
            coverImageMime: coverTempMime,
            extraTags: tagsForTranscode,
            durationSec,
            signal: ctx.signal,
            onProgress: (frac) => {
              const pct = basePercent + Math.round(frac * (99 - basePercent))
              ctx.reportProgress({
                percent: Math.min(99, pct),
                message: `${stagePrefix}正在转码 ${options.format.toUpperCase()} (${Math.round(frac * 100)}%)…`
              })
            }
          })
        },
        ctx.signal,
        ctx.registerTempPath
      )

      await ctx.allowOutputPath(reserved.targetPath)
      const lyricsPath = await maybeCopyCompanionLyrics(inputPath, reserved.targetPath, options)

      return {
        outputPath: reserved.targetPath,
        outputDir,
        inputSize: inputStat.size,
        outputSize,
        extra: {
          outputFormat: options.format,
          decryptedPlatform: decryptedPlatformLabel,
          lyricsPath
        }
      }
    } finally {
      reserved.release()
    }
  } finally {
    if (coverTempPath) {
      await safeUnlink(coverTempPath)
      unregisterCoverTemp?.()
    }
    if (decryptTempPath) {
      await safeUnlink(decryptTempPath)
      unregisterDecTemp?.()
    }
  }
}

function decResultLabel(inputPath: string): string {
  const lower = inputPath.toLowerCase()
  if (lower.endsWith('.ncm')) return 'NCM'
  if (lower.endsWith('.uc') || lower.endsWith('.uc!')) return 'UC'
  if (lower.endsWith('.kwm')) return 'KWM'
  if (lower.endsWith('.kgm') || lower.endsWith('.kgma') || lower.endsWith('.vpr')) return 'KGM'
  if (lower.endsWith('.xm')) return 'XM'
  if (lower.endsWith('.x2m') || lower.endsWith('.x3m')) return '喜马拉雅'
  return 'QMC'
}
