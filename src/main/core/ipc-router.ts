import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron'
import { resolve } from 'node:path'
import { z } from 'zod'
import { IPC_CHANNELS } from '@shared/core/ipc'
import {
  ConflictPolicySchema,
  OutputLocationModeSchema,
  type EnqueueTaskPayload
} from '@shared/core/task-types'
import {
  DependencyIdSchema,
  ThemeModeSchema,
  type AppSettingsPatch
} from '@shared/core/settings'
import { TOOL_MANIFESTS, serializeManifest } from '@shared/tools/index'
import { PdfImageFormatSchema, PdfOutputOrgSchema } from '@shared/tools/pdf-to-image/manifest'
import type { DependencyManager } from './dependency-manager'
import type { SessionFileAllowlist } from './file-allowlist'
import { getStemWithoutExt, resolveAndEnsureOutputDir } from './output-resolver'
import type { SettingsStore } from './settings-store'
import type { TaskManager } from './task-manager'
import { probeAudioFile } from '../tools/audio-process/probe'
import { prepareAudioPreviewFile } from '../tools/audio-process/preview-cache'
import { probeImageFile } from '../tools/image-process/engine'
import { probeVideo } from '../tools/upscale/video-probe'
import { afterRemoval } from '@shared/tools/upscale/library'
import type { ModelManager } from '../tools/upscale/model-manager'
import { saveRenderedPdfPage } from '../tools/pdf-to-image/page-writer'

const SettingsPatchSchema = z.object({
  theme: ThemeModeSchema.optional(),
  maxConcurrency: z.number().int().min(1).max(8).optional(),
  defaultOutputMode: OutputLocationModeSchema.optional(),
  defaultOutputDir: z.string().optional(),
  upscaleModelsDir: z.string().optional(),
  defaultConflictPolicy: ConflictPolicySchema.optional(),
  pinnedToolIds: z.array(z.string()).optional(),
  binaryOverrides: z.record(z.string(), z.string()).optional(),
  toolOptions: z.record(z.string(), z.record(z.string(), z.unknown())).optional()
})

const EnqueuePayloadSchema = z.array(
  z.object({
    toolId: z.string().min(1),
    title: z.string().min(1),
    inputPath: z.string().min(1),
    options: z.record(z.string(), z.unknown())
  })
)

const PdfStartSessionSchema = z.object({
  inputPath: z.string().min(1),
  title: z.string().min(1),
  totalPages: z.number().int().min(1),
  outputOrg: PdfOutputOrgSchema,
  outputMode: OutputLocationModeSchema,
  customOutputDir: z.string()
})

const PdfSavePageSchema = z.object({
  taskId: z.string().min(1),
  pageNumber: z.number().int().min(1),
  pageIndex: z.number().int().min(0),
  totalPages: z.number().int().min(1),
  totalDigits: z.number().int().min(1).max(6),
  dpi: z.number().int().min(36).max(600),
  format: PdfImageFormatSchema,
  quality: z.number().int().min(1).max(100),
  conflictPolicy: ConflictPolicySchema,
  pngData: z.instanceof(Uint8Array)
})

const PdfFinishSessionSchema = z.object({
  taskId: z.string().min(1),
  status: z.enum(['completed', 'cancelled', 'failed']),
  lastOutputPath: z.string().optional(),
  exportedCount: z.number().int().min(0),
  skippedCount: z.number().int().min(0),
  error: z.string().optional()
})

export interface IpcRouterDeps {
  getMainWindow: () => BrowserWindow | null
  allowlist: SessionFileAllowlist
  settingsStore: SettingsStore
  dependencyManager: DependencyManager
  taskManager: TaskManager
  modelManager: ModelManager
}

