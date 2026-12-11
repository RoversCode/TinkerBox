import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { saveRenderedPdfPage } from '../src/main/tools/pdf-to-image/page-writer'

describe('pdf-to-image page-writer', () => {
  let tempDir: string

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'tw-pdf-writer-'))
  })

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true })
  })

  it('writes rendered PNG page with requested true DPI metadata and respects skip/cancel', async () => {
    const samplePng = await sharp({
      create: {
        width: 120,
        height: 160,
        channels: 4,
        background: { r: 255, g: 255, b: 255, alpha: 1 }
      }
    })
      .png()
      .toBuffer()

    const saved = await saveRenderedPdfPage({
      outputDir: tempDir,
      baseName: 'contract',
      request: {
        taskId: 'pdf-1',
        pageNumber: 3,
        pageIndex: 0,
        totalPages: 12,
        totalDigits: 2,
        dpi: 300,
        format: 'jpeg',
        quality: 90,
        conflictPolicy: 'auto-rename',
        pngData: new Uint8Array(samplePng)
      },
      allowOutputPath: async () => undefined
    })

    expect(saved.cancelled).toBe(false)
    expect(saved.outputPath).toBe(join(tempDir, 'contract_page_03.jpg'))

    const meta = await sharp(saved.outputPath!).metadata()
    expect(meta.format).toBe('jpeg')
    expect(meta.density).toBe(300)

    const skipped = await saveRenderedPdfPage({
      outputDir: tempDir,
      baseName: 'contract',
      request: {
        taskId: 'pdf-1',
        pageNumber: 3,
        pageIndex: 0,
        totalPages: 12,
        totalDigits: 2,
        dpi: 300,
        format: 'jpeg',
        quality: 90,
        conflictPolicy: 'skip',
        pngData: new Uint8Array(samplePng)
      },
      allowOutputPath: async () => undefined
    })
    expect(skipped.skipped).toBe(true)

    const abortedController = new AbortController()
    abortedController.abort()
    const cancelled = await saveRenderedPdfPage({
      outputDir: tempDir,
      baseName: 'contract',
      signal: abortedController.signal,
      request: {
        taskId: 'pdf-1',
        pageNumber: 4,
        pageIndex: 1,
        totalPages: 12,
        totalDigits: 2,
        dpi: 300,
        format: 'png',
        quality: 90,
        conflictPolicy: 'auto-rename',
        pngData: new Uint8Array(samplePng)
      },
      allowOutputPath: async () => undefined
    })
    expect(cancelled.cancelled).toBe(true)
    expect(await readdir(tempDir)).toEqual(['contract_page_03.jpg'])
  })
})
