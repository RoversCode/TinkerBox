import { z } from 'zod'
import { ConflictPolicySchema, OutputLocationModeSchema } from '../../core/task-types'
import type { ToolManifest } from '../../core/tool-manifest'

export const PdfImageFormatSchema = z.enum(['png', 'jpeg', 'webp'])
export type PdfImageFormat = z.infer<typeof PdfImageFormatSchema>

export const PdfOutputOrgSchema = z.enum(['subfolder', 'flat'])
export type PdfOutputOrg = z.infer<typeof PdfOutputOrgSchema>

export const PdfToImageOptionsSchema = z.object({
  format: PdfImageFormatSchema.default('png'),
  dpi: z.number().int().min(36).max(600).default(150),
  quality: z.number().int().min(1).max(100).default(90),
  pageRangeMode: z.enum(['all', 'custom']).default('all'),
  pageRange: z.string().default(''),
  outputOrg: PdfOutputOrgSchema.default('subfolder'),
  outputMode: OutputLocationModeSchema.default('source-dir'),
  customOutputDir: z.string().default(''),
  conflictPolicy: ConflictPolicySchema.default('auto-rename')
})

export type PdfToImageOptions = z.infer<typeof PdfToImageOptionsSchema>

export const PDF_ACCEPT_EXTENSIONS = ['.pdf']

export const pdfToImageManifest: ToolManifest<typeof PdfToImageOptionsSchema> = {
  id: 'pdf-to-image',
  name: 'PDF 转图片',
  shortName: 'PDF 转图',
  description: '离线高清将 PDF 逐页导出为 PNG / JPG / WebP，支持自定义页码范围、DPI 分辨率与加密文档密码解锁',
  category: 'document',
  icon: 'file-image',
  keywords: ['pdf', '图片', '文档', '转图', '导出', 'png', 'jpg', 'webp', 'dpi', '分页'],
  executionMode: 'custom-workspace',
  acceptExtensions: PDF_ACCEPT_EXTENSIONS,
  optionsSchema: PdfToImageOptionsSchema
}
