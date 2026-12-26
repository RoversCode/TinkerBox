import { contextBridge, ipcRenderer, webUtils } from 'electron'
import { IPC_CHANNELS, type WorkbenchAPI } from '@shared/core/ipc'
import type { TaskRecord } from '@shared/core/task-types'
import type { ModelProgress } from '@shared/tools/upscale/library'

const workbenchApi: WorkbenchAPI = {
  getAppInfo: () => ipcRenderer.invoke(IPC_CHANNELS.APP_INFO),
  listTools: () => ipcRenderer.invoke(IPC_CHANNELS.TOOLS_LIST),
  getSettings: () => ipcRenderer.invoke(IPC_CHANNELS.SETTINGS_GET),
  updateSettings: (patch) => ipcRenderer.invoke(IPC_CHANNELS.SETTINGS_UPDATE, patch),
  checkDependencies: (forceRefresh = false) =>
    ipcRenderer.invoke(IPC_CHANNELS.DEPS_CHECK, forceRefresh),
  setDependencyOverride: (id, binaryPath) =>
    ipcRenderer.invoke(IPC_CHANNELS.DEPS_SET_OVERRIDE, { id, binaryPath }),
  listModels: () => ipcRenderer.invoke(IPC_CHANNELS.MODELS_LIST),
  checkModelUpdates: () => ipcRenderer.invoke(IPC_CHANNELS.MODELS_CHECK),
  installModel: (id) => ipcRenderer.invoke(IPC_CHANNELS.MODELS_INSTALL, id),
  removeModel: (id) => ipcRenderer.invoke(IPC_CHANNELS.MODELS_REMOVE, id),
  cancelModelDownload: (id) => ipcRenderer.invoke(IPC_CHANNELS.MODELS_CANCEL, id),
  onModelProgress: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, progress: ModelProgress) => listener(progress)
    ipcRenderer.on(IPC_CHANNELS.MODELS_PROGRESS, handler)
    return () => { ipcRenderer.removeListener(IPC_CHANNELS.MODELS_PROGRESS, handler) }
  },
  openFilesDialog: (options) => ipcRenderer.invoke(IPC_CHANNELS.DIALOG_OPEN_FILES, options),
  openDirectoryDialog: (title, defaultPath) =>
    ipcRenderer.invoke(IPC_CHANNELS.DIALOG_OPEN_DIRECTORY, { title, defaultPath }),
  registerDroppedFiles: (files, acceptExtensions) => {
    const rawPaths: string[] = []
    for (const file of files) {
      try {
        const resolvedPath = webUtils.getPathForFile(file)
        if (resolvedPath) rawPaths.push(resolvedPath)
      } catch {
        // Ignore non-file entries
      }
    }
    return ipcRenderer.invoke(IPC_CHANNELS.FILES_REGISTER_DROPPED, {
      paths: rawPaths,
      acceptExtensions
    })
  },
  getLocalMediaUrl: (filePath) =>
    `local-media://file?path=${encodeURIComponent(filePath)}`,
  revealInFolder: (targetPath) => ipcRenderer.invoke(IPC_CHANNELS.SHELL_REVEAL, targetPath),
  openPath: (targetPath) => ipcRenderer.invoke(IPC_CHANNELS.SHELL_OPEN_PATH, targetPath),
  listTasks: () => ipcRenderer.invoke(IPC_CHANNELS.TASKS_LIST),
  enqueueTasks: (payloads) => ipcRenderer.invoke(IPC_CHANNELS.TASKS_ENQUEUE, payloads),
  cancelTask: (taskId) => ipcRenderer.invoke(IPC_CHANNELS.TASKS_CANCEL, taskId),
  clearFinishedTasks: () => ipcRenderer.invoke(IPC_CHANNELS.TASKS_CLEAR_FINISHED),
  onTasksUpdated: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, tasks: TaskRecord[]) => {
      listener(tasks)
    }
    ipcRenderer.on(IPC_CHANNELS.TASKS_UPDATED, handler)
    return () => {
      ipcRenderer.removeListener(IPC_CHANNELS.TASKS_UPDATED, handler)
    }
  },
  probeImage: (filePath) =>
    ipcRenderer.invoke(IPC_CHANNELS.TOOL_PROBE, { toolId: 'image-process', filePath }),
  probeVideo: (filePath) =>
    ipcRenderer.invoke(IPC_CHANNELS.TOOL_PROBE, { toolId: 'video-upscale', filePath }),
  probeAudio: (filePath) =>
    ipcRenderer.invoke(IPC_CHANNELS.TOOL_PROBE, { toolId: 'audio-process', filePath }),
  prepareAudioPreview: (req) => ipcRenderer.invoke(IPC_CHANNELS.AUDIO_PREPARE_PREVIEW, req),
  pdfStartSession: (req) => ipcRenderer.invoke(IPC_CHANNELS.PDF_START_SESSION, req),
  pdfSavePage: (req) => ipcRenderer.invoke(IPC_CHANNELS.PDF_SAVE_PAGE, req),
  pdfFinishSession: (req) => ipcRenderer.invoke(IPC_CHANNELS.PDF_FINISH_SESSION, req)
}

contextBridge.exposeInMainWorld('workbench', workbenchApi)
