import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DependencyManager } from '../src/main/core/dependency-manager'

describe('DependencyManager', () => {
  let tempDir: string

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'tw-deps-'))
  })

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true })
  })

  it('prioritizes explicit user override over bundled and system paths', async () => {
    const isWin = process.platform === 'win32'
    const fakeBin = join(tempDir, isWin ? 'custom-ffmpeg.cmd' : 'custom-ffmpeg')
    if (isWin) {
      await writeFile(fakeBin, '@echo off\r\necho ffmpeg version mock-9.9.9\r\n')
    } else {
      await writeFile(fakeBin, '#!/bin/sh\necho "ffmpeg version mock-9.9.9"\nexit 0\n')
      await chmod(fakeBin, 0o755)
    }

    const bundledDir = join(tempDir, 'res', 'bin', `${process.platform}-${process.arch}`)
    await mkdir(bundledDir, { recursive: true })
    const bundledBin = join(bundledDir, isWin ? 'ffmpeg.exe' : 'ffmpeg')
    await writeFile(bundledBin, 'stub')
    if (!isWin) {
      await chmod(bundledBin, 0o755)
    }

    const manager = new DependencyManager({
      resourcesPath: join(tempDir, 'res'),
      getOverrides: () => ({ ffmpeg: fakeBin })
    })

    const resolved = await manager.resolveBinary('ffmpeg')
    expect(resolved?.source).toBe('override')
    expect(resolved?.path).toBe(fakeBin)

    if (!isWin) {
      const status = await manager.checkOne('ffmpeg', true)
      expect(status.available).toBe(true)
      expect(status.source).toBe('override')
      expect(status.version).toContain('mock-9.9.9')
    }
  })

  it('falls back cleanly to bundled binary when override is unset', async () => {
    const isWin = process.platform === 'win32'
    const bundledDir = join(tempDir, 'res', 'bin', `${process.platform}-${process.arch}`)
    await mkdir(bundledDir, { recursive: true })
    const bundledBin = join(bundledDir, isWin ? 'ffprobe.exe' : 'ffprobe')
    await writeFile(bundledBin, 'stub')
    if (!isWin) {
      await chmod(bundledBin, 0o755)
    }

    const manager = new DependencyManager({
      resourcesPath: join(tempDir, 'res'),
      getOverrides: () => ({})
    })

    const resolved = await manager.resolveBinary('ffprobe')
    expect(resolved?.source).toBe('bundled')
    expect(resolved?.path).toBe(bundledBin)
  })
})
