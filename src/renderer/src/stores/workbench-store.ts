import { create } from 'zustand'
import type { AppInfo } from '@shared/core/ipc'
import {
  createDefaultSettings,
  type AppSettings,
  type AppSettingsPatch,
  type DependencyStatus
} from '@shared/core/settings'
import type { DroppedFileInfo, TaskRecord } from '@shared/core/task-types'
import type { DependencyId, ToolManifestDTO } from '@shared/core/tool-manifest'
import type { UpscaleKind } from '@shared/tools/upscale/manifest'

export type ActiveView = 'home' | 'tool' | 'settings' | 'models'

interface WorkbenchState {
  initialized: boolean
  appInfo: AppInfo | null
  tools: ToolManifestDTO[]
  settings: AppSettings
  dependencies: DependencyStatus[]
  tasks: TaskRecord[]
  activeView: ActiveView
  modelKind: UpscaleKind
  activeToolId: string | null
  commandPaletteOpen: boolean
  taskDrawerOpen: boolean
  pendingToolFiles: Record<string, DroppedFileInfo[]>

  init: () => Promise<() => void>
  setActiveHome: () => void
  setActiveSettings: () => void
  openModels: (kind?: UpscaleKind) => void
  openTool: (toolId: string, initialFiles?: DroppedFileInfo[]) => void
  consumePendingFiles: (toolId: string) => DroppedFileInfo[]
  setCommandPaletteOpen: (open: boolean) => void
  setTaskDrawerOpen: (open: boolean) => void
  updateSettings: (patch: AppSettingsPatch) => Promise<void>
  togglePinTool: (toolId: string) => Promise<void>
  saveToolOptions: (toolId: string, options: Record<string, unknown>) => Promise<void>
  refreshDependencies: (forceRefresh?: boolean) => Promise<void>
  setDependencyOverride: (id: DependencyId, binaryPath: string) => Promise<void>
  cancelTask: (taskId: string) => Promise<void>
  clearFinishedTasks: () => Promise<void>
}

export const useWorkbenchStore = create<WorkbenchState>((set, get) => ({
  initialized: false,
  appInfo: null,
  tools: [],
  settings: createDefaultSettings(),
  dependencies: [],
  tasks: [],
  activeView: 'home',
  modelKind: 'image',
  activeToolId: null,
  commandPaletteOpen: false,
  taskDrawerOpen: false,
  pendingToolFiles: {},

  init: async () => {
    const [appInfo, tools, settings, tasks, dependencies] = await Promise.all([
      window.workbench.getAppInfo(),
      window.workbench.listTools(),
      window.workbench.getSettings(),
      window.workbench.listTasks(),
      window.workbench.checkDependencies(false)
    ])

    set({
      initialized: true,
      appInfo,
      tools,
      settings,
      tasks,
      dependencies
    })

    const unsubscribe = window.workbench.onTasksUpdated((nextTasks) => {
      set({ tasks: nextTasks })
    })

    return unsubscribe
  },

  setActiveHome: () => set({ activeView: 'home', activeToolId: null }),

  setActiveSettings: () => set({ activeView: 'settings', activeToolId: null }),

  openModels: (kind) => set((state) => ({
    activeView: 'models', activeToolId: null,
    modelKind: kind ?? (state.activeToolId === 'video-upscale' ? 'video'
      : state.activeToolId === 'image-upscale' ? 'image' : state.modelKind)
  })),

  openTool: (toolId, initialFiles) => {
    set((state) => {
      const nextPending = { ...state.pendingToolFiles }
      if (initialFiles && initialFiles.length > 0) {
        const existing = nextPending[toolId] ?? []
        const seen = new Set(existing.map((f) => f.path))
        const merged = [...existing]
        for (const file of initialFiles) {
          if (!seen.has(file.path)) {
            seen.add(file.path)
            merged.push(file)
          }
        }
        nextPending[toolId] = merged
      }
      return {
        activeView: 'tool',
        activeToolId: toolId,
        pendingToolFiles: nextPending
      }
    })
  },

  consumePendingFiles: (toolId) => {
    const files = get().pendingToolFiles[toolId] ?? []
    if (files.length === 0) return []
    set((state) => {
      const nextPending = { ...state.pendingToolFiles }
      delete nextPending[toolId]
      return { pendingToolFiles: nextPending }
    })
    return files
  },

  setCommandPaletteOpen: (open) => set({ commandPaletteOpen: open }),
  setTaskDrawerOpen: (open) => set({ taskDrawerOpen: open }),

  updateSettings: async (patch) => {
    const updated = await window.workbench.updateSettings(patch)
    set({ settings: updated })
  },

  togglePinTool: async (toolId) => {
    const current = get().settings.pinnedToolIds
    const nextPinned = current.includes(toolId)
      ? current.filter((id) => id !== toolId)
      : [...current, toolId]
    await get().updateSettings({ pinnedToolIds: nextPinned })
  },

  saveToolOptions: async (toolId, options) => {
    await get().updateSettings({
      toolOptions: {
        [toolId]: options
      }
    })
  },

  refreshDependencies: async (forceRefresh = true) => {
    const dependencies = await window.workbench.checkDependencies(forceRefresh)
    set({ dependencies })
  },

  setDependencyOverride: async (id, binaryPath) => {
    const dependencies = await window.workbench.setDependencyOverride(id, binaryPath)
    const settings = await window.workbench.getSettings()
    set({ dependencies, settings })
  },

  cancelTask: async (taskId) => {
    await window.workbench.cancelTask(taskId)
  },

  clearFinishedTasks: async () => {
    const tasks = await window.workbench.clearFinishedTasks()
    set({ tasks })
  }
}))
