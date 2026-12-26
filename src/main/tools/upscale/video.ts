import { access, mkdir, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import type { Readable } from 'node:stream'
import sharp from 'sharp'
import type { VideoUpscaleOptions } from '@shared/tools/upscale/manifest'
import { runProcess } from '../../core/process-runner'
import type { TaskExecutionContext } from '../../core/tool-handler'
import type { Upscaler } from './ncnn'
import { probeVideo, scanTimeline, sdrDecodeArgs } from './video-probe'
import { startProcess } from './video-process'

export function denoiseFilter(filters: string): string {
  if (/\bhqdn3d\s+V->V/.test(filters)) return 'hqdn3d=0:0:2:1.5'
  // The Windows LGPL build includes adaptive temporal averaging, but lacks hqdn3d.
  // Keep the window short and reject large differences to avoid smearing motion.
  if (/\batadenoise\s+V->V/.test(filters)) {
    return 'atadenoise=s=5:0a=0.012:0b=0.024:1a=0.012:1b=0.024:2a=0.012:2b=0.024'
  }
  throw new Error('当前 FFmpeg 不支持帧间降噪，请关闭「轻度帧间降噪」或在设置中更换 FFmpeg')
}

async function encoderOptions(
  ffmpeg: string,
  quality: VideoUpscaleOptions['quality'],
  width: number,
  height: number,
  fps: number,
  signal: AbortSignal
) {
  const res = await runProcess(ffmpeg, ['-hide_banner', '-encoders'], { signal, timeoutMs: 10000 })
  const crf = { compact: 23, balanced: 18, high: 15 }[quality]
  if (/\blibx264\b/.test(res.stdout)) {
    return ['-c:v', 'libx264', '-preset', 'fast', '-crf', String(crf), '-threads', '4']
  }
  // The Windows LGPL bundle omits libx264. Chromium may only play the audio of
  // MPEG-4 Part 2, so try H.264 at the actual output size before starting the job.
  if (width % 2 === 0 && height % 2 === 0) {
    const bpp = { compact: 0.1, balanced: 0.2, high: 0.35 }[quality]
    const bitrate = String(Math.max(512000, Math.round(width * height * (fps || 25) * bpp)))
    const candidates = [
      ['h264_nvenc', '-preset', 'p4', '-rc', 'vbr', '-cq', String(crf), '-b:v', '0', '-bf', '0'],
      ['libopenh264', '-profile:v', 'high', '-allow_skip_frames', '0', '-b:v', bitrate, '-threads', '4'],
      ['h264_mf', '-b:v', bitrate, '-bf', '0']
    ]
    for (const [encoder, ...settings] of candidates) {
      if (!res.stdout.includes(encoder)) continue
      signal.throwIfAborted()
      const codec = ['-c:v', encoder, ...settings]
      // FFmpeg advertises NVENC even on a PC without an NVIDIA GPU.
      const probe = await runProcess(
        ffmpeg,
        [
          '-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'color=s=' + width + 'x' + height,
          '-frames:v', '1', '-pix_fmt', 'yuv420p', ...codec, '-f', 'null', '-'
        ],
        { signal, timeoutMs: 10000 }
      ).catch(() => undefined)
      signal.throwIfAborted()
      if (probe?.code === 0) return codec
    }
  }
  if (/\bmpeg4\b/.test(res.stdout)) {
    return ['-c:v', 'mpeg4', '-q:v', String({ compact: 6, balanced: 3, high: 2 }[quality])]
  }
  throw new Error('FFmpeg 缺少可用的 H.264 或 MPEG-4 视频编码器，请在设置中更换版本')
}

// Use fixed-size RGB frames instead of assuming stdout chunks align with image boundaries.
async function* frames(stream: Readable, bytes: number) {
  let frame = Buffer.allocUnsafe(bytes)
  let offset = 0
  for await (const chunk of stream as AsyncIterable<Buffer>) {
    let pos = 0
    while (pos < chunk.length) {
      const copied = chunk.copy(frame, offset, pos, pos + bytes - offset)
      pos += copied
      offset += copied
      if (offset === bytes) {
        yield frame
        frame = Buffer.allocUnsafe(bytes)
        offset = 0
      }
    }
  }
  if (offset) throw new Error('解码得到不完整的视频帧')
}

export async function upscaleVideo(
  input: string,
  destination: string,
  work: string,
  options: VideoUpscaleOptions,
  ctx: TaskExecutionContext,
  enhance: Upscaler | null,
  resourcesPath: string,
  managed?: string
) {
  const { signal } = ctx
  const workerPath = join(resourcesPath, 'upscale', 'nanovsr.cjs')
  if (!enhance) {
    for (const path of [
      workerPath,
      join(managed ?? join(resourcesPath, 'upscale'), options.model + '.onnx')
    ]) {
      await access(path).catch(() => {
        throw new Error('缺少时序超分文件，请重新安装应用。' + path)
      })
    }
  }
  const [ffmpeg, ffprobe] = await Promise.all([ctx.resolveBinary('ffmpeg'), ctx.resolveBinary('ffprobe')])
  if (!ffmpeg || !ffprobe) throw new Error('视频超分需要 FFmpeg 和 FFprobe，请检查设置')
  const info = await probeVideo(input, ffprobe, signal)
  const { width, height } = info
  const outWidth = width * options.scale
  const outHeight = height * options.scale
  if (Math.max(outWidth, outHeight) > 8192 || outWidth * outHeight > 8192 * 4320) {
    throw new Error('输出超过 8K 编码范围，请降低倍率')
  }

  ctx.reportProgress({ percent: 2, message: '分析视频时间轴…' })
  const codec = await encoderOptions(ffmpeg, options.quality, outWidth, outHeight, info.fps, signal)
  const denoise = options.stabilize
    ? denoiseFilter((await runProcess(ffmpeg, ['-hide_banner', '-filters'], { signal, timeoutMs: 10000 })).stdout)
    : undefined
  const timeline = await scanTimeline(input, ffprobe, work, info, signal)
  const { count, fps, vfr, offset, lastDuration } = timeline
  const [num, den] = info.timeBase.split('/').map(Number)
  // MPEG-4 Part 2 limits the time-base denominator to 65535. Cameras often use 90000.
  const rescaleClock = vfr && codec.includes('mpeg4') && den > 65535
  const lastTicks = rescaleClock
    ? Math.max(1, Math.round(((lastDuration * num) / den) * 60000))
    : lastDuration
  const filters = [
    ...(denoise ? [denoise] : []),
    ...(vfr ? ['fsync=file=timing.txt'] : []),
    ...(rescaleClock ? ['settb=1/60000'] : []),
    ...(offset ? ['setpts=PTS+' + offset.toFixed(6) + '/TB'] : []),
    'scale=' + outWidth + ':' + outHeight + ':flags=lanczos:out_color_matrix=bt709:out_range=tv',
    'setsar=' + info.sar,
    'setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709'
  ]
  const audio = options.keepAudio && info.audioTracks > 0
  const audioArgs = audio ? ['-map', '1:a', '-c:a', 'copy'] : ['-an']
  if (audio) {
    info.audioCodecs.forEach((name, i) => {
      if (!['aac', 'mp3', 'alac'].includes(name)) audioArgs.push('-c:a:' + i, 'aac', '-b:a:' + i, '192k')
    })
  }
  const flags = ['-hide_banner', '-v', 'error', '-xerror', '-nostdin']
  const readSource = ['-protocol_whitelist', 'file', '-i', input]
  const decode = [
    ...flags,
    ...readSource,
    '-map',
    '0:V:0',
    '-an',
    '-sn',
    '-dn',
    ...sdrDecodeArgs(info),
    '-fps_mode',
    'passthrough',
    '-pix_fmt',
    'rgb24',
    '-f',
    'rawvideo',
    'pipe:1'
  ]
  const incoming = enhance
    ? ['-f', 'image2pipe', '-c:v', 'png']
    : ['-f', 'rawvideo', '-pix_fmt', 'rgb24', '-video_size', width * 4 + 'x' + height * 4]
  const encode = [
    ...flags,
    '-y',
    ...incoming,
    '-framerate',
    fps,
    '-i',
    'pipe:0',
    ...(audio ? readSource : []),
    '-map',
    '0:v:0',
    ...audioArgs,
    '-vf',
    filters.join(','),
    '-fps_mode',
    'passthrough',
    ...codec,
    // fsync keeps the input frame duration in ticks. Set the last packet duration explicitly.
    ...(vfr ? ['-enc_time_base', 'filter', '-bf', '0', '-bsf:v', 'setts=duration=' + lastTicks] : []),
    '-pix_fmt',
    (outWidth % 2 || outHeight % 2) && codec.includes('libx264') ? 'yuv444p' : 'yuv420p',
    '-colorspace',
    'bt709',
    '-movflags',
    '+faststart',
    '-f',
    'mp4',
    destination
  ]

  const started = Date.now()
  function progress(current: number) {
    const elapsed = (Date.now() - started) / 1000
    const eta = current > 0 ? Math.round(((count - current) * elapsed) / current) : 0
    const remaining = eta > 0 ? ' · 约剩 ' + (eta < 60 ? eta + ' 秒' : Math.ceil(eta / 60) + ' 分钟') : ''
    ctx.reportProgress({
      percent: 4 + (92 * current) / count,
      current,
      total: count,
      message: '超分 ' + current + ' / ' + count + ' 帧' + remaining
    })
  }
  progress(0)
  const decoder = startProcess(ffmpeg, decode, work, signal)
  const encoder = startProcess(ffmpeg, encode, work, signal)
  const children = [decoder, encoder]
  const pumps: Promise<void>[] = []
  try {
    if (enhance) {
      const images = ncnnFrames(decoder.child.stdout, width, height, work, count, enhance, ctx, progress)
      pumps.push(pipeline(images, encoder.child.stdin, { signal }))
    } else {
      // Run native ONNX work in an isolated process. FFmpeg backpressure bounds both pipes.
      const worker = startProcess(
        process.execPath,
        [
          workerPath,
          require.resolve('onnxruntime-node').replace(/app\.asar([/\\])/, 'app.asar.unpacked$1'),
          String(width),
          String(height),
          options.model,
          join(resourcesPath, 'bin', process.platform + '-' + process.arch),
          managed ?? ''
        ],
        work,
        signal,
        { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, onProgress: progress }
      )
      children.push(worker)
      pumps.push(
        pipeline(decoder.child.stdout, worker.child.stdin, { signal }),
        pipeline(worker.child.stdout, encoder.child.stdin, { signal })
      )
    }
    await Promise.all([...pumps, ...children.map((child) => child.done)])
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    if (code === 'EPIPE' || code === 'ERR_STREAM_PREMATURE_CLOSE') {
      // A writer may observe a closed pipe before the child exits. Prefer its diagnostic.
      await Promise.allSettled(children.map((child) => child.stop()))
      const reason = [encoder, ...children].map((child) => child.diagnostic()).find(Boolean)
      throw new Error(reason || '视频管道提前关闭，请检查编码器、内存和磁盘空间')
    }
    throw err
  } finally {
    await Promise.allSettled([...children.map((child) => child.stop()), ...pumps])
  }
  signal.throwIfAborted()
  const out = await probeVideo(destination, ffprobe, signal)
  if (
    out.frames !== count ||
    out.width !== outWidth ||
    out.height !== outHeight ||
    out.audioTracks !== (audio ? info.audioTracks : 0) ||
    Math.abs(out.duration - timeline.duration) > 0.01
  ) {
    throw new Error('输出视频的帧数、时长、分辨率或音轨校验失败，已撤销本次导出')
  }
  return {
    encoder: codec[1],
    width: outWidth,
    height: outHeight,
    frames: count,
    duration: out.duration,
    audioTracks: out.audioTracks
  }
}

async function* ncnnFrames(
  stream: Readable,
  width: number,
  height: number,
  work: string,
  count: number,
  enhance: Upscaler,
  ctx: TaskExecutionContext,
  progress: (current: number) => void
) {
  const { signal } = ctx
  // At most one chunk of lossless PNGs on disk, even for a feature-length movie.
  const bytes = width * height * 3
  const batchSize = Math.max(
    1,
    Math.min(48, Math.floor((384 * 1024 ** 2) / (bytes * (1 + enhance.factor ** 2))))
  )
  const sourceDir = join(work, 'in')
  const targetDir = join(work, 'out')
  await mkdir(sourceDir)
  await mkdir(targetDir)
  let sent = 0
  const names: string[] = []
  async function* flushBatch() {
    let done = 0
    await enhance.run(sourceDir, targetDir, (line) => {
      if (/\.png done\s*$/i.test(line) && done < names.length) progress(sent + ++done)
    })
    for (const name of names) {
      signal.throwIfAborted()
      const data = await readFile(join(targetDir, name)).catch(() => {
        throw new Error('模型未能输出第 ' + (sent + 1) + ' 帧，请检查显存和临时磁盘空间')
      })
      if (
        data.length < 24 ||
        data.readUInt32BE(16) !== width * enhance.factor ||
        data.readUInt32BE(20) !== height * enhance.factor
      ) {
        throw new Error('第 ' + (sent + 1) + ' 帧尺寸与所选倍率不符')
      }
      yield data
      sent++
      await Promise.all([rm(join(targetDir, name)), rm(join(sourceDir, name))])
    }
    names.length = 0
    progress(sent)
  }
  for await (const frame of frames(stream, bytes)) {
    signal.throwIfAborted()
    const name = String(names.length).padStart(6, '0') + '.png'
    await sharp(frame, { raw: { width, height, channels: 3 } })
      .png({ compressionLevel: 0 })
      .toFile(join(sourceDir, name))
    names.push(name)
    if (names.length === batchSize) yield* flushBatch()
  }
  if (names.length) yield* flushBatch()
  if (sent !== count) throw new Error('解码帧数与时间轴不一致，请检查源视频')
  ctx.reportProgress({ percent: 97, message: '正在封装 MP4…' })
}
