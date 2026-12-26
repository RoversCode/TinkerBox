import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import sharp from 'sharp'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as processRunner from '../src/main/core/process-runner'
import { getBackendToolHandler } from '../src/main/tools/registry'
import { cleanupUpscalePreviews } from '../src/main/tools/upscale/preview'
import { ModelManager } from '../src/main/tools/upscale/model-manager'
import * as videoProcess from '../src/main/tools/upscale/video-process'
import * as videoEngine from '../src/main/tools/upscale/video'
import type { TaskExecutionContext } from '../src/main/core/tool-handler'

const bin = resolve('resources/bin', process.platform + '-' + process.arch)
const exe = process.platform === 'win32' ? '.exe' : ''
const binaries = {
  'realesrgan-ncnn-vulkan': process.env.REALESRGAN_BIN ?? join(bin, 'realesrgan-ncnn-vulkan' + exe),
  'upscayl-bin': process.env.UPSCAYL_BIN ?? '/Applications/Upscayl.app/Contents/Resources/bin/upscayl-bin',
  ffmpeg: join(bin, 'ffmpeg' + exe),
  ffprobe: join(bin, 'ffprobe' + exe)
}
const hasAV = existsSync(binaries.ffmpeg) && existsSync(binaries.ffprobe)
const hasReal = existsSync(binaries['realesrgan-ncnn-vulkan'])
const hasAI = hasReal || existsSync(binaries['upscayl-bin'])

function advertiseEncoders(names: string) {
  const realRun = processRunner.runProcess
  return vi
    .spyOn(processRunner, 'runProcess')
    .mockImplementation(async (bin, args, opts) =>
      args.includes('-encoders')
        ? { code: 0, signal: null, stdout: names, stderr: '' }
        : realRun(bin, args, opts)
    )
}

function probe(path: string) {
  const info = JSON.parse(
    execFileSync(binaries.ffprobe, ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', path], {
      encoding: 'utf8'
    })
  )
  const times = execFileSync(
    binaries.ffprobe,
    [
      '-v',
      'error',
      '-select_streams',
      'V:0',
      '-show_entries',
      'frame=best_effort_timestamp_time',
      '-of',
      'csv=p=0',
      path
    ],
    { encoding: 'utf8' }
  )
    .split('\n')
    .filter((l) => /^\d/.test(l))
    .map(parseFloat)
  return { video: info.streams[0], audio: info.streams[1], times, duration: Number(info.format.duration) }
}

