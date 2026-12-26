import type { AppSettings, AppSettingsPatch, DependencyStatus } from './settings'
import type {
  ConflictPolicy,
  DroppedFileInfo,
  EnqueueTaskPayload,
  OutputLocationMode,
  TaskRecord
} from './task-types'
import type { DependencyId, ToolManifestDTO } from './tool-manifest'
import type {
  AudioPreparePreviewRequest,
  AudioPreparePreviewResponse,
  AudioProbeResult
} from '../tools/audio-process/manifest'
import type { ImageProbeResult } from '../tools/image-process/manifest'
import type { VideoProbeResult } from '../tools/upscale/manifest'
import type { ModelLibrary, ModelProgress } from '../tools/upscale/library'
import type { PdfImageFormat, PdfOutputOrg } from '../tools/pdf-to-image/manifest'

export const IPC_CHANNELS = {
  APP_INFO: 'workbench:app:info',
  TOOLS_LIST: 'workbench:tools:list',
  SETTINGS_GET: 'workbench:settings:get',
  SETTINGS_UPDATE: 'workbench:settings:update',
  DEPS_CHECK: 'workbench:deps:check',
  DEPS_SET_OVERRIDE: 'workbench:deps:set-override',
  MODELS_LIST: 'workbench:models:list',
  MODELS_CHECK: 'workbench:models:check',
  MODELS_INSTALL: 'workbench:models:install',
  MODELS_CANCEL: 'workbench:models:cancel',
  MODELS_REMOVE: 'workbench:models:remove',
  MODELS_PROGRESS: 'workbench:models:progress',
  DIALOG_OPEN_FILES: 'workbench:dialog:open-files',
  DIALOG_OPEN_DIRECTORY: 'workbench:dialog:open-directory',
  FILES_REGISTER_DROPPED: 'workbench:files:register-dropped',
  SHELL_REVEAL: 'workbench:shell:reveal',
  SHELL_OPEN_PATH: 'workbench:shell:open-path',
  TASKS_LIST: 'workbench:tasks:list',
  TASKS_ENQUEUE: 'workbench:tasks:enqueue',
  TASKS_CANCEL: 'workbench:tasks:cancel',
  TASKS_CLEAR_FINISHED: 'workbench:tasks:clear-finished',
  TASKS_UPDATED: 'workbench:tasks:updated',
  TOOL_PROBE: 'workbench:tool:probe',
  AUDIO_PREPARE_PREVIEW: 'workbench:audio:prepare-preview',
  PDF_START_SESSION: 'workbench:pdf:start-session',
  PDF_SAVE_PAGE: 'workbench:pdf:save-page',
  PDF_FINISH_SESSION: 'workbench:pdf:finish-session'
} as const

export interface AppInfo {
  name: string
  version: string
  platform: NodeJS.Platform
  arch: string
  electronVersion: string
  nodeVersion: string
}

export interface OpenFilesDialogOptions {
  title?: string
  extensions?: string[]
  multiple?: boolean
}

export interface PdfStartSessionRequest {
  inputPath: string
  title: string
  totalPages: number
  outputOrg: PdfOutputOrg
  outputMode: OutputLocationMode
  customOutputDir: string
}

export interface PdfStartSessionResponse {
  taskId: string
  outputDir: string
  baseName: string
}

export interface PdfSavePageRequest {
  taskId: string
  pageNumber: number
  pageIndex: number
  totalPages: number
  totalDigits: number
  dpi: number
  format: PdfImageFormat
  quality: number
  conflictPolicy: ConflictPolicy
  pngData: Uint8Array
}

export interface PdfSavePageResponse {
  cancelled: boolean
  outputPath?: string
  skipped?: boolean
  outputSize?: number
}

export interface PdfFinishSessionRequest {
  taskId: string
  status: 'completed' | 'cancelled' | 'failed'
  lastOutputPath?: string
  exportedCount: number
  skippedCount: number
  error?: string
}

export interface WorkbenchAPI {
  getAppInfo: () => Promise<AppInfo>
  listTools: () => Promise<ToolManifestDTO[]>
  getSettings: () => Promise<AppSettings>
  updateSettings: (patch: AppSettingsPatch) => Promise<AppSettings>
  checkDependencies: (forceRefresh?: boolean) => Promise<DependencyStatus[]>
  setDependencyOverride: (id: DependencyId, binaryPath: string) => Promise<DependencyStatus[]>
  listModels: () => Promise<ModelLibrary>
  checkModelUpdates: () => Promise<ModelLibrary>
  installModel: (id: string) => Promise<void>
  cancelModelDownload: (id: string) => Promise<boolean>
  removeModel: (id: string) => Promise<AppSettings>
  onModelProgress: (listener: (progress: ModelProgress) => void) => () => void
  openFilesDialog: (options?: OpenFilesDialogOptions) => Promise<DroppedFileInfo[]>
  openDirectoryDialog: (title?: string, defaultPath?: string) => Promise<string | null>
  registerDroppedFiles: (files: File[], acceptExtensions?: string[]) => Promise<DroppedFileInfo[]>
  getLocalMediaUrl: (filePath: string) => string
  revealInFolder: (targetPath: string) => Promise<boolean>
  openPath: (targetPath: string) => Promise<boolean>
  listTasks: () => Promise<TaskRecord[]>
  enqueueTasks: (payloads: EnqueueTaskPayload[]) => Promise<TaskRecord[]>
  cancelTask: (taskId: string) => Promise<boolean>
  clearFinishedTasks: () => Promise<TaskRecord[]>
  onTasksUpdated: (listener: (tasks: TaskRecord[]) => void) => () => void
  probeImage: (filePath: string) => Promise<ImageProbeResult>
  probeVideo: (filePath: string) => Promise<VideoProbeResult>
  probeAudio: (filePath: string) => Promise<AudioProbeResult>
  prepareAudioPreview: (req: AudioPreparePreviewRequest) => Promise<AudioPreparePreviewResponse>
  pdfStartSession: (req: PdfStartSessionRequest) => Promise<PdfStartSessionResponse>
  pdfSavePage: (req: PdfSavePageRequest) => Promise<PdfSavePageResponse>
  pdfFinishSession: (req: PdfFinishSessionRequest) => Promise<TaskRecord | null>
}
