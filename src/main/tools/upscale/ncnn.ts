import { nativeScale, type UpscaleOptions } from '@shared/tools/upscale/manifest'
import { runProcess } from '../../core/process-runner'
import type { TaskExecutionContext } from '../../core/tool-handler'
import { ANIME_VIDEO, findModels, findPortableModels } from './models'

export async function prepareUpscaler(
  options: UpscaleOptions,
  ctx: TaskExecutionContext,
  modelsDir?: string,
  managed?: string
) {
  const [upscayl, portable] = await Promise.all([
    ctx.resolveBinary('upscayl-bin'),
    ctx.resolveBinary('realesrgan-ncnn-vulkan')
  ])
  if (!upscayl && !portable) throw new Error('找不到 Real-ESRGAN 或 Upscayl，请在设置中检查引擎路径')
  const basic =
    options.model === 'upscayl-lite-4x' && portable
      ? (await findPortableModels(portable)).get(options.model)
      : undefined
  const localDir = !managed && !basic && upscayl && (await findModels(upscayl, modelsDir)).get(options.model)
  const binary = localDir ? upscayl : portable
  const folder =
    managed ||
    basic ||
    localDir ||
    (portable && (await findPortableModels(portable, modelsDir)).get(options.model))
  if (!binary || !folder)
    throw new Error('未找到模型 ' + options.model + '，请检查 .bin 与 .param 是否齐全，再刷新模型')

  const native = nativeScale(options.model)
  if (options.scale > native) throw new Error('所选模型最高支持 ' + native + '×，请切换模型或降低倍率')
  // The portable binary always returns the native scale except for AnimeVideo.
  // Downsample only *after* neural inference when a smaller output was requested.
  const factor = localDir || options.model === ANIME_VIDEO ? options.scale : native
  const engine = localDir ? 'Upscayl' : 'Real-ESRGAN'
  return {
    factor,
    engine,
    async run(input: string, output: string, onProgress: (raw: string) => void) {
      ctx.signal.throwIfAborted()
      const args = [
        '-i',
        input,
        '-o',
        output,
        '-m',
        folder,
        '-n',
        options.model,
        ...(localDir ? ['-z', String(native)] : []),
        '-s',
        String(factor),
        '-f',
        'png',
        '-v'
      ]
      if ('tta' in options && options.tta) args.push('-x')
      const res = await runProcess(binary, args, {
        signal: ctx.signal,
        onStderrLine: onProgress,
        onStdoutLine: onProgress
      })
      if (res.code !== 0 || /failed to (load|create|open)|find_blob_index_by_name failed/i.test(res.stderr)) {
        throw new Error(
          engine +
            ' 超分失败，请检查模型及 Vulkan 显卡驱动。' +
            (res.stderr || res.stdout || res.signal || '').trim().slice(-360)
        )
      }
    }
  }
}

export type Upscaler = Awaited<ReturnType<typeof prepareUpscaler>>
