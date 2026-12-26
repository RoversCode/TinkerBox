import { join } from 'node:path'
import sharp from 'sharp'
import type { ImageUpscaleOptions } from '@shared/tools/upscale/manifest'
import type { TaskExecutionContext } from '../../core/tool-handler'
import type { Upscaler } from './ncnn'

export async function upscaleImage(
  input: string,
  destination: string,
  work: string,
  options: ImageUpscaleOptions,
  ctx: TaskExecutionContext,
  enhance: Upscaler
) {
  const source = sharp(input)
  const meta = await source.metadata()
  if ((meta.pages ?? 1) > 1) throw new Error('不支持多页或动画图片，请先导出静态图片')
  const width = meta.autoOrient.width * options.scale
  const height = meta.autoOrient.height * options.scale
  const rawWidth = meta.autoOrient.width * enhance.factor
  const rawHeight = meta.autoOrient.height * enhance.factor
  if (rawWidth * rawHeight > 268402689)
    throw new Error('模型输出超过 2.68 亿像素，请先裁切图片或选择更低倍率的模型')

  const normalized = join(work, 'source.png')
  const enhanced = join(work, 'result.png')
  ctx.reportProgress({ percent: 5, message: '校正方向与色彩…' })
  await source.autoOrient().removeAlpha().png({ compressionLevel: 1 }).toFile(normalized)
  ctx.reportProgress({ percent: 10, message: '模型推理中…' })
  await enhance.run(normalized, enhanced, (line) => {
    const match = line.match(/^(\d+(?:\.\d+)?)%/)
    if (match) ctx.reportProgress({ percent: 10 + Number(match[1]) * 0.8, message: '模型推理中…' })
  })
  ctx.signal.throwIfAborted()
  ctx.reportProgress({ percent: 92, message: '编码图片…' })
  let result = sharp(enhanced)
  const info = await result.metadata()
  if (info.width !== rawWidth || info.height !== rawHeight)
    throw new Error('超分尺寸不符，请检查模型的原生倍率')
  if (enhance.factor !== options.scale) result = result.resize(width, height, { fit: 'fill' })

  if (meta.hasAlpha) {
    // Keep transparency separate from the neural model. Not every NCNN model supports RGBA.
    const alpha = await sharp(input)
      .autoOrient()
      .extractChannel('alpha')
      .resize(width, height, { fit: 'fill' })
      .raw()
      .toBuffer()
    result = result.joinChannel(alpha, { raw: { width, height, channels: 1 } })
    if (options.format === 'jpeg') {
      // sharp flattens before joining channels. Materialize the alpha plane first.
      result = sharp(await result.png({ compressionLevel: 0 }).toBuffer()).flatten({ background: '#fff' })
    }
  }
  if (options.format === 'jpeg')
    result = result.jpeg({ quality: options.quality, chromaSubsampling: '4:4:4' })
  else if (options.format === 'webp') result = result.webp({ quality: options.quality })
  else result = result.png()
  await result.toFile(destination)
  return { width, height }
}
