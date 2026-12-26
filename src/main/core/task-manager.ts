import { randomUUID } from 'node:crypto'
import type {
  EnqueueTaskPayload,
  TaskOutputArtifact,
  TaskProgress,
  TaskRecord
} from '@shared/core/task-types'
import type { DependencyId } from '@shared/core/tool-manifest'
import { safeUnlink } from './output-resolver'
import type { BackendToolHandler } from './tool-handler'

export interface TaskManagerOptions {
  maxConcurrency?: number
  progressThrottleMs?: number
  resolveHandler: (toolId: string) => BackendToolHandler | undefined
  allowOutputPath: (outputPath: string) => Promise<void>
  resolveBinary: (id: DependencyId) => Promise<string | null>
  onTasksChanged?: (tasks: TaskRecord[]) => void
}

export interface CreateExternalTaskInput {
  toolId: string
  title: string
  inputPath?: string
  outputDir: string
  total?: number
}

export class TaskManager {
  private readonly tasks = new Map<string, TaskRecord>()
  private readonly taskOrder: string[] = []
  private readonly queue: Array<{ taskId: string; payload: EnqueueTaskPayload }> = []
  private readonly controllers = new Map<string, AbortController>()
  private readonly activeTempPaths = new Map<string, Set<string>>()
  private runningCount = 0
  private readonly activeGroups = new Set<string>()
  private readonly activeModels = new Map<string, string>()
  private readonly running = new Set<Promise<void>>()
  private stopping = false
  private maxConcurrency: number
  private readonly progressThrottleMs: number
  private readonly resolveHandler: (toolId: string) => BackendToolHandler | undefined
  private readonly allowOutputPath: (outputPath: string) => Promise<void>
  private readonly resolveBinary: (id: DependencyId) => Promise<string | null>
  private readonly onTasksChanged?: (tasks: TaskRecord[]) => void
  private emitTimer: NodeJS.Timeout | undefined

  constructor(options: TaskManagerOptions) {
    this.maxConcurrency = Math.max(1, Math.min(8, options.maxConcurrency ?? 3))
    this.progressThrottleMs = options.progressThrottleMs ?? 90
    this.resolveHandler = options.resolveHandler
    this.allowOutputPath = options.allowOutputPath
    this.resolveBinary = options.resolveBinary
    this.onTasksChanged = options.onTasksChanged
  }

  setMaxConcurrency(limit: number): void {
    this.maxConcurrency = Math.max(1, Math.min(8, Math.floor(limit)))
    this.drainQueue()
  }

  listTasks(): TaskRecord[] {
    return this.taskOrder
      .map((id) => this.tasks.get(id))
      .filter((t): t is TaskRecord => t !== undefined)
      .map((t) => ({ ...t, progress: { ...t.progress }, artifact: t.artifact ? { ...t.artifact } : undefined }))
  }

  getTask(taskId: string): TaskRecord | undefined {
    const task = this.tasks.get(taskId)
    return task ? { ...task, progress: { ...task.progress } } : undefined
  }

  usesModel(id: string): boolean {
    return this.queue.some((job) => this.tasks.get(job.taskId)?.model === id) ||
      [...this.activeModels.values()].includes(id)
  }

  enqueue(payloads: EnqueueTaskPayload[]): TaskRecord[] {
    const created: TaskRecord[] = []
    for (const payload of payloads) {
      const id = randomUUID()
      const record: TaskRecord = {
        id,
        toolId: payload.toolId,
        model: payload.toolId.endsWith('-upscale') && typeof payload.options.model === 'string'
          ? payload.options.model : undefined,
        title: payload.title,
        inputPath: payload.inputPath,
        status: 'queued',
        progress: { percent: 0, message: '等待处理' },
        createdAt: Date.now()
      }
      this.tasks.set(id, record)
      this.taskOrder.unshift(id)
      this.queue.push({ taskId: id, payload })
      created.push({ ...record, progress: { ...record.progress } })
    }

    this.flushEmit()
    this.drainQueue()
    return created
  }

