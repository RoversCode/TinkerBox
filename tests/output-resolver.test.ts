import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  reserveTargetFilePath,
  resolveTargetFilePath,
  sanitizeFilenameSegment,
  writeBufferAtomically
} from '../src/main/core/output-resolver'

describe('output-resolver', () => {
  let tempDir: string

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'tw-output-resolver-'))
  })

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true })
  })

  it('sanitizes Windows illegal characters, trailing dots, and reserved names', () => {
    expect(sanitizeFilenameSegment('report: 2026*final?. ')).toBe('report_ 2026_final_')
    expect(sanitizeFilenameSegment('CON')).toBe('_CON')
    expect(sanitizeFilenameSegment('nul.txt')).toBe('_nul.txt')
    expect(sanitizeFilenameSegment('   ...  ', 'fallback')).toBe('fallback')
  })

  it('respects auto-rename, skip, and overwrite conflict policies', async () => {
    const first = await resolveTargetFilePath({
      outputDir: tempDir,
      baseName: 'photo',
      extension: '.webp',
      conflictPolicy: 'auto-rename'
    })
    expect(first.skipped).toBe(false)
    expect(first.targetPath).toBe(join(tempDir, 'photo.webp'))

    await writeFile(first.targetPath, 'v1')

    const second = await resolveTargetFilePath({
      outputDir: tempDir,
      baseName: 'photo',
      extension: 'webp',
      conflictPolicy: 'auto-rename'
    })
    expect(second.skipped).toBe(false)
    expect(second.targetPath).toBe(join(tempDir, 'photo (1).webp'))

    const skipped = await resolveTargetFilePath({
      outputDir: tempDir,
      baseName: 'photo',
      extension: '.webp',
      conflictPolicy: 'skip'
    })
    expect(skipped.skipped).toBe(true)

    const overwrite = await resolveTargetFilePath({
      outputDir: tempDir,
      baseName: 'photo',
      extension: '.webp',
      conflictPolicy: 'overwrite'
    })
    expect(overwrite.skipped).toBe(false)
    expect(overwrite.targetPath).toBe(join(tempDir, 'photo.webp'))
  })

  it('writes atomically and leaves zero .tmp artifacts on abort', async () => {
    const target = join(tempDir, 'result.bin')
    const size = await writeBufferAtomically(target, Buffer.from('hello world'))
    expect(size).toBe(11)
    expect(await readFile(target, 'utf8')).toBe('hello world')

    const controller = new AbortController()
    controller.abort()
    await expect(
      writeBufferAtomically(join(tempDir, 'aborted.bin'), Buffer.from('nope'), controller.signal)
    ).rejects.toThrow('取消')

    const entries = await readdir(tempDir)
    expect(entries).toEqual(['result.bin'])
  })

  it('prevents concurrent target path collisions under auto-rename and skip', async () => {
    const [r1, r2, r3] = await Promise.all([
      reserveTargetFilePath({
        outputDir: tempDir,
        baseName: 'logo',
        extension: '.webp',
        conflictPolicy: 'auto-rename'
      }),
      reserveTargetFilePath({
        outputDir: tempDir,
        baseName: 'logo',
        extension: '.webp',
        conflictPolicy: 'auto-rename'
      }),
      reserveTargetFilePath({
        outputDir: tempDir,
        baseName: 'logo',
        extension: '.webp',
        conflictPolicy: 'skip'
      })
    ])

    try {
      const targets = [r1.targetPath, r2.targetPath].sort()
      expect(targets).toEqual([
        join(tempDir, 'logo (1).webp'),
        join(tempDir, 'logo.webp')
      ])
      expect(r1.skipped).toBe(false)
      expect(r2.skipped).toBe(false)
      expect(r3.skipped).toBe(true)
    } finally {
      r1.release()
      r2.release()
      r3.release()
    }
  })
})
