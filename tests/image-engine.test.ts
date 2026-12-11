import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  probeImageFile,
  processImageFile,
  resolveConcreteFormat
} from '../src/main/tools/image-process/engine'
import { TaskManager } from '../src/main/core/task-manager'
import { imageProcessHandler } from '../src/main/tools/image-process/handler'
import type { TaskExecutionContext } from '../src/main/core/tool-handler'

function createMockCtx(): TaskExecutionContext {
  const controller = new AbortController()
  return {
    taskId: 'test-task',
    signal: controller.signal,
    reportProgress: () => undefined,
    registerTempPath: () => () => undefined,
    allowOutputPath: async () => undefined,
    resolveBinary: async () => null
  }
}

describe('image-process engine', () => {
  let tempDir: string

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'tw-img-engine-'))
  })

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true })
  })

  it('converts transparent PNG to JPEG with white flatten and to WebP cleanly', async () => {
    const pngPath = join(tempDir, 'alpha.png')
    await sharp({
      create: {
        width: 80,
        height: 60,
        channels: 4,
        background: { r: 255, g: 0, b: 0, alpha: 0 }
      }
    })
      .png()
      .toFile(pngPath)

    const jpgRes = await processImageFile(
      pngPath,
      {
        mode: 'batch',
        format: 'jpeg',
        quality: 90,
        outputMode: 'custom-dir',
        customOutputDir: tempDir,
        filenameSuffix: '_jpg'
      },
      createMockCtx()
    )

    const { data } = await sharp(jpgRes.outputPath).raw().toBuffer({ resolveWithObject: true })
    // Transparent pixels must flatten to white (#ffffff), not black (#000000)
    expect(data[0]).toBeGreaterThan(245)
    expect(data[1]).toBeGreaterThan(245)
    expect(data[2]).toBeGreaterThan(245)

    const webpRes = await processImageFile(
      pngPath,
      {
        mode: 'batch',
        format: 'webp',
        quality: 80,
        outputMode: 'custom-dir',
        customOutputDir: tempDir,
        filenameSuffix: '_webp'
      },
      createMockCtx()
    )
    const webpMeta = await sharp(webpRes.outputPath).metadata()
    expect(webpMeta.format).toBe('webp')
    expect((await stat(webpRes.outputPath)).size).toBeGreaterThan(0)
  })

  it('reports EXIF-swapped visual dimensions and crops visual coordinates accurately on Orientation 6', async () => {
    // Raw landscape 40x20 with top-left 10x10 painted RED, rest BLUE.
    // Tagged EXIF Orientation 6 (rotate 90° CW): visually 20x40, and the RED square moves to TOP-RIGHT (x: 10..20, y: 0..10)!
    const rawW = 40
    const rawH = 20
    const raw = Buffer.alloc(rawW * rawH * 3)
    for (let y = 0; y < rawH; y++) {
      for (let x = 0; x < rawW; x++) {
        const idx = (y * rawW + x) * 3
        if (x < 10 && y < 10) {
          raw[idx] = 250
          raw[idx + 1] = 10
          raw[idx + 2] = 10
        } else {
          raw[idx] = 10
          raw[idx + 1] = 20
          raw[idx + 2] = 240
        }
      }
    }

    const exifJpg = join(tempDir, 'portrait_exif6.jpg')
    await sharp(raw, { raw: { width: rawW, height: rawH, channels: 3 } })
      .jpeg({ quality: 100 })
      .withMetadata({ orientation: 6 })
      .toFile(exifJpg)

    const probe = await probeImageFile(exifJpg)
    expect(probe.width).toBe(20)
    expect(probe.height).toBe(40)
    expect(probe.orientation).toBe(6)

    // Crop visual top-right 10x10 (where the RED square visually appears)
    const cropped = await processImageFile(
      exifJpg,
      {
        mode: 'crop',
        format: 'png',
        pngPalette: false,
        outputMode: 'custom-dir',
        customOutputDir: tempDir,
        filenameSuffix: '_crop',
        transform: {
          rotateDegrees: 0,
          flipHorizontal: false,
          flipVertical: false,
          crop: { left: 10, top: 0, width: 10, height: 10 }
        }
      },
      createMockCtx()
    )

    const { data, info } = await sharp(cropped.outputPath)
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true })
    expect(info.width).toBe(10)
    expect(info.height).toBe(10)
    // Center pixel of cropped 10x10 must be strongly RED (R > 200, B < 60)
    const centerIdx = (5 * 10 + 5) * 3
    expect(data[centerIdx]).toBeGreaterThan(200)
    expect(data[centerIdx + 2]).toBeLessThan(60)
  })

  it('applies rotate -> flipHorizontal -> crop in exact deterministic order matching preview canvas', async () => {
    // 40x20 upright image with TOP-LEFT 10x10 GREEN, rest BLUE.
    // Rotate 90° CW -> 20x40 with GREEN at TOP-RIGHT (x: 10..20, y: 0..10).
    // Flip Horizontal (flop) -> 20x40 with GREEN back at TOP-LEFT (x: 0..10, y: 0..10).
    const rawW = 40
    const rawH = 20
    const raw = Buffer.alloc(rawW * rawH * 3)
    for (let y = 0; y < rawH; y++) {
      for (let x = 0; x < rawW; x++) {
        const idx = (y * rawW + x) * 3
        if (x < 10 && y < 10) {
          raw[idx] = 10
          raw[idx + 1] = 240
          raw[idx + 2] = 20
        } else {
          raw[idx] = 15
          raw[idx + 1] = 15
          raw[idx + 2] = 230
        }
      }
    }
    const srcPng = join(tempDir, 'geom.png')
    await sharp(raw, { raw: { width: rawW, height: rawH, channels: 3 } })
      .png()
      .toFile(srcPng)

    const res = await processImageFile(
      srcPng,
      {
        mode: 'crop',
        format: 'png',
        pngPalette: false,
        outputMode: 'custom-dir',
        customOutputDir: tempDir,
        filenameSuffix: '_rotflip',
        transform: {
          rotateDegrees: 90,
          flipHorizontal: true,
          flipVertical: false,
          crop: { left: 0, top: 0, width: 10, height: 10 }
        }
      },
      createMockCtx()
    )

    const { data, info } = await sharp(res.outputPath)
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true })
    expect(info.width).toBe(10)
    expect(info.height).toBe(10)
    const centerIdx = (5 * 10 + 5) * 3
    expect(data[centerIdx + 1]).toBeGreaterThan(200) // GREEN
    expect(data[centerIdx + 2]).toBeLessThan(60)
  })

  it('preserves original format for AVIF (heif), UltraHDR (uhdr), TIFF, and GIF', async () => {
    expect(resolveConcreteFormat('original', 'heif', 'photo.avif')).toEqual({
      format: 'avif',
      extension: '.avif'
    })
    expect(resolveConcreteFormat('original', 'uhdr', 'hdr.jpg')).toEqual({
      format: 'jpeg',
      extension: '.jpg'
    })
    expect(resolveConcreteFormat('original', 'tiff', 'scan.tif')).toEqual({
      format: 'tiff',
      extension: '.tif'
    })
    expect(resolveConcreteFormat('original', 'gif', 'anim.gif')).toEqual({
      format: 'gif',
      extension: '.gif'
    })

    const avifPath = join(tempDir, 'sample.avif')
    await sharp({
      create: { width: 24, height: 24, channels: 3, background: { r: 80, g: 120, b: 200 } }
    })
      .avif({ quality: 60 })
      .toFile(avifPath)

    const probed = await probeImageFile(avifPath)
    expect(probed.format).toBe('avif')

    const res = await processImageFile(
      avifPath,
      {
        mode: 'batch',
        format: 'original',
        quality: 75,
        outputMode: 'custom-dir',
        customOutputDir: tempDir,
        filenameSuffix: '_keep'
      },
      createMockCtx()
    )
    expect(res.outputPath.endsWith('.avif')).toBe(true)
    const outMeta = await sharp(res.outputPath).metadata()
    expect(outMeta.format).toBe('heif')
  })

  it('does not overwrite outputs when same-stem files process concurrently under auto-rename', async () => {
    const pngPath = join(tempDir, 'logo.png')
    const jpgPath = join(tempDir, 'logo.jpg')
    await Promise.all([
      sharp({ create: { width: 32, height: 32, channels: 3, background: { r: 255, g: 0, b: 0 } } })
        .png()
        .toFile(pngPath),
      sharp({ create: { width: 32, height: 32, channels: 3, background: { r: 0, g: 0, b: 255 } } })
        .jpeg()
        .toFile(jpgPath)
    ])

    const manager = new TaskManager({
      maxConcurrency: 2,
      resolveHandler: () => imageProcessHandler,
      allowOutputPath: async () => undefined,
      resolveBinary: async () => null
    })

    manager.enqueue([
      {
        toolId: 'image-process',
        title: 'logo.png',
        inputPath: pngPath,
        options: {
          mode: 'batch',
          format: 'webp',
          quality: 80,
          outputMode: 'custom-dir',
          customOutputDir: tempDir,
          conflictPolicy: 'auto-rename',
          filenameSuffix: '_out'
        }
      },
      {
        toolId: 'image-process',
        title: 'logo.jpg',
        inputPath: jpgPath,
        options: {
          mode: 'batch',
          format: 'webp',
          quality: 80,
          outputMode: 'custom-dir',
          customOutputDir: tempDir,
          conflictPolicy: 'auto-rename',
          filenameSuffix: '_out'
        }
      }
    ])

    await new Promise<void>((resolve) => {
      const timer = setInterval(() => {
        if (manager.listTasks().every((t) => t.status === 'completed' || t.status === 'failed')) {
          clearInterval(timer)
          resolve()
        }
      }, 20)
    })

    const tasks = manager.listTasks()
    expect(tasks.every((t) => t.status === 'completed')).toBe(true)
    const outputs = tasks.map((t) => t.outputPath).sort()
    expect(outputs).toEqual([
      join(tempDir, 'logo_out (1).webp'),
      join(tempDir, 'logo_out.webp')
    ])
    await manager.shutdown()
  })
})
