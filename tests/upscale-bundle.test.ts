import { spawnSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

describe('Offline upscale distribution', () => {
  it('packages only the Lite and 644K weights, including when older model files still exist', async () => {
    const config = await readFile('electron-builder.yml', 'utf8')
    expect(config.match(/models\/upscayl-lite-4x\.bin/g)).toHaveLength(2)
    expect(config.match(/models\/upscayl-lite-4x\.param/g)).toHaveLength(2)
    expect(config).toContain('nanovsr-644k.onnx')
    expect(config).toContain('nanovsr-644k.mlmodelc/')
    expect(config).not.toMatch(/nanovsr-(?:1\.7|5\.4)m|x4plus|animevideov3|["']\*\*\/\*["']/)
  })

  it('exports a selected temporal model without requiring the other checkpoints', async () => {
    const script = await readFile('scripts/export-nanovsr.py', 'utf8')
    expect(script).toContain('--only')
    expect(script).toContain('42a53e1dc9b928947ea9cea85d7dd6f7bd82b325e92374dc1946d2cbcadf31bc')
  })

  it('prepares the native tools as part of both directory and installer builds', async () => {
    const { scripts } = JSON.parse(await readFile('package.json', 'utf8'))
    for (const name of ['package:mac', 'package:mac:dir', 'package:win', 'package:win:dir']) {
      expect(scripts[name]).toContain('prepare-upscale.mjs')
    }
  })

  it('never installs an incorrect or truncated archive even when supplied offline', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'sr-archive-'))
    try {
      const path = join(dir, 'bad.zip')
      await writeFile(path, 'not a verified archive')
      const run = spawnSync(
        process.execPath,
        ['scripts/prepare-upscale.mjs', '--platform=darwin', '--arch=arm64', '--archive=' + path],
        { encoding: 'utf8' }
      )
      expect(run.status).not.toBe(0)
      expect(run.stderr).toContain('SHA-256')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('requires an official checksum before extracting a cached Windows FFmpeg bundle', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'sr-ffmpeg-'))
    try {
      const script = 'scripts/prepare-ffmpeg.mjs'
      expect(await readFile(script, 'utf8')).toContain("parseFlag('archive'")
      const path = join(dir, 'bad.zip')
      await writeFile(path, 'incomplete')
      const run = spawnSync(
        process.execPath,
        [script, '--platform=win32', '--arch=x64', '--archive=' + path],
        { encoding: 'utf8' }
      )
      expect(run.status).not.toBe(0)
      expect(run.stderr).toContain('SHA-256')
      expect(run.stdout).not.toContain('Downloading')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
