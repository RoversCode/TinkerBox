import { z } from 'zod'
import { ConflictPolicySchema, OutputLocationModeSchema } from '../../core/task-types'
import type { ToolManifest } from '../../core/tool-manifest'
import type { DependencyStatus } from '../../core/settings'

export const ModelName = z
  .string()
  .max(120)
  .regex(/^[\p{L}\p{N}_][\p{L}\p{N}_.()+ -]*$/u)

const baseOptions = z.object({
  scale: z.union([z.literal(2), z.literal(3), z.literal(4)]).default(2),
  model: ModelName.default('upscayl-lite-4x'),
  outputMode: OutputLocationModeSchema.default('source-dir'),
  customOutputDir: z.string().default(''),
  conflictPolicy: ConflictPolicySchema.default('auto-rename')
})

export const ImageUpscaleOptions = baseOptions.extend({
  format: z.enum(['png', 'jpeg', 'webp']).default('png'),
  quality: z.number().int().min(1).max(100).default(95),
  tta: z.boolean().default(false)
})

export const VideoUpscaleOptions = baseOptions.extend({
  model: ModelName.default('nanovsr-644k'),
  keepAudio: z.boolean().default(true),
  stabilize: z.boolean().default(false),
  previewAt: z.number().nonnegative().optional(),
  quality: z.enum(['compact', 'balanced', 'high']).default('balanced')
})

export type ImageUpscaleOptions = z.infer<typeof ImageUpscaleOptions>
export type VideoUpscaleOptions = z.infer<typeof VideoUpscaleOptions>
export type UpscaleOptions = ImageUpscaleOptions | VideoUpscaleOptions
export type UpscaleKind = 'image' | 'video'
export const TEMPORAL_MODELS = ['nanovsr-644k', 'nanovsr-1.7m', 'nanovsr-5.4m']

export function modelChoices(
  kind: UpscaleKind,
  deps: DependencyStatus[],
  installed: string[] = []
): string[] {
  const available = new Set(deps.filter((d) => d.available).flatMap((d) => d.models ?? []))
  // Upscayl 2.15 ships these two Real-ESRGAN parameter/weight pairs under its own labels.
  if (deps.some((d) => d.id === 'realesrgan-ncnn-vulkan' && d.source === 'bundled')) {
    if (available.has('upscayl-standard-4x')) available.delete('realesrgan-x4plus')
    if (available.has('digital-art-4x')) available.delete('realesrgan-x4plus-anime')
  }
  // Prefer an independently installed copy over an alias supplied by another app.
  for (const id of installed) {
    if (id === 'realesrgan-x4plus') available.delete('upscayl-standard-4x')
    if (id === 'realesrgan-x4plus-anime') available.delete('digital-art-4x')
    available.add(id)
  }
  const preferred =
    kind === 'image'
      ? ['upscayl-lite-4x', 'high-fidelity-4x', 'upscayl-standard-4x', 'realesrgan-x4plus']
      : [...TEMPORAL_MODELS, 'upscayl-lite-4x', 'realesr-animevideov3']
  for (const name of TEMPORAL_MODELS) {
    if (kind === 'video' && (name === 'nanovsr-644k' || installed.includes(name))) available.add(name)
    else available.delete(name)
  }
  return [...new Set([...preferred.filter((name) => available.has(name)), ...available])]
}

export interface VideoProbeResult {
  width: number
  height: number
  duration: number
  fps: number
  audioTracks: number
  frames?: number
  hdr: boolean
}

const keywords = ['超分', '超分辨率', '放大', '高清', '增强', 'upscale', 'upscayl', 'Real-ESRGAN', 'AI']

export const imageUpscaleManifest: ToolManifest<typeof ImageUpscaleOptions> = {
  id: 'image-upscale',
  name: '图片超分',
  shortName: '图片超分',
  category: 'image',
  icon: 'scan',
  description: '用本地 AI 模型批量放大照片、插画与透明素材，支持 2×、3×、4× 和原图对比',
  keywords: [...keywords, '图片', '照片', '插画'],
  executionMode: 'file-batch',
  acceptExtensions: ['.jpg', '.jpeg', '.png', '.webp', '.avif', '.tif', '.tiff'],
  optionsSchema: ImageUpscaleOptions
}

export const videoUpscaleManifest: ToolManifest<typeof VideoUpscaleOptions> = {
  id: 'video-upscale',
  name: '视频超分',
  shortName: '视频超分',
  category: 'media',
  icon: 'film',
  description: '批量放大整段视频，支持多帧时序超分，按原时间轴合成带声音的 MP4',
  keywords: [...keywords, '视频', '电影', '动漫', '4K', 'video', 'mp4', 'nanovsr', '时序'],
  executionMode: 'file-batch',
  acceptExtensions: [
    '.mp4',
    '.mov',
    '.m4v',
    '.mkv',
    '.webm',
    '.avi',
    '.flv',
    '.wmv',
    '.mts',
    '.m2ts',
    '.ts',
    '.mpg',
    '.mpeg',
    '.3gp'
  ],
  requiredDeps: ['ffmpeg', 'ffprobe'],
  optionsSchema: VideoUpscaleOptions
}

export function nativeScale(model: string): number {
  const marker = model.match(/(?:^|[-_. ])(?:([234])x|x([234]))/i)
  return Number(marker?.[1] || marker?.[2] || 4)
}