  createExternalTask(input: CreateExternalTaskInput): TaskRecord {
    const id = randomUUID()
    const controller = new AbortController()
    const record: TaskRecord = {
      id,
      toolId: input.toolId,
      title: input.title,
      inputPath: input.inputPath,
      outputDir: input.outputDir,
      status: 'running',
      progress: {
        percent: 0,
        current: 0,
        total: input.total,
        message: '准备导出…'
      },
      createdAt: Date.now(),
      startedAt: Date.now()
    }
    this.tasks.set(id, record)
    this.taskOrder.unshift(id)
    this.controllers.set(id, controller)
    this.activeTempPaths.set(id, new Set())
    this.flushEmit()
    return { ...record, progress: { ...record.progress } }
  }

  getExternalSignal(taskId: string): AbortSignal | undefined {
    return this.controllers.get(taskId)?.signal
  }

  isExternalCancelled(taskId: string): boolean {
    const task = this.tasks.get(taskId)
    const controller = this.controllers.get(taskId)
    if (!task) return true
    return task.status === 'cancelled' || Boolean(controller?.signal.aborted)
  }

  updateExternalProgress(taskId: string, progress: TaskProgress): void {
    const task = this.tasks.get(taskId)
    if (!task || task.status !== 'running') return
    task.progress = {
      ...progress,
      percent: Math.max(0, Math.min(100, Math.round(progress.percent)))
    }
    this.scheduleEmit()
  }

  async finishExternalTask(
    taskId: string,
    status: 'completed' | 'cancelled' | 'failed',
    details: {
      outputDir?: string
      outputPath?: string
      artifact?: TaskOutputArtifact
      message?: string
      error?: string
    }
  ): Promise<TaskRecord | null> {
    const task = this.tasks.get(taskId)
    if (!task) return null

    const controller = this.controllers.get(taskId)
    const effectiveStatus = controller?.signal.aborted ? 'cancelled' : status

    task.status = effectiveStatus
    task.finishedAt = Date.now()
    if (details.outputDir) task.outputDir = details.outputDir
    if (details.outputPath) task.outputPath = details.outputPath
    if (details.artifact) task.artifact = details.artifact
    if (effectiveStatus === 'completed') {
      task.progress = {
        ...task.progress,
        percent: 100,
        message: details.message ?? '导出完成'
      }
      task.error = undefined
    } else if (effectiveStatus === 'cancelled') {
      task.progress = {
        ...task.progress,
        message: details.message ?? '已取消'
      }
      task.error = undefined
    } else {
      task.error = details.error ?? '处理失败'
      task.progress = {
        ...task.progress,
        message: '处理失败'
      }
    }

    this.controllers.delete(taskId)
    await this.cleanupTempPaths(taskId)
    this.flushEmit()
    return { ...task, progress: { ...task.progress } }
  }

  registerTempPathForTask(taskId: string, tempPath: string): () => void {
    let set = this.activeTempPaths.get(taskId)
    if (!set) {
      set = new Set()
      this.activeTempPaths.set(taskId, set)
    }
    set.add(tempPath)
    return () => {
      set?.delete(tempPath)
    }
  }

  async cancel(taskId: string): Promise<boolean> {
    const task = this.tasks.get(taskId)
    if (!task) return false

    if (task.status === 'queued') {
      const idx = this.queue.findIndex((item) => item.taskId === taskId)
      if (idx !== -1) this.queue.splice(idx, 1)
      task.status = 'cancelled'
      task.finishedAt = Date.now()
      task.progress = { ...task.progress, message: '已取消' }
      this.flushEmit()
      return true
    }

    if (task.status === 'running') {
      const controller = this.controllers.get(taskId)
      task.status = 'cancelled'
      task.progress = { ...task.progress, message: '正在取消…' }
      controller?.abort()
      await this.cleanupTempPaths(taskId)
      this.flushEmit()
      return true
    }

    return false
  }

  clearFinished(): TaskRecord[] {
    for (let i = this.taskOrder.length - 1; i >= 0; i--) {
      const id = this.taskOrder[i]
      const task = this.tasks.get(id)
      if (!task || task.status === 'completed' || task.status === 'failed' || task.status === 'cancelled') {
        this.tasks.delete(id)
        this.taskOrder.splice(i, 1)
      }
    }
    this.flushEmit()
    return this.listTasks()
  }

  async shutdown(): Promise<void> {
    this.stopping = true
    if (this.emitTimer) {
      clearTimeout(this.emitTimer)
      this.emitTimer = undefined
    }
    for (const controller of this.controllers.values()) {
      controller.abort()
    }
    this.controllers.clear()
    this.queue.length = 0
    // Let handlers close child processes and remove private workspaces before Electron quits.
    await Promise.allSettled(this.running)

    const tempPaths: string[] = []
    for (const set of this.activeTempPaths.values()) {
      for (const path of set) {
        tempPaths.push(path)
      }
    }
    this.activeTempPaths.clear()
    await Promise.all(tempPaths.map((p) => safeUnlink(p)))
  }

