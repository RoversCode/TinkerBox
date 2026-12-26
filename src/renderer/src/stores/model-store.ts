import { create } from 'zustand'
import { selectModel, type ModelLibrary, type ModelProgress } from '@shared/tools/upscale/library'
import { useWorkbenchStore } from './workbench-store'

interface ModelState {
  library: ModelLibrary
  transfers: Record<string, ModelProgress>
  checking: boolean
  checked: boolean
  error: string
  initialize: () => () => void
  reload: () => Promise<void>
  check: () => Promise<void>
  install: (id: string) => Promise<void>
  remove: (id: string) => Promise<void>
  cancel: (id: string) => Promise<void>
  select: (id: string) => Promise<void>
  openFolder: () => Promise<void>
}

function message(e: unknown) {
  return String(e)
    .replace(/^.*?Error invoking remote method '[^']+': /, '')
    .replace(/^Error: /, '')
}

export const useModelStore = create<ModelState>((set, get) => {
  let revision = 0
  const initiated = new Set<string>()
  const attempt = async (operation: () => Promise<void>) => {
    set({ error: '' })
    try {
      await operation()
    } catch (error) {
      const reason = message(error)
      if (!reason.includes('已取消下载')) set({ error: reason })
    }
  }
  const progress = (p: ModelProgress) => set((s) => ({ transfers: { ...s.transfers, [p.id]: p } }))
  const finish = async (id: string) => {
    await get().reload()
    set((s) => {
      const transfers = { ...s.transfers }
      delete transfers[id]
      return { transfers }
    })
  }
  return {
    library: { directory: '', entries: [] },
    transfers: {},
    checking: false,
    checked: false,
    error: '',
    initialize: () => {
      const unsubscribe = window.workbench.onModelProgress((event) => {
        if (!event.finished) progress(event)
        // A transfer can outlive the window that initiated it on macOS.
        else if (!initiated.has(event.id)) void finish(event.id)
      })
      void get().reload()
      return unsubscribe
    },
    reload: async () => {
      const current = ++revision
      try {
        const library = await window.workbench.listModels()
        if (current !== revision) return
        set({ library })
        for (const entry of library.entries) if (entry.progress) progress(entry.progress)
      } catch (err) {
        set({ error: message(err) })
      }
    },
    check: () =>
      attempt(async () => {
        set({ checking: true, checked: false })
        try {
          await window.workbench.checkModelUpdates()
          await get().reload()
          set({ checked: true })
        } finally {
          set({ checking: false })
        }
      }),
    install: (id) =>
      attempt(async () => {
        const model = get().library.entries.find((m) => m.id === id)
        if (!model || get().transfers[id]) return
        initiated.add(id)
        progress({ id, received: 0, total: model.bytes })
        try {
          await window.workbench.installModel(id)
        } finally {
          await finish(id)
          initiated.delete(id)
        }
      }),
    remove: (id) =>
      attempt(async () => {
        const settings = await window.workbench.removeModel(id)
        useWorkbenchStore.setState({ settings })
        await get().reload()
      }),
    select: (id) =>
      attempt(async () => {
        const { modelKind, settings, dependencies, saveToolOptions } = useWorkbenchStore.getState()
        const options = selectModel(modelKind, id, settings, dependencies, get().library)
        await saveToolOptions(modelKind + '-upscale', options)
      }),
    cancel: (id) =>
      attempt(async () => {
        await window.workbench.cancelModelDownload(id)
      }),
    openFolder: () =>
      attempt(async () => {
        const ok = await window.workbench.openPath(get().library.directory)
        if (!ok) throw new Error('无法打开模型目录')
      })
  }
})