describe('Upscale export', () => {
  it('uses a real temporal denoiser from the selected FFmpeg build', () => {
    expect(videoEngine.denoiseFilter(' TS hqdn3d V->V\n TS atadenoise V->V')).toBe('hqdn3d=0:0:2:1.5')
    expect(videoEngine.denoiseFilter(' .. afftdn A->A\r\n TS atadenoise V->V')).toContain('atadenoise=s=5')
    expect(() => videoEngine.denoiseFilter(' .. afftdn A->A')).toThrow(/帧间降噪/)
  })

  let dir: string
  let controller: AbortController
  let ctx: TaskExecutionContext
  let outputs: string[]
  const run = (id: string, path: string, options: Record<string, unknown>) => {
    const handler = getBackendToolHandler(id + '-upscale')
    expect(handler, 'missing ' + id + ' upscale handler').toBeDefined()
    return handler!.execute(path, { model: 'upscayl-lite-4x', ...options }, ctx)
  }

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'tw-sr 实测 '))
    controller = new AbortController()
    outputs = []
    ctx = {
      taskId: 'sr',
      signal: controller.signal,
      reportProgress: () => undefined,
      registerTempPath: () => () => undefined,
      allowOutputPath: async (path) => {
        outputs.push(path)
      },
      resolveBinary: async (id) => (existsSync(binaries[id]) ? binaries[id] : null)
    }
  })
  afterEach(async () => {
    vi.restoreAllMocks()
    await rm(dir, { recursive: true, force: true })
  })

  it('does not disguise a missing AI engine as successful interpolation', async () => {
    const input = join(dir, 'a.png')
    await sharp({ create: { width: 48, height: 64, channels: 3, background: 'red' } })
      .png()
      .toFile(input)
    ctx.resolveBinary = async () => null
    await expect(run('image', input, {})).rejects.toThrow(/Upscayl/)
    expect(await readdir(dir)).toEqual(['a.png'])
  })

  it.skipIf(!hasAI)(
    'enhances an oriented transparent image at exact size and supports conflicts and format conversion',
    async () => {
      const input = join(dir, '透明 素材.png')
      await sharp({ create: { width: 64, height: 48, channels: 4, background: '#ff000080' } })
        .withMetadata({ orientation: 6 })
        .png()
        .toFile(input)
      const first = await run('image', input, {})
      expect(await sharp(first.outputPath).metadata()).toMatchObject({
        width: 96,
        height: 128,
        hasAlpha: true
      })
      const stats = await sharp(first.outputPath).stats()
      expect(stats.channels[3].mean).toBeCloseTo(128, 0)
      expect((await run('image', input, { conflictPolicy: 'skip' })).skipped).toBe(true)
      const second = await run('image', input, { scale: 3, format: 'jpeg' })
      expect(await sharp(second.outputPath).metadata()).toMatchObject({
        format: 'jpeg',
        width: 144,
        height: 192,
        hasAlpha: false
      })
      expect(outputs).toContain(second.outputPath)
      expect(await readdir(dir)).toHaveLength(3)
    }
  )

  it.skipIf(!hasAI)('rejects an unavailable model and leaves source and destination intact', async () => {
    const input = join(dir, 'invalid.png')
    await writeFile(input, 'bad')
    await expect(run('image', input, { model: 'unavailable-4x' })).rejects.toThrow(/模型/)
    expect(await readdir(dir)).toEqual(['invalid.png'])
  })

  it.skipIf(!hasReal)(
    'combines TTA and a native 4× model with downsampling and a nonuniform alpha channel',
    async () => {
      const input = join(dir, '图标.png')
      const rgb = Buffer.alloc(64 * 48 * 4, 120)
      for (let pixel = 0; pixel < 64 * 48; pixel++) {
        rgb[pixel * 4 + 3] = pixel % 64 < 32 ? 0 : 255
      }
      await sharp(rgb, { raw: { width: 64, height: 48, channels: 4 } })
        .png()
        .toFile(input)
      const result = await run('image', input, {
        model: 'upscayl-lite-4x',
        scale: 2,
        tta: true,
        format: 'webp'
      })
      const decoded = await sharp(result.outputPath).raw().toBuffer({ resolveWithObject: true })
      expect(decoded.info).toMatchObject({ width: 128, height: 96, channels: 4 })
      expect(decoded.data[3]).toBe(0)
      expect(decoded.data.at(-1)).toBe(255)
    }
  )

  function createMovie(name: string, frames: number, variable: boolean, audio: boolean) {
    const input = join(dir, name + '.mp4')
    execFileSync(binaries.ffmpeg, [
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=96x64:rate=24000/1001',
      ...(audio ? ['-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=stereo:d=1', '-c:a', 'aac'] : []),
      '-frames:v',
      String(frames),
      '-c:v',
      'mpeg4',
      ...(variable ? ['-vf', 'setpts=PTS+gte(N\\,3)*4'] : []),
      '-fps_mode',
      'passthrough',
      input
    ])
    return input
  }

  it.skipIf(!hasAI || !hasAV)(
    'preserves variable presentation times, audio and total frame count of a full video',
    async () => {
      const input = createMovie('时间 戳', 20, true, true)
      const source = probe(input)
      const result = await run('video', input, { scale: 2 })
      const output = probe(result.outputPath)
      expect(output.video).toMatchObject({ width: 192, height: 128 })
      expect(output.audio.codec_name).toBe('aac')
      expect(output.times).toHaveLength(20)
      output.times.forEach((time, index) => expect(time).toBeCloseTo(source.times[index], 4))
      expect(output.duration).toBeCloseTo(source.duration, 2)
      expect(outputs).toEqual([result.outputPath])
      expect(await readdir(dir)).toHaveLength(2)
    }
  )

  it.skipIf(!hasAI || !hasAV)(
    'streams multiple batches including the tail, without audio or frame-rate rounding',
    async () => {
      const input = createMovie('整段', 67, false, false)
      const result = await run('video', input, { scale: 3 })
      const output = probe(result.outputPath)
      expect(output.video).toMatchObject({ width: 288, height: 192, avg_frame_rate: '24000/1001' })
      expect(output.times).toEqual(probe(input).times)
      expect(output.audio).toBeUndefined()
      expect(await readdir(dir)).toHaveLength(2)
    },
    90000
  )

  it.skipIf(!hasAI || !hasAV)('aborts mid-video and removes scratch and unfinished output', async () => {
    const input = createMovie('取消', 65, false, true)
    ctx.reportProgress = (p) => {
      if ((p.current ?? 0) > 0) controller.abort()
    }
    await expect(run('video', input, {})).rejects.toThrow()
    expect(controller.signal.aborted).toBe(true)
    expect(outputs).toEqual([])
    expect(await readdir(dir)).toEqual(['取消.mp4'])
  })

  it.skipIf(!hasReal || !hasAV)(
    'upscales a complete video and a photo using only the portable Real-ESRGAN package',
    async () => {
      ctx.resolveBinary = async (id) => (id === 'upscayl-bin' ? null : binaries[id])
      const movie = createMovie('动漫片段', 12, false, true)
      const video = await run('video', movie, { model: 'upscayl-lite-4x', scale: 3, keepAudio: false })
      const info = probe(video.outputPath)
      expect(info.video).toMatchObject({ width: 288, height: 192 })
      expect(info.times).toHaveLength(12)
      expect(info.audio).toBeUndefined()
      const photo = join(dir, 'general.jpg')
      await sharp({ create: { width: 68, height: 65, channels: 3, background: 'red' } })
        .jpeg()
        .toFile(photo)
      const image = await run('image', photo, { model: 'upscayl-lite-4x', scale: 2 })
      expect(await sharp(image.outputPath).metadata()).toMatchObject({ width: 136, height: 130 })
    },
    90000
  )

  it.skipIf(!hasAV || !hasReal || (!process.env.TEST_MODEL_DIR && !process.env.TEST_MODELSCOPE))(
    'installs the signed packs and runs actual image, video and preview jobs with no external app',
    async () => {
      const manager = new ModelManager({
        directory: join(dir, 'models'),
        request: process.env.TEST_MODELSCOPE
          ? undefined
          : async (url) => {
              const file = new URL(url).pathname.split('/1.0.0/')[1]
              return new Response(await readFile(join(process.env.TEST_MODEL_DIR!, file)))
            }
      })
      if (process.env.TEST_MODELSCOPE) await manager.check()
      const resolved = new Set<string>()
      const resolveModel = async (id: string) => {
        resolved.add(id)
        return manager.resolve(id)
      }
      const image = getBackendToolHandler('image-upscale', undefined, undefined, resolveModel)!
      const video = getBackendToolHandler('video-upscale', undefined, undefined, resolveModel)!
      ctx.resolveBinary = async (id) => (id === 'upscayl-bin' ? null : binaries[id])
      const movie = createMovie('样片', 7, false, true)
      const photo = join(dir, '样图.png')
      await sharp({ create: { width: 72, height: 52, channels: 3, background: 'purple' } })
        .png()
        .toFile(photo)
      for (const { id: model } of (await manager.list()).entries) {
        await manager.install(model)
        if (!model.startsWith('nanovsr-') && model !== 'realesr-animevideov3') {
          const out = await image.execute(photo, { model, scale: 2, tta: model.endsWith('anime') }, ctx)
          expect(await sharp(out.outputPath).metadata()).toMatchObject({ width: 144, height: 104 })
        } else {
          const out = await video.execute(movie, { model, scale: 3 }, ctx)
          expect(probe(out.outputPath).video).toMatchObject({ width: 288, height: 192 })
          if (model === 'nanovsr-5.4m') {
            const preview = await video.execute(movie, { model, scale: 2, previewAt: 0.2 }, ctx)
            expect(await sharp(String(preview.extra!.afterPath)).metadata()).toMatchObject({
              width: 192,
              height: 128
            })
          }
        }
        expect(resolved.has(model)).toBe(true)
        await manager.remove(model)
      }
      await expect(video.execute(movie, { model: 'nanovsr-1.7m' }, ctx)).rejects.toThrow(/模型管理/)
      await cleanupUpscalePreviews()
    },
    300000
  )

  it.skipIf(!hasAI || !hasAV)(
    'handles camera rotation, two audio tracks, PCM conversion and denoising',
    async () => {
      const source = createMovie('camera', 12, false, true)
      const movie = join(dir, 'rotated.mov')
      execFileSync(binaries.ffmpeg, [
        '-v',
        'error',
        '-display_rotation',
        '90',
        '-i',
        source,
        '-map',
        '0:v:0',
        '-map',
        '0:a:0',
        '-map',
        '0:a:0',
        '-c',
        'copy',
        '-c:a:1',
        'pcm_s16le',
        movie
      ])
      const result = await run('video', movie, { stabilize: true })
      const decoded = probe(result.outputPath)
      expect(decoded.video).toMatchObject({ width: 128, height: 192 })
      expect(decoded.times).toHaveLength(12)
      const audios = execFileSync(
        binaries.ffprobe,
        [
          '-v',
          'error',
          '-select_streams',
          'a',
          '-show_entries',
          'stream=codec_name',
          '-of',
          'csv=p=0',
          result.outputPath
        ],
        { encoding: 'utf8' }
      )
      expect(audios.trim().split(/\r?\n/)).toEqual(['aac', 'aac'])
    }
  )

  it.skipIf(!hasAI || !hasAV)('keeps an existing export when a damaged input fails', async () => {
    const movie = join(dir, 'bad.mp4')
    const dest = join(dir, 'bad_2x.mp4')
    await writeFile(movie, 'invalid')
    await writeFile(dest, 'existing export')
    await expect(run('video', movie, { conflictPolicy: 'overwrite' })).rejects.toThrow(/视频/)
    expect(await readdir(dir)).toEqual(['bad.mp4', 'bad_2x.mp4'])
    expect(await readFile(dest, 'utf8')).toBe('existing export')
  })

  it.skipIf(!hasAV)(
    'uses adjacent frames in NanoVSR, preserving first and last frames and uneven timing',
    async () => {
      const input = createMovie('时序', 11, true, true)
      ctx.resolveBinary = async (id) => (id === 'ffmpeg' || id === 'ffprobe' ? binaries[id] : null)
      const out = await run('video', input, { model: 'nanovsr-644k', scale: 4 })
      const meta = probe(out.outputPath)
      expect(meta.times).toEqual(probe(input).times)
      expect(meta.video).toMatchObject({ width: 384, height: 256 })
      expect(meta.audio.codec_name).toBe('aac')
      expect(out.extra).toMatchObject({ engine: 'NanoVSR', frames: 11 })
      expect(await readdir(dir)).toHaveLength(2)
    },
    60000
  )

  it.skipIf(!hasAV)('preserves VFR timing and audio when temporal denoising is enabled', async () => {
    const input = createMovie('降噪', 11, true, true)
    const out = await run('video', input, { model: 'nanovsr-644k', scale: 2, stabilize: true })
    const meta = probe(out.outputPath)
    expect(meta.times).toEqual(probe(input).times)
    expect(meta.audio.codec_name).toBe('aac')
    expect(meta.video).toMatchObject({ width: 192, height: 128 })
    expect(meta.video.codec_name).toBe('h264')
  })

  it.skipIf(!hasAV || process.platform !== 'win32')(
    'uses the bundled software H.264 encoder if NVENC cannot open on Windows',
    async () => {
      const realRun = processRunner.runProcess
      const calls = vi.spyOn(processRunner, 'runProcess').mockImplementation(async (bin, args, opts) => {
        if (args.includes('-encoders')) {
          return { code: 0, signal: null, stdout: 'h264_nvenc libopenh264 mpeg4', stderr: '' }
        }
        if (args.includes('h264_nvenc'))
          return { code: 1, signal: null, stdout: '', stderr: 'No NVENC device' }
        return realRun(bin, args, opts)
      })
      const input = createMovie('软件回退', 12, true, true)
      const output = await run('video', input, { model: 'nanovsr-644k', scale: 2 })
      expect(calls.mock.calls.some(([, args]) => args.includes('h264_nvenc'))).toBe(true)
      expect(probe(output.outputPath).video.codec_name).toBe('h264')
      expect(output.extra?.encoder).toBe('libopenh264')
      expect(probe(output.outputPath).times).toEqual(probe(input).times)
    }
  )

  it.skipIf(!hasAV)('processes a single-frame video with a spatial tile boundary', async () => {
    const input = join(dir, '单帧.mp4')
    execFileSync(binaries.ffmpeg, [
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      'color=c=red:size=322x90:rate=25',
      '-frames:v',
      '1',
      '-c:v',
      'mpeg4',
      input
    ])
    const out = await run('video', input, { model: 'nanovsr-644k', scale: 2 })
    const meta = probe(out.outputPath)
    expect(meta.times).toEqual([0])
    expect(meta.video).toMatchObject({ width: 644, height: 180 })
    const rgb = execFileSync(binaries.ffmpeg, [
      '-v',
      'error',
      '-i',
      out.outputPath,
      '-pix_fmt',
      'rgb24',
      '-f',
      'rawvideo',
      '-'
    ])
    for (let x = 2; x < 642; x++) expect(rgb[(644 * 90 + x) * 3]).toBeGreaterThan(210)
  })

  it.skipIf(!hasAV)(
    'previews the requested frame with its neighbours without exporting into the source folder',
    async () => {
      const input = createMovie('预览', 13, false, false)
      const result = await run('video', input, { model: 'nanovsr-644k', previewAt: 0.3, scale: 2 })
      const before = String(result.extra?.beforePath)
      const after = String(result.extra?.afterPath)
      expect(result.outputPath).toBe('')
      expect(outputs).toEqual([before, after])
      expect(await sharp(before).metadata()).toMatchObject({ width: 96, height: 64 })
      expect(await sharp(after).metadata()).toMatchObject({ width: 192, height: 128 })
      expect(await readdir(dir)).toEqual(['预览.mp4'])
      await cleanupUpscalePreviews()
      expect(existsSync(after)).toBe(false)
    }
  )

  it.skipIf(!hasAV)('tone maps HDR phone footage to SDR before inference', async () => {
    // The Windows LGPL build can create a 10-bit FFV1 fixture without libx264.
    const windows = process.platform === 'win32'
    const input = join(dir, windows ? 'HDR.mkv' : 'HDR.mp4')
    execFileSync(binaries.ffmpeg, [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=128x96:rate=12',
      '-vf',
      'format=yuv420p10le,setparams=color_primaries=bt2020:color_trc=smpte2084:colorspace=bt2020nc',
      '-c:v',
      windows ? 'ffv1' : 'libx264',
      '-frames:v',
      '4',
      input
    ])
    expect(probe(input).video.color_transfer).toBe('smpte2084')
    const out = await run('video', input, { model: 'nanovsr-644k', scale: 2 })
    const result = probe(out.outputPath)
    expect(result.video).toMatchObject({
      width: 256,
      height: 192,
      color_transfer: 'bt709',
      color_space: 'bt709'
    })
    expect(result.times).toEqual(probe(input).times)
  })

  it.skipIf(!hasAV)('reaps both pipes and the temporal worker when cancelled in flight', async () => {
    const input = createMovie('cancel-nano', 60, false, true)
    ctx.reportProgress = (p) => {
      if ((p.current ?? 0) >= 3) controller.abort()
    }
    await expect(run('video', input, { model: 'nanovsr-644k' })).rejects.toThrow()
    expect(controller.signal.aborted).toBe(true)
    expect(await readdir(dir)).toEqual(['cancel-nano.mp4'])
    expect(outputs).toHaveLength(0)
  })

  it.skipIf(!hasAV)('keeps VFR timing with a 90 kHz timebase on the MPEG-4 encoder fallback', async () => {
    const input = createMovie('wide-tb', 12, true, true)
    const source = join(dir, 'clock.mp4')
    execFileSync(binaries.ffmpeg, [
      '-v',
      'error',
      '-i',
      input,
      '-c',
      'copy',
      '-video_track_timescale',
      '90000',
      source
    ])
    advertiseEncoders(' V.S... mpeg4 ')
    const out = await run('video', source, { model: 'nanovsr-644k' })
    const result = probe(out.outputPath)
    expect(result.video.codec_name).toBe('mpeg4')
    const times = probe(source).times
    expect(result.times).toHaveLength(times.length)
    result.times.forEach((t, i) => expect(Math.abs(t - times[i])).toBeLessThan(0.0001))
  })

  it.skipIf(!hasAV)('surfaces the encoder error when its input pipe closes', async () => {
    const input = createMovie('broken-encoder', 15, false, false)
    const start = videoProcess.startProcess
    // Keep the real decoder, task cleanup and OS pipes. Only the encoder fails.
    vi.spyOn(videoProcess, 'startProcess').mockImplementation((bin, args, cwd, signal, options) => {
      if (bin !== binaries.ffmpeg || !args.includes('pipe:0')) return start(bin, args, cwd, signal, options)
      const faultyEncoder = `
          process.stdin.once('data', () => {
            console.error('编码器启动失败')
            process.stdin.destroy()
            setTimeout(() => process.exit(1), 150)
          })
        `
      return start(process.execPath, ['-e', faultyEncoder], cwd, signal, options)
    })
    await expect(run('video', input, { model: 'nanovsr-644k' })).rejects.toThrow(/编码器启动失败/)
    expect(outputs).toEqual([])
  })
})
