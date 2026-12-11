import sharp from 'sharp'
import type { PdfSavePageRequest, PdfSavePageResponse } from '@shared/core/ipc'
import type { PdfImageFormat } from '@shared/tools/pdf-to-image/manifest'
import { reserveTargetFilePath, writeAtomically } from '../../core/output-resolver'

sharp.cache(false)

function extensionForPdfFormat(format: PdfImageFormat): string {
  switch (format) {
    case 'jpeg':
      return '.jpg'
    case 'webp':
      return '.webp'
    case 'png':
    default:
      return '.png'
  }
}

export interface SaveRenderedPdfPageOptions {
  request: PdfSavePageRequest
  outputDir: string
  baseName: string
  signal?: AbortSignal
  registerTempPath?: (tempPath: string) => () => void
  allowOutputPath: (outputPath: string) => Promise<void>
}

export async function saveRenderedPdfPage(
  opts: SaveRenderedPdfPageOptions
): Promise<PdfSavePageResponse> {
  const { request, outputDir, baseName: docBaseName, signal, registerTempPath, allowOutputPath } = opts
  if (signal?.aborted) {
    return { cancelled: true }
  }

  const paddedPage = String(request.pageNumber).padStart(Math.max(2, request.totalDigits), '0')
  const baseName = `${docBaseName}_page_${paddedPage}`
  const extension = extensionForPdfFormat(request.format)

  const resolved = await reserveTargetFilePath({
    outputDir,
    baseName,
    extension,
    conflictPolicy: request.conflictPolicy
  })

  try {
    if (resolved.skipped) {
      await allowOutputPath(resolved.targetPath)
      return {
        cancelled: false,
        outputPath: resolved.targetPath,
        skipped: true
      }
    }

    const inputBuffer = Buffer.from(
      request.pngData.buffer,
      request.pngData.byteOffset,
      request.pngData.byteLength
    )

    let pipeline = sharp(inputBuffer).withMetadata({ density: request.dpi })

    switch (request.format) {
      case 'jpeg':
        pipeline = pipeline
          .flatten({ background: '#ffffff' })
          .jpeg({ quality: request.quality, mozjpeg: true })
        break
      case 'webp':
        pipeline = pipeline.webp({ quality: request.quality, effort: 4 })
        break
      case 'png':
      default:
        pipeline = pipeline.png({ compressionLevel: 9 })
        break
    }

    const { size } = await writeAtomically(
      resolved.targetPath,
      async (tempPath) => {
        await pipeline.toFile(tempPath)
      },
      signal,
      registerTempPath
    )

    await allowOutputPath(resolved.targetPath)

    return {
      cancelled: false,
      outputPath: resolved.targetPath,
      skipped: false,
      outputSize: size
    }
  } finally {
    resolved.release()
  }
}
