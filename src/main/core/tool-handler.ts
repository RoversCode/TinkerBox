import type { TaskOutputArtifact, TaskProgress } from '@shared/core/task-types'
import type { DependencyId } from '@shared/core/tool-manifest'

export interface TaskExecutionContext {
  taskId: string
  signal: AbortSignal
  reportProgress: (progress: TaskProgress) => void
  registerTempPath: (tempPath: string) => () => void
  allowOutputPath: (outputPath: string) => Promise<void>
  resolveBinary: (id: DependencyId) => Promise<string | null>
}

export interface BackendToolHandler<TOptions = Record<string, unknown>> {
  toolId: string
  /** Tasks that share a limited resource (e.g. GPU memory) run one at a time. */
  exclusiveGroup?: string
  execute: (
    inputPath: string,
    options: TOptions,
    ctx: TaskExecutionContext
  ) => Promise<TaskOutputArtifact>
}