  private drainQueue(): void {
    while (!this.stopping && this.runningCount < this.maxConcurrency && this.queue.length > 0) {
      const index = this.queue.findIndex(({ payload }) => {
        const group = this.resolveHandler(payload.toolId)?.exclusiveGroup
        return !group || !this.activeGroups.has(group)
      })
      if (index < 0) break
      const [next] = this.queue.splice(index, 1)
      const task = this.tasks.get(next.taskId)
      if (!task || task.status !== 'queued') continue
      const work = this.runTask(next.taskId, next.payload)
      this.running.add(work)
      void work.finally(() => this.running.delete(work))
    }
  }

  private async runTask(taskId: string, payload: EnqueueTaskPayload): Promise<void> {
    const task = this.tasks.get(taskId)
    if (!task) return

    const handler = this.resolveHandler(payload.toolId)
    if (!handler) {
      task.status = 'failed'
      task.error = `未找到工具处理器：${payload.toolId}`
      task.finishedAt = Date.now()
      this.flushEmit()
      return
    }

    const controller = new AbortController()
    this.controllers.set(taskId, controller)
    this.activeTempPaths.set(taskId, new Set())
    this.runningCount++
    if (handler.exclusiveGroup) this.activeGroups.add(handler.exclusiveGroup)
    if (task.model) this.activeModels.set(taskId, task.model)

    task.status = 'running'
    task.startedAt = Date.now()
    task.progress = { percent: 1, message: '开始处理…' }
    this.flushEmit()

    try {
      const artifact = await handler.execute(payload.inputPath, payload.options, {
        taskId,
        signal: controller.signal,
        reportProgress: (progress) => {
          if (task.status !== 'running' || controller.signal.aborted) return
          task.progress = {
            ...progress,
            percent: Math.max(0, Math.min(100, Math.round(progress.percent)))
          }
          this.scheduleEmit()
        },
        registerTempPath: (tempPath) => this.registerTempPathForTask(taskId, tempPath),
        allowOutputPath: this.allowOutputPath,
        resolveBinary: this.resolveBinary
      })

      if (controller.signal.aborted) {
        task.status = 'cancelled'
        task.progress = { ...task.progress, message: '已取消' }
      } else {
        task.status = 'completed'
        task.artifact = artifact
        task.outputPath = artifact.outputPath
        task.outputDir = artifact.outputDir
        task.progress = {
          percent: 100,
          message: artifact.skipped ? '已跳过（同名文件已存在）' : '处理完成'
        }
      }
    } catch (err) {
      if (controller.signal.aborted) {
        task.status = 'cancelled'
        task.error = undefined
        task.progress = { ...task.progress, message: '已取消' }
      } else {
        task.status = 'failed'
        task.error = err instanceof Error ? err.message : String(err)
        task.progress = { ...task.progress, message: '处理失败' }
      }
    } finally {
      task.finishedAt = Date.now()
      this.runningCount = Math.max(0, this.runningCount - 1)
      if (handler.exclusiveGroup) this.activeGroups.delete(handler.exclusiveGroup)
      this.activeModels.delete(taskId)
      this.controllers.delete(taskId)
      await this.cleanupTempPaths(taskId)
      this.flushEmit()
      this.drainQueue()
    }
  }

  private async cleanupTempPaths(taskId: string): Promise<void> {
    const set = this.activeTempPaths.get(taskId)
    if (!set) return
    const paths = Array.from(set)
    this.activeTempPaths.delete(taskId)
    await Promise.all(paths.map((p) => safeUnlink(p)))
  }

  private scheduleEmit(): void {
    if (!this.onTasksChanged) return
    if (this.emitTimer) return
    this.emitTimer = setTimeout(() => {
      this.emitTimer = undefined
      this.onTasksChanged?.(this.listTasks())
    }, this.progressThrottleMs)
  }

  private flushEmit(): void {
    if (!this.onTasksChanged) return
    if (this.emitTimer) {
      clearTimeout(this.emitTimer)
      this.emitTimer = undefined
    }
    this.onTasksChanged(this.listTasks())
  }
}
