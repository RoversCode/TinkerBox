import { mkdtemp, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import {
  ImageUpscaleOptions,
  VideoUpscaleOptions,
  TEMPORAL_MODELS,
  type UpscaleKind
} from '@shared/tools/upscale/manifest'
import {
  getStemWithoutExt,
  reserveTargetFilePath,
  resolveAndEnsureOutputDir,
  writeAtomically
} from '../../core/output-resolver'
import type { BackendToolHandler } from '../../core/tool-handler'
import { upscaleImage } from './image'
import { prepareUpscaler } from './ncnn'
import { previewVideo } from './preview'
import { upscaleVideo } from './video'

export type ResolveModel = (id: string) => Promise<string | undefined>

export function upscaleHandler(
  kind: UpscaleKind,
  modelsDir?: string,
  resourcesPath = join(process.cwd(), 'resources'),
  resolveModel?: ResolveModel
): BackendToolHandler {
  return {
    toolId: kind + '-upscale',
    exclusiveGroup: 'gpu',
    async execute(inputPath, raw, ctx) {
      const options = (kind === 'image' ? ImageUpscaleOptions : VideoUpscaleOptions).parse(raw)
      ctx.signal.throwIfAborted()
      const inputSize = (await stat(inputPath)).size
      const temporal = kind === 'video' && TEMPORAL_MODELS.includes(options.model)
      const managed = await resolveModel?.(options.model)
      if (temporal && options.model !== 'nanovsr-644k' && !managed) {
        throw new Error('请先在模型管理中下载 ' + options.model)
      }
      const prepare = () => (temporal ? null : prepareUpscaler(options, ctx, modelsDir, managed))
      if ('previewAt' in options && options.previewAt !== undefined) {
        return previewVideo(inputPath, options, ctx, await prepare(), resourcesPath, managed)
      }
      const outputDir = await resolveAndEnsureOutputDir({ inputPath, ...options })
      const extension = 'format' in options ? (options.format === 'jpeg' ? 'jpg' : options.format) : 'mp4'
      const target = await reserveTargetFilePath({
        outputDir,
        extension,
        conflictPolicy: options.conflictPolicy,
        baseName: getStemWithoutExt(inputPath) + '_' + options.scale + 'x'
      })
      try {
        const outputPath = target.targetPath
        if (target.skipped) {
          const outputSize = (await stat(outputPath)).size
          await ctx.allowOutputPath(outputPath)
          return { inputSize, outputSize, outputPath, outputDir, skipped: true }
        }
        const enhance = await prepare()
        const { result, size } = await writeAtomically(
          outputPath,
          async (destination) => {
            const work = await mkdtemp(join(outputDir, '.tinkerbox-sr-'))
            try {
              return 'format' in options
                ? await upscaleImage(inputPath, destination, work, options, ctx, enhance!)
                : await upscaleVideo(
                    inputPath,
                    destination,
                    work,
                    options,
                    ctx,
                    enhance,
                    resourcesPath,
                    managed
                  )
            } finally {
              await rm(work, { recursive: true, force: true, maxRetries: 4 })
            }
          },
          ctx.signal,
          ctx.registerTempPath
        )
        await ctx.allowOutputPath(outputPath)
        return {
          inputSize,
          outputSize: size,
          outputPath,
          outputDir,
          extra: {
            ...result,
            model: options.model,
            engine: enhance?.engine ?? 'NanoVSR',
            scale: options.scale
          }
        }
      } finally {
        target.release()
      }
    }
  }
}
