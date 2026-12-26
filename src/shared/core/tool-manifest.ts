import type { z } from 'zod'

export type ToolCategory = 'document' | 'image' | 'media' | 'dev' | 'other'
export type ExecutionMode = 'renderer' | 'file-batch' | 'custom-workspace'
export type DependencyId = 'ffmpeg' | 'ffprobe' | 'upscayl-bin' | 'realesrgan-ncnn-vulkan'

export interface ToolManifest<TOptionsSchema extends z.ZodTypeAny = z.ZodTypeAny> {
  id: string
  name: string
  shortName: string
  description: string
  category: ToolCategory
  icon: string
  keywords: string[]
  executionMode: ExecutionMode
  acceptExtensions?: string[]
  requiredDeps?: DependencyId[]
  optionsSchema: TOptionsSchema
}

export interface ToolManifestDTO {
  id: string
  name: string
  shortName: string
  description: string
  category: ToolCategory
  icon: string
  keywords: string[]
  executionMode: ExecutionMode
  acceptExtensions?: string[]
  requiredDeps?: DependencyId[]
}

export const TOOL_CATEGORY_LABELS: Record<ToolCategory, string> = {
  image: '图像处理',
  document: '文档工具',
  media: '音视频',
  dev: '开发辅助',
  other: '其他工具'
}
