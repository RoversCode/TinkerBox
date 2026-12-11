import { stat } from 'node:fs/promises'
import { basename, extname } from 'node:path'
import sharp, { type Sharp } from 'sharp'
import type { TaskOutputArtifact } from '@shared/core/task-types'
import {
  ImageProcessOptionsSchema,
  type ImageCropRegion,
  type ImageOutputFormat,
  type ImageProbeResult,
  type ImageProcessOptions
} from '@shared/tools/image-process/manifest'
import {
  getStemWithoutExt,
  reserveTargetFilePath,
  resolveAndEnsureOutputDir,
  writeAtomically
} from '../../core/output-resolver'
import type { TaskExecutionContext } from '../../core/tool-handler'

// Prevent libvips from holding file descriptors open on Windows NTFS after processing.
sharp.cache(false)

const ORIENTATION_SWAPS_DIMS = new Set([5, 6, 7, 8])

export type ConcreteImageFormat = 'jpeg' | 'png' | 'webp' | 'avif' | 'tiff' | 'gif'

export async function probeImageFile(filePath: string): Promise<ImageProbeResult> {
  const [fileStat, metadata] = await Promise.all([stat(filePath), sharp(filePath).metadata()])

  const rawWidth = metadata.width ?? 0
  const rawHeight = metadata.height ?? 0
  const swapped = metadata.orientation ? ORIENTATION_SWAPS_DIMS.has(metadata.orientation) : false
  const rawFormat: string = metadata.format ?? 'unknown'
  const displayFormat =
    rawFormat === 'heif' && (metadata.compression === 'av1' || extname(filePath).toLowerCase() === '.avif')
      ? 'avif'
      : rawFormat === 'uhdr'
        ? 'jpeg'
        : rawFormat

  return {
    path: filePath,
    name: basename(filePath),
    size: fileStat.size,
    format: displayFormat,
    width: swapped ? rawHeight : rawWidth,
    height: swapped ? rawWidth : rawHeight,
    rawWidth,
    rawHeight,
    orientation: metadata.orientation,
    hasAlpha: Boolean(metadata.hasAlpha),
    space: metadata.space
  }
}

export function resolveConcreteFormat(
  requested: ImageOutputFormat,
  detectedFormat?: string,
  inputPath?: string
): { format: ConcreteImageFormat; extension: string } {
  const inputExt = inputPath ? extname(inputPath).toLowerCase() : ''
  const target = requested === 'original' ? (detectedFormat ?? '').toLowerCase() : requested

  switch (target) {
    case 'jpg':
    case 'jpeg':
    case 'uhdr':
      return { format: 'jpeg', extension: '.jpg' }
    case 'webp':
      return { format: 'webp', extension: '.webp' }
    case 'avif':
    case 'heif':
      return { format: 'avif', extension: '.avif' }
    case 'tif':
    case 'tiff':
      return { format: 'tiff', extension: inputExt === '.tif' ? '.tif' : '.tiff' }
    case 'gif':
      return { format: 'gif', extension: '.gif' }
    case 'png':
      return { format: 'png', extension: '.png' }
    default:
      if (requested === 'original') {
        if (inputExt === '.avif') return { format: 'avif', extension: '.avif' }
        if (inputExt === '.jpg' || inputExt === '.jpeg') return { format: 'jpeg', extension: '.jpg' }
        if (inputExt === '.webp') return { format: 'webp', extension: '.webp' }
        if (inputExt === '.tif' || inputExt === '.tiff') return { format: 'tiff', extension: inputExt }
        if (inputExt === '.gif') return { format: 'gif', extension: '.gif' }
      }
      return { format: 'png', extension: '.png' }
  }
}

export function clampCropRegion(
  crop: ImageCropRegion,
  imageWidth: number,
  imageHeight: number
): { left: number; top: number; width: number; height: number } {
  const maxW = Math.max(1, Math.floor(imageWidth))
  const maxH = Math.max(1, Math.floor(imageHeight))

  const left = Math.max(0, Math.min(maxW - 1, Math.round(crop.left)))
  const top = Math.max(0, Math.min(maxH - 1, Math.round(crop.top)))
  const width = Math.max(1, Math.min(maxW - left, Math.round(crop.width)))
  const height = Math.max(1, Math.min(maxH - top, Math.round(crop.height)))

  return { left, top, width, height }
}

function applyMetadataPolicy(instance: Sharp, preserveMetadata: boolean): Sharp {
  return preserveMetadata ? instance.keepMetadata() : instance.keepIccProfile()
}

