import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as processRunner from '../src/main/core/process-runner'
import { DependencyManager } from '../src/main/core/dependency-manager'
import { TaskManager } from '../src/main/core/task-manager'
import { SettingsStore } from '../src/main/core/settings-store'
import { getToolManifest, matchToolsByExtensions } from '../src/shared/tools'
import { getBackendToolHandler } from '../src/main/tools/registry'
import * as upscale from '../src/shared/tools/upscale/manifest'

// Discover real files and model pairs in a test tree, but let Node stand in
// for the native CLI so a non-zero help exit also works on Windows runners.
async function makeHelpFixture(path: string, name: string) {
  await writeFile(path, 'CLI fixture')
  await chmod(path, 0o755)
  const run = processRunner.runProcess
  vi.spyOn(processRunner, 'runProcess').mockImplementation((bin, args, options) => {
    if (bin !== path) return run(bin, args, options)
    expect(args).toEqual(['-h'])
    const usage = 'Usage: ' + name + ' -i infile -o outfile'
    return run(
      process.execPath,
      ['-e', 'console.error(process.argv[1]); process.exitCode = 255', usage],
      options
    )
  })
}

describe('Upscale tools', () => {
  let root: string
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'tw-sr-'))
  })
  afterEach(async () => {
    vi.restoreAllMocks()
    await rm(root, { recursive: true, force: true })
  })

  it('routes stills and whole videos to separate batch tools without hiding the image editor', () => {
    expect(matchToolsByExtensions(['JPG']).map((t) => t.id)).toEqual(['image-process', 'image-upscale'])
    expect(matchToolsByExtensions(['.mOv', 'mp4', 'mkv']).map((t) => t.id)).toEqual(['video-upscale'])
    for (const id of ['image-upscale', 'video-upscale']) {
      const tool = getToolManifest(id)
      expect(tool?.executionMode).toBe('file-batch')
      expect(getBackendToolHandler(id)?.toolId).toBe(id)
    }
  })

  it('uses independent defaults, validates factors and disallows model path injection', () => {
    const image = getToolManifest('image-upscale')?.optionsSchema
    const video = getToolManifest('video-upscale')?.optionsSchema
    expect(image?.parse({})).toMatchObject({ scale: 2, model: 'upscayl-lite-4x', format: 'png' })
    expect(video?.parse({})).toMatchObject({ scale: 2, model: 'nanovsr-644k', keepAudio: true })
    for (const schema of [image, video]) {
      expect(schema?.safeParse({ model: '../evil' }).success).toBe(false)
      expect(schema?.safeParse({ scale: 8 }).success).toBe(false)
      expect(schema?.safeParse({ scale: 3, model: '4x-UltraSharp' }).success).toBe(true)
    }
  })

  it('offers temporal models only for videos and chooses a usable model on machines without Upscayl', () => {
    expect(upscale.modelChoices).toBeTypeOf('function')
    const installed = [
      {
        id: 'realesrgan-ncnn-vulkan' as const,
        available: true,
        models: ['realesr-animevideov3', 'realesrgan-x4plus']
      }
    ]
    expect(upscale.modelChoices('image', installed)).toEqual(['realesrgan-x4plus', 'realesr-animevideov3'])
    expect(upscale.modelChoices('video', installed)[0]).toBe('nanovsr-644k')
    expect(upscale.modelChoices('video', [])).toContain('nanovsr-644k')
    expect(upscale.modelChoices('video', [])).not.toContain('nanovsr-1.7m')
    expect(upscale.modelChoices('video', [], ['nanovsr-5.4m'])).toContain('nanovsr-5.4m')
    expect(upscale.modelChoices('image', [], ['nanovsr-5.4m'])).not.toContain('nanovsr-5.4m')
    expect(upscale.modelChoices('image', installed, ['realesrgan-x4plus-anime'])).toContain(
      'realesrgan-x4plus-anime'
    )
    expect(upscale.modelChoices('image', [])).toEqual([])
  })

  it('shows the bundled Real-ESRGAN and Upscayl aliases once', () => {
    const offered = upscale.modelChoices('image', [
      { id: 'upscayl-bin', available: true, models: ['digital-art-4x', 'upscayl-standard-4x'] },
      {
        id: 'realesrgan-ncnn-vulkan',
        available: true,
        source: 'bundled',
        models: ['realesrgan-x4plus', 'realesrgan-x4plus-anime', 'realesr-animevideov3']
      }
    ])
    expect(offered).toEqual(['upscayl-standard-4x', 'digital-art-4x', 'realesr-animevideov3'])
  })

  it.each(['darwin', 'win32'] as const)(
    'discovers %s Upscayl and only paired models, even with help exit 255',
    async (platform) => {
      const resources =
        platform === 'win32'
          ? join(root, 'Programs', 'Upscayl', 'resources')
          : join(root, 'Applications', 'Upscayl.app', 'Contents', 'Resources')
      const bin = join(resources, 'bin', platform === 'win32' ? 'upscayl-bin.exe' : 'upscayl-bin')
      await mkdir(join(resources, 'bin'), { recursive: true })
      await mkdir(join(resources, 'models'))
      await makeHelpFixture(bin, 'upscayl-bin')
      for (const name of ['test-4x.bin', 'test-4x.param', 'lone-4x.bin', 'lone-2x.param']) {
        await writeFile(join(resources, 'models', name), 'test')
      }
      const deps = new DependencyManager({
        platform,
        env: { HOME: root, LOCALAPPDATA: root },
        getOverrides: () => ({})
      })
      const status = await deps.checkOne('upscayl-bin')
      expect(status).toMatchObject({ path: bin, available: true, models: ['test-4x'] })
      expect((await deps.checkAll()).map((s) => s.id)).toContain('upscayl-bin')
      await writeFile(join(root, '4x-Custom.bin'), 'test')
      await writeFile(join(root, '4x-Custom.param'), 'test')
      const settings = new SettingsStore(root)
      await settings.update({ upscaleModelsDir: root })
      const custom = new DependencyManager({
        getOverrides: () => ({ 'upscayl-bin': bin }),
        getModelsDir: () => settings.getSnapshot().upscaleModelsDir
      })
      expect((await custom.checkOne('upscayl-bin')).models).toEqual(['4x-Custom', 'test-4x'])
    }
  )

  it('does not start two GPU jobs together, permits other jobs, waits for cleanup on quit', async () => {
    const cleaned: string[] = []
    const manager = new TaskManager({
      maxConcurrency: 3,
      resolveHandler: (toolId) => ({
        toolId,
        exclusiveGroup: toolId.includes('upscale') ? 'gpu' : undefined,
        execute: async (_input, _opts, ctx) => {
          await new Promise<void>((resolve) => ctx.signal.addEventListener('abort', () => resolve()))
          await new Promise((resolve) => setTimeout(resolve, 20))
          cleaned.push(toolId)
          throw new Error('cancelled')
        }
      }),
      allowOutputPath: async () => undefined,
      resolveBinary: async () => null
    })
    const jobs = manager.enqueue(
      ['video-upscale', 'image-upscale', 'other'].map((toolId) => ({
        toolId,
        title: toolId,
        inputPath: '/fake',
        options: { model: toolId === 'video-upscale' ? 'nanovsr-1.7m' : 'realesrgan-x4plus' }
      }))
    )
    const states = jobs.map((j) => manager.getTask(j.id)?.status)
    expect(manager.usesModel('nanovsr-1.7m')).toBe(true)
    expect(manager.usesModel('realesrgan-x4plus')).toBe(true)
    expect(manager.usesModel('nanovsr-5.4m')).toBe(false)
    await manager.cancel(jobs[1].id)
    expect(manager.usesModel('realesrgan-x4plus')).toBe(false)
    await manager.shutdown()
    expect(manager.usesModel('nanovsr-1.7m')).toBe(false)
    expect(states).toEqual(['running', 'queued', 'running'])
    expect(cleaned.sort()).toEqual(['other', 'video-upscale'])
  })

  it('discovers the independent Real-ESRGAN bundle and groups AnimeVideo scales', async () => {
    const folder = join(root, 'bin', process.platform + '-' + process.arch)
    await mkdir(join(folder, 'models'), { recursive: true })
    const exe = join(folder, 'realesrgan-ncnn-vulkan' + (process.platform === 'win32' ? '.exe' : ''))
    await makeHelpFixture(exe, 'realesrgan-ncnn-vulkan')
    for (const name of ['realesrgan-x4plus', ...[2, 3, 4].map((x) => 'realesr-animevideov3-x' + x)]) {
      for (const ext of ['.bin', '.param']) await writeFile(join(folder, 'models', name + ext), 'data')
    }
    const deps = new DependencyManager({ resourcesPath: root, getOverrides: () => ({}) })
    expect((await deps.checkAll()).find((d) => d.id === 'realesrgan-ncnn-vulkan')).toMatchObject({
      available: true,
      source: 'bundled',
      models: ['realesr-animevideov3', 'realesrgan-x4plus']
    })
  })
})
