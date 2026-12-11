import { z } from 'zod'
import { ConflictPolicySchema, OutputLocationModeSchema } from '../../core/task-types'
import type { ToolManifest } from '../../core/tool-manifest'

export const ImageOutputFormatSchema = z.enum(['original', 'webp', 'jpeg', 'png', 'avif'])
export type ImageOutputFormat = z.infer<typeof ImageOutputFormatSchema>

export const ImageCropRegionSchema = z.object({
  left: z.number().min(0),
  top: z.number().min(0),
  width: z.number().positive(),
  height: z.number().positive()
})
export type ImageCropRegion = z.infer<typeof ImageCropRegionSchema>

export const ImageTransformSchema = z.object({
  rotateDegrees: z.union([z.literal(0), z.literal(90), z.literal(180), z.literal(270)]).default(0),
  flipHorizontal: z.boolean().default(false),
  flipVertical: z.boolean().default(false),
  crop: ImageCropRegionSchema.nullable().default(null)
})
export type ImageTransform = z.infer<typeof ImageTransformSchema>

export const ImageProcessOptionsSchema = z.object({
  mode: z.enum(['batch', 'crop']).default('batch'),
  format: ImageOutputFormatSchema.default('webp'),
  quality: z.number().int().min(1).max(100).default(82),
  pngPalette: z.boolean().default(true),
  maxWidth: z.number().int().positive().nullable().default(null),
  maxHeight: z.number().int().positive().nullable().default(null),
  preserveMetadata: z.boolean().default(false),
  outputMode: OutputLocationModeSchema.default('source-dir'),
  customOutputDir: z.string().default(''),
  conflictPolicy: ConflictPolicySchema.default('auto-rename'),
  filenameSuffix: z.string().default('_processed'),
  transform: ImageTransformSchema.optional()
})

export type ImageProcessOptions = z.infer<typeof ImageProcessOptionsSchema>

export interface ImageProbeResult {
  path: string
  name: string
  size: number
  format: string
  width: number
  height: number
  rawWidth: number
  rawHeight: number
  orientation?: number
  hasAlpha: boolean
  space?: string
}

export const IMAGE_ACCEPT_EXTENSIONS = [
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.avif',
  '.tif',
  '.tiff',
  '.gif',
  '.svg'
]

export const imageProcessManifest: ToolManifest<typeof ImageProcessOptionsSchema> = {
  id: 'image-process',
  name: '图片处理',
  shortName: '图片处理',
  description: '批量格式转换（WebP / JPG / PNG / AVIF）、高压缩比瘦身，以及可视化精准裁切与旋转导出',
  category: 'image',
  icon: 'image',
  keywords: ['图片', '压缩', '转换', '裁切', '裁剪', 'webp', 'jpg', 'jpeg', 'png', 'avif', 'resize', 'crop', 'compress'],
  executionMode: 'custom-workspace',
  acceptExtensions: IMAGE_ACCEPT_EXTENSIONS,
  optionsSchema: ImageProcessOptionsSchema
}
