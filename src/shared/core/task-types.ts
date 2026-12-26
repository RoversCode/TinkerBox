import { z } from 'zod'

export const OutputLocationModeSchema = z.enum(['source-dir', 'custom-dir'])
export type OutputLocationMode = z.infer<typeof OutputLocationModeSchema>

export const ConflictPolicySchema = z.enum(['auto-rename', 'skip', 'overwrite'])
export type ConflictPolicy = z.infer<typeof ConflictPolicySchema>

export type TaskStatus = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled'

export interface TaskProgress {
  percent: number
  current?: number
  total?: number
  message?: string
}

export interface TaskOutputArtifact {
  outputPath: string
  outputDir: string
  inputSize?: number
  outputSize?: number
  skipped?: boolean
  extra?: Record<string, unknown>
}

export interface TaskRecord {
  id: string
  toolId: string
  model?: string
  title: string
  inputPath?: string
  status: TaskStatus
  progress: TaskProgress
  outputPath?: string
  outputDir?: string
  artifact?: TaskOutputArtifact
  error?: string
  createdAt: number
  startedAt?: number
  finishedAt?: number
}

export interface EnqueueTaskPayload {
  toolId: string
  title: string
  inputPath: string
  options: Record<string, unknown>
}

export interface DroppedFileInfo {
  path: string
  name: string
  ext: string
  size: number
}