export function registerIpcHandlers(deps: IpcRouterDeps): void {
  const { getMainWindow, allowlist, settingsStore, dependencyManager, taskManager, modelManager } = deps
  const pdfSessions = new Map<string, { outputDir: string; baseName: string }>()
  const allowedDirectories = new Set<string>()

  const isAuthorizedShellTarget = async (rawPath: string): Promise<boolean> => {
    const resolved = resolve(rawPath)
    if (resolved === modelManager.directory) return true
    if (await allowlist.isAllowed(resolved)) return true
    const key = process.platform === 'linux' ? resolved : resolved.toLowerCase()
    if (allowedDirectories.has(key)) return true
    for (const task of taskManager.listTasks()) {
      const taskDir = task.outputDir ? resolve(task.outputDir) : ''
      const taskOut = task.outputPath ? resolve(task.outputPath) : ''
      if (
        (taskDir && (process.platform === 'linux' ? taskDir === resolved : taskDir.toLowerCase() === key)) ||
        (taskOut && (process.platform === 'linux' ? taskOut === resolved : taskOut.toLowerCase() === key))
      ) {
        return true
      }
    }
    return false
  }

  ipcMain.handle(IPC_CHANNELS.APP_INFO, () => ({
    name: app.getName(),
    version: app.getVersion(),
    platform: process.platform,
    arch: process.arch,
    electronVersion: process.versions.electron,
    nodeVersion: process.versions.node
  }))

  ipcMain.handle(IPC_CHANNELS.TOOLS_LIST, () =>
    TOOL_MANIFESTS.map((manifest) => serializeManifest(manifest))
  )

  ipcMain.handle(IPC_CHANNELS.SETTINGS_GET, () => settingsStore.load())

  ipcMain.handle(IPC_CHANNELS.MODELS_LIST, () => modelManager.list())
  ipcMain.handle(IPC_CHANNELS.MODELS_CHECK, () => modelManager.check())
  ipcMain.handle(IPC_CHANNELS.MODELS_INSTALL, (_event, id: unknown) => modelManager.install(z.string().parse(id)))
  ipcMain.handle(IPC_CHANNELS.MODELS_CANCEL, (_event, id: unknown) => modelManager.cancel(z.string().parse(id)))
  ipcMain.handle(IPC_CHANNELS.MODELS_REMOVE, async (_event, rawId: unknown) => {
    const id = z.string().parse(rawId)
    await modelManager.remove(id)
    const settings = settingsStore.getSnapshot()
    const toolOptions = afterRemoval(id, settings)
    return Object.keys(toolOptions).length ? settingsStore.update({toolOptions}) : settings
  })

  ipcMain.handle(IPC_CHANNELS.SETTINGS_UPDATE, async (_event, rawPatch: unknown) => {
    const patch = SettingsPatchSchema.parse(rawPatch) as AppSettingsPatch
    const updated = await settingsStore.update(patch)
    if (patch.maxConcurrency !== undefined) {
      taskManager.setMaxConcurrency(updated.maxConcurrency)
    }
    if (patch.binaryOverrides !== undefined) {
      dependencyManager.invalidate()
    }
    if (patch.upscaleModelsDir !== undefined) {
      dependencyManager.invalidate('upscayl-bin')
      dependencyManager.invalidate('realesrgan-ncnn-vulkan')
    }
    return updated
  })

  ipcMain.handle(IPC_CHANNELS.DEPS_CHECK, async (_event, forceRefresh: unknown) => {
    return dependencyManager.checkAll(Boolean(forceRefresh))
  })

  ipcMain.handle(IPC_CHANNELS.DEPS_SET_OVERRIDE, async (_event, rawPayload: unknown) => {
    const payload = z
      .object({
        id: DependencyIdSchema,
        binaryPath: z.string()
      })
      .parse(rawPayload)

    await settingsStore.update({
      binaryOverrides: {
        [payload.id]: payload.binaryPath.trim()
      }
    })
    dependencyManager.invalidate(payload.id)
    return dependencyManager.checkAll(true)
  })

  ipcMain.handle(IPC_CHANNELS.DIALOG_OPEN_FILES, async (_event, rawOpts: unknown) => {
    const opts = z
      .object({
        title: z.string().optional(),
        extensions: z.array(z.string()).optional(),
        multiple: z.boolean().optional()
      })
      .optional()
      .parse(rawOpts)

    const win = getMainWindow()
    const filters =
      opts?.extensions && opts.extensions.length > 0
        ? [
            {
              name: '支持的文件',
              extensions: opts.extensions.map((ext) => ext.replace(/^\./, '').toLowerCase())
            },
            { name: '所有文件', extensions: ['*'] }
          ]
        : undefined

    const properties: Array<'openFile' | 'multiSelections'> = ['openFile']
    if (opts?.multiple !== false) {
      properties.push('multiSelections')
    }

    const result = win
      ? await dialog.showOpenDialog(win, {
          title: opts?.title ?? '选择文件',
          properties,
          filters
        })
      : await dialog.showOpenDialog({
          title: opts?.title ?? '选择文件',
          properties,
          filters
        })

    if (result.canceled || result.filePaths.length === 0) {
      return []
    }

    return allowlist.registerPaths(result.filePaths, opts?.extensions)
  })

  ipcMain.handle(IPC_CHANNELS.DIALOG_OPEN_DIRECTORY, async (_event, rawOpts: unknown) => {
    const opts = z
      .object({
        title: z.string().optional(),
        defaultPath: z.string().optional()
      })
      .optional()
      .parse(rawOpts)

    const win = getMainWindow()
    const dialogOpts: Electron.OpenDialogOptions = {
      title: opts?.title ?? '选择输出文件夹',
      properties: ['openDirectory', 'createDirectory'],
      defaultPath: opts?.defaultPath && opts.defaultPath.trim() ? opts.defaultPath : undefined
    }

    const result = win
      ? await dialog.showOpenDialog(win, dialogOpts)
      : await dialog.showOpenDialog(dialogOpts)

    if (result.canceled || result.filePaths.length === 0) {
      return null
    }
    const chosen = resolve(result.filePaths[0])
    allowedDirectories.add(process.platform === 'linux' ? chosen : chosen.toLowerCase())
    return chosen
  })

  ipcMain.handle(IPC_CHANNELS.FILES_REGISTER_DROPPED, async (_event, rawPayload: unknown) => {
    const payload = z
      .object({
        paths: z.array(z.string()),
        acceptExtensions: z.array(z.string()).optional()
      })
      .parse(rawPayload)

    return allowlist.registerPaths(payload.paths, payload.acceptExtensions)
  })

  ipcMain.handle(IPC_CHANNELS.SHELL_REVEAL, async (_event, rawPath: unknown) => {
    const targetPath = z.string().min(1).parse(rawPath)
    if (!(await isAuthorizedShellTarget(targetPath))) {
      throw new Error('目标路径未在当前会话授权范围内')
    }
    const resolved = resolve(targetPath)
    shell.showItemInFolder(resolved)
    return true
  })

  ipcMain.handle(IPC_CHANNELS.SHELL_OPEN_PATH, async (_event, rawPath: unknown) => {
    const targetPath = z.string().min(1).parse(rawPath)
    if (!(await isAuthorizedShellTarget(targetPath))) {
      throw new Error('目标路径未在当前会话授权范围内')
    }
    const resolved = resolve(targetPath)
    const err = await shell.openPath(resolved)
    return err === ''
  })

  ipcMain.handle(IPC_CHANNELS.TASKS_LIST, () => taskManager.listTasks())

  ipcMain.handle(IPC_CHANNELS.TASKS_ENQUEUE, async (_event, rawPayloads: unknown) => {
    const payloads = EnqueuePayloadSchema.parse(rawPayloads) as EnqueueTaskPayload[]
    for (const item of payloads) {
      const allowed = await allowlist.isAllowed(item.inputPath)
      if (!allowed) {
        throw new Error(`文件尚未授权访问，请通过拖拽或选择框导入：${item.inputPath}`)
      }
    }
    return taskManager.enqueue(payloads)
  })

  ipcMain.handle(IPC_CHANNELS.TASKS_CANCEL, async (_event, rawTaskId: unknown) => {
    const taskId = z.string().min(1).parse(rawTaskId)
    return taskManager.cancel(taskId)
  })

  ipcMain.handle(IPC_CHANNELS.TASKS_CLEAR_FINISHED, () => taskManager.clearFinished())

  ipcMain.handle(IPC_CHANNELS.TOOL_PROBE, async (_event, rawPayload: unknown) => {
    const payload = z
      .object({
        toolId: z.string().min(1),
        filePath: z.string().min(1)
      })
      .parse(rawPayload)

    const allowed = await allowlist.isAllowed(payload.filePath)
    if (!allowed) {
      throw new Error('文件未在当前会话授权列表中')
    }

    if (payload.toolId === 'image-process') {
      return probeImageFile(payload.filePath)
    }

    if (payload.toolId === 'video-upscale') {
      const ffprobe = await dependencyManager.resolveBinary('ffprobe')
      if (!ffprobe) throw new Error('未检测到 FFprobe，请检查设置')
      return probeVideo(payload.filePath, ffprobe.path)
    }

    if (payload.toolId === 'audio-process') {
      return probeAudioFile(payload.filePath, async (id) => {
        const res = await dependencyManager.resolveBinary(id)
        return res?.path ?? null
      })
    }

    throw new Error(`不支持的探测工具：${payload.toolId}`)
  })

  ipcMain.handle(IPC_CHANNELS.AUDIO_PREPARE_PREVIEW, async (_event, rawPayload: unknown) => {
    const payload = z
      .object({
        filePath: z.string().min(1),
        ekey: z.string().optional()
      })
      .parse(rawPayload)

    const allowed = await allowlist.isAllowed(payload.filePath)
    if (!allowed) {
      throw new Error('音频文件未在当前会话授权列表中')
    }

    return prepareAudioPreviewFile({
      filePath: payload.filePath,
      ekey: payload.ekey,
      allowOutputPath: async (p) => {
        await allowlist.allow(p)
      },
      resolveBinary: async (id) => {
        const res = await dependencyManager.resolveBinary(id)
        return res?.path ?? null
      }
    })
  })

  ipcMain.handle(IPC_CHANNELS.PDF_START_SESSION, async (_event, rawReq: unknown) => {
    const req = PdfStartSessionSchema.parse(rawReq)
    const allowed = await allowlist.isAllowed(req.inputPath)
    if (!allowed) {
      throw new Error('PDF 文件未在当前会话授权列表中')
    }

    const baseName = getStemWithoutExt(req.inputPath)
    const outputDir = await resolveAndEnsureOutputDir({
      inputPath: req.inputPath,
      outputMode: req.outputMode,
      customOutputDir: req.customOutputDir,
      subfolderName: req.outputOrg === 'subfolder' ? `${baseName}_images` : undefined
    })

    const task = taskManager.createExternalTask({
      toolId: 'pdf-to-image',
      title: req.title,
      inputPath: req.inputPath,
      outputDir,
      total: req.totalPages
    })

    pdfSessions.set(task.id, { outputDir, baseName })
    allowedDirectories.add(process.platform === 'linux' ? outputDir : outputDir.toLowerCase())

    return {
      taskId: task.id,
      outputDir,
      baseName
    }
  })

  ipcMain.handle(IPC_CHANNELS.PDF_SAVE_PAGE, async (_event, rawReq: unknown) => {
    const req = PdfSavePageSchema.parse(rawReq)
    const session = pdfSessions.get(req.taskId)
    if (!session || taskManager.isExternalCancelled(req.taskId)) {
      return { cancelled: true }
    }

    const signal = taskManager.getExternalSignal(req.taskId)
    const res = await saveRenderedPdfPage({
      request: req,
      outputDir: session.outputDir,
      baseName: session.baseName,
      signal,
      registerTempPath: (tmp) => taskManager.registerTempPathForTask(req.taskId, tmp),
      allowOutputPath: async (p) => {
        await allowlist.allow(p)
      }
    })

    if (!res.cancelled) {
      const doneCount = req.pageIndex + 1
      const percent = Math.round((doneCount / req.totalPages) * 100)
      taskManager.updateExternalProgress(req.taskId, {
        percent,
        current: doneCount,
        total: req.totalPages,
        message: `已导出第 ${doneCount} / ${req.totalPages} 页`
      })
    }

    return res
  })

  ipcMain.handle(IPC_CHANNELS.PDF_FINISH_SESSION, async (_event, rawReq: unknown) => {
    const req = PdfFinishSessionSchema.parse(rawReq)
    const session = pdfSessions.get(req.taskId)
    pdfSessions.delete(req.taskId)

    const resolvedOutputDir = session?.outputDir ?? taskManager.getTask(req.taskId)?.outputDir ?? ''
    const summaryMsg =
      req.status === 'completed'
        ? req.skippedCount > 0
          ? `完成：导出 ${req.exportedCount} 页，跳过 ${req.skippedCount} 页`
          : `完成：共导出 ${req.exportedCount} 页`
        : undefined

    const allSkipped =
      req.status === 'completed' && req.exportedCount === 0 && req.skippedCount > 0

    return taskManager.finishExternalTask(req.taskId, req.status, {
      outputDir: resolvedOutputDir,
      artifact:
        req.status === 'completed'
          ? {
              outputPath: '',
              outputDir: resolvedOutputDir,
              skipped: allSkipped
            }
          : undefined,
      message: summaryMsg,
      error: req.error
    })
  })
}
