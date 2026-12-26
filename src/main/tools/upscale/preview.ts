import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { VideoUpscaleOptions } from '@shared/tools/upscale/manifest'
import type { TaskExecutionContext } from '../../core/tool-handler'
import { runProcess } from '../../core/process-runner'
import type { Upscaler } from './ncnn'
import { probeVideo, sdrDecodeArgs } from './video-probe'
import { upscaleVideo } from './video'

const previews: string[] = []
const remove = (dir: string) => rm(dir, { recursive: true, force: true, maxRetries: 3 })

export async function cleanupUpscalePreviews() {
  await Promise.allSettled(previews.splice(0).map(remove))
}

// Sample the selected position with nearby frames and use the same model, filters,
// encoder and scale as a full export. Only keep the two display images.
export async function previewVideo(
  input: string,
  options: VideoUpscaleOptions,
  ctx: TaskExecutionContext,
  enhance: Upscaler | null,
  resourcesPath: string,
  managed?: string
) {
  const [ffmpeg, ffprobe] = await Promise.all([ctx.resolveBinary('ffmpeg'), ctx.resolveBinary('ffprobe')])
  if (!ffmpeg || !ffprobe) throw new Error('预览需要 FFmpeg 与 FFprobe')
  const info = await probeVideo(input, ffprobe, ctx.signal)
  const fps = info.fps || 25
  const position = Math.max(0, Math.min(options.previewAt ?? 0, info.duration - 1 / fps))
  const start = Math.max(0, position - 2 / fps)
  const dir = await mkdtemp(join(tmpdir(), 'tinkerbox-sr-preview-'))
  const beforePath = join(dir, 'before.png')
  const afterPath = join(dir, 'after.png')
  const ff = async (args: string[]) => {
    const res = await runProcess(
      ffmpeg,
      ['-nostdin', '-v', 'error', '-y', '-protocol_whitelist', 'file', ...args],
      { signal: ctx.signal, timeoutMs: 60000 }
    )
    if (res.code) throw new Error('截取预览画面失败。' + res.stderr.slice(-200))
  }
  try {
    const work = await mkdtemp(join(dir, 'work-'))
    const clip = join(work, 'clip.mkv')
    const result = join(work, 'result.mp4')
    await ff([
      '-ss',
      String(start),
      '-i',
      input,
      '-map',
      '0:V:0',
      ...sdrDecodeArgs(info),
      '-frames:v',
      '5',
      '-fps_mode',
      'passthrough',
      '-c:v',
      'ffv1',
      '-level',
      '3',
      '-pix_fmt',
      'bgr0',
      clip
    ])
    const { frames } = await upscaleVideo(
      clip,
      result,
      work,
      { ...options, keepAudio: false },
      ctx,
      enhance,
      resourcesPath,
      managed
    )
    const index = Math.min(frames - 1, Math.round((position - start) * fps))
    for (const [file, dest] of [
      [clip, beforePath],
      [result, afterPath]
    ]) {
      await ff(['-i', file, '-vf', 'select=eq(n\\,' + index + ')', '-frames:v', '1', dest])
      await stat(dest)
    }
    await remove(work)
    ctx.signal.throwIfAborted()
    await ctx.allowOutputPath(beforePath)
    await ctx.allowOutputPath(afterPath)
    previews.push(dir)
    if (previews.length > 6) await remove(previews.shift()!)
    return {
      outputDir: '',
      outputPath: '',
      extra: {
        beforePath,
        afterPath,
        position,
        model: options.model,
        scale: options.scale,
        quality: options.quality,
        stabilize: options.stabilize
      }
    }
  } catch (error) {
    await remove(dir)
    throw error
  }
}