export async function processImageFile(
  inputPath: string,
  rawOptions: Record<string, unknown>,
  ctx: TaskExecutionContext
): Promise<TaskOutputArtifact> {
  const options: ImageProcessOptions = ImageProcessOptionsSchema.parse(rawOptions)
  if (ctx.signal.aborted) {
    throw new Error('任务已取消')
  }

  ctx.reportProgress({ percent: 8, message: '读取图片信息…' })
  const [inputStat, metadata] = await Promise.all([stat(inputPath), sharp(inputPath).metadata()])
  const inputSize = inputStat.size

  const { format: outputFormat, extension } = resolveConcreteFormat(
    options.format,
    metadata.format,
    inputPath
  )

  const outputDir = await resolveAndEnsureOutputDir({
    inputPath,
    outputMode: options.outputMode,
    customOutputDir: options.customOutputDir
  })

  const stem = getStemWithoutExt(inputPath)
  const suffix = options.filenameSuffix ? options.filenameSuffix.trim() : ''
  const baseName = suffix ? `${stem}${suffix}` : stem

  const resolved = await reserveTargetFilePath({
    outputDir,
    baseName,
    extension,
    conflictPolicy: options.conflictPolicy,
    inputPath
  })

  try {
    if (resolved.skipped) {
      await ctx.allowOutputPath(resolved.targetPath)
      return {
        outputPath: resolved.targetPath,
        outputDir,
        inputSize,
        outputSize: inputSize,
        skipped: true
      }
    }

    if (ctx.signal.aborted) {
      throw new Error('任务已取消')
    }

    const transform = options.transform
    const rotateDegrees = transform?.rotateDegrees ?? 0
    const flipHorizontal = transform?.flipHorizontal ?? false
    const flipVertical = transform?.flipVertical ?? false
    const crop = transform?.crop ?? null
    const hasGeometryTransform =
      rotateDegrees !== 0 || flipHorizontal || flipVertical || crop !== null

    ctx.reportProgress({
      percent: 25,
      message: hasGeometryTransform ? '应用裁切与变换…' : '正在处理图像…'
    })

    let workingPipeline: Sharp
    let workingHasAlpha = Boolean(metadata.hasAlpha)

    if (!hasGeometryTransform) {
      // Fast single-pass path for batch convert / compress
      workingPipeline = sharp(inputPath).autoOrient()
    } else {
      // Deterministic multi-stage geometry path:
      // autoOrient -> rotate(rotateDegrees) -> flipH/flipV -> exact clamped extract
      let orientedStage = sharp(inputPath).autoOrient()
      if (rotateDegrees !== 0) {
        orientedStage = orientedStage.rotate(rotateDegrees)
      }
      orientedStage = applyMetadataPolicy(orientedStage, options.preserveMetadata)
      let stageBuffer = await orientedStage.png({ compressionLevel: 0 }).toBuffer()

      if (ctx.signal.aborted) {
        throw new Error('任务已取消')
      }

      if (flipHorizontal || flipVertical) {
        let flipStage = sharp(stageBuffer)
        if (flipHorizontal) flipStage = flipStage.flop()
        if (flipVertical) flipStage = flipStage.flip()
        flipStage = applyMetadataPolicy(flipStage, options.preserveMetadata)
        stageBuffer = await flipStage.png({ compressionLevel: 0 }).toBuffer()
      }

      if (ctx.signal.aborted) {
        throw new Error('任务已取消')
      }

      const stageMeta = await sharp(stageBuffer).metadata()
      workingHasAlpha = Boolean(stageMeta.hasAlpha)
      workingPipeline = sharp(stageBuffer)

      if (crop && stageMeta.width && stageMeta.height) {
        const clamped = clampCropRegion(crop, stageMeta.width, stageMeta.height)
        workingPipeline = workingPipeline.extract(clamped)
      }
    }

    if (options.maxWidth || options.maxHeight) {
      workingPipeline = workingPipeline.resize({
        width: options.maxWidth ?? undefined,
        height: options.maxHeight ?? undefined,
        fit: 'inside',
        withoutEnlargement: true
      })
    }

    if (outputFormat === 'jpeg' && workingHasAlpha) {
      workingPipeline = workingPipeline.flatten({ background: '#ffffff' })
    }

    workingPipeline = applyMetadataPolicy(workingPipeline, options.preserveMetadata)

    ctx.reportProgress({ percent: 65, message: `编码输出 (${outputFormat.toUpperCase()})…` })

    switch (outputFormat) {
      case 'jpeg':
        workingPipeline = workingPipeline.jpeg({
          quality: options.quality,
          mozjpeg: true
        })
        break
      case 'png':
        workingPipeline = workingPipeline.png({
          compressionLevel: 9,
          palette: options.pngPalette,
          quality: options.pngPalette ? options.quality : 100
        })
        break
      case 'webp':
        workingPipeline = workingPipeline.webp({
          quality: options.quality,
          effort: 4
        })
        break
      case 'avif':
        workingPipeline = workingPipeline.avif({
          quality: options.quality,
          effort: 4
        })
        break
      case 'tiff':
        workingPipeline = workingPipeline.tiff({
          quality: options.quality,
          compression: 'deflate'
        })
        break
      case 'gif':
        workingPipeline = workingPipeline.gif()
        break
    }

    const { size: outputSize } = await writeAtomically(
      resolved.targetPath,
      async (tempPath) => {
        await workingPipeline.toFile(tempPath)
      },
      ctx.signal,
      ctx.registerTempPath
    )

    await ctx.allowOutputPath(resolved.targetPath)

    const savedPercent =
      inputSize > 0 ? Math.round(((inputSize - outputSize) / inputSize) * 1000) / 10 : 0

    return {
      outputPath: resolved.targetPath,
      outputDir,
      inputSize,
      outputSize,
      extra: {
        outputFormat,
        savedPercent
      }
    }
  } finally {
    resolved.release()
  }
}
