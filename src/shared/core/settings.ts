import { z } from 'zod'
import { ConflictPolicySchema, OutputLocationModeSchema } from './task-types'
import type { DependencyId } from './tool-manifest'

export const ThemeModeSchema = z.enum(['system', 'light', 'dark'])
export type ThemeMode = z.infer<typeof ThemeModeSchema>

export const DependencyIdSchema = z.enum(['ffmpeg', 'ffprobe', 'upscayl-bin', 'realesrgan-ncnn-vulkan'])

export const AppSettingsSchema = z.object({
  version: z.literal(1).default(1),
  theme: ThemeModeSchema.default('system'),
  maxConcurrency: z.number().int().min(1).max(8).default(3),
  defaultOutputMode: OutputLocationModeSchema.default('source-dir'),
  defaultOutputDir: z.string().default(''),
  upscaleModelsDir: z.string().default(''),
  defaultConflictPolicy: ConflictPolicySchema.default('auto-rename'),
  pinnedToolIds: z.array(z.string()).default(['image-process', 'pdf-to-image', 'audio-process']),
  binaryOverrides: z
    .record(z.string(), z.string())
    .default({}),
  toolOptions: z
    .record(z.string(), z.record(z.string(), z.unknown()))
    .default({})
})

export type AppSettings = z.infer<typeof AppSettingsSchema>

export type AppSettingsPatch = Partial<Omit<AppSettings, 'version'>>

export interface DependencyStatus {
  id: DependencyId
  available: boolean
  path?: string
  version?: string
  models?: string[]
  source?: 'override' | 'bundled' | 'common-path' | 'env-path'
  error?: string
}

export function createDefaultSettings(): AppSettings {
  return AppSettingsSchema.parse({})
}
