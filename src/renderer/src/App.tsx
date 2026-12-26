import { Suspense, useEffect, useRef, useState } from 'react'
import { CheckCircle2, FolderOpen, Loader2, X } from 'lucide-react'
import { CommandPalette } from './components/shell/CommandPalette'
import { HomeView } from './components/shell/HomeView'
import { SettingsView } from './components/shell/SettingsView'
import { ModelCenter } from './tools/upscale/ModelCenter'
import { useModelStore } from './stores/model-store'
import { Sidebar } from './components/shell/Sidebar'
import { TaskDrawer } from './components/shell/TaskDrawer'
import { TopBar } from './components/shell/TopBar'
import { useWorkbenchStore } from './stores/workbench-store'
import { TOOL_VIEW_REGISTRY } from './tools/registry'
import { getOpenFolderLabel, getRevealFileLabel } from './utils/format'

export function App() {
  const initialized = useWorkbenchStore((s) => s.initialized)
  const platform = useWorkbenchStore((s) => s.appInfo?.platform)
  const theme = useWorkbenchStore((s) => s.settings.theme)
  const tasks = useWorkbenchStore((s) => s.tasks)
  const activeView = useWorkbenchStore((s) => s.activeView)
  const activeToolId = useWorkbenchStore((s) => s.activeToolId)
  const init = useWorkbenchStore((s) => s.init)
  const initModels = useModelStore((s) => s.initialize)
  useEffect(() => initModels(), [initModels])
  const [visitedToolIds, setVisitedToolIds] = useState<string[]>([])
  const [bgToast, setBgToast] = useState<{
    id: string
    title: string
    revealPath: string
    isFolder: boolean
  } | null>(null)
  const prevTaskStatusesRef = useRef<Map<string, string>>(new Map())

  // Non-blocking toast ONLY when a background task finishes while the user is working in a different view
  useEffect(() => {
    const prev = prevTaskStatusesRef.current
    for (const task of tasks) {
      const oldStatus = prev.get(task.id)
      if (
        (oldStatus === 'running' || oldStatus === 'queued') &&
        task.status === 'completed' &&
        !task.artifact?.skipped &&
        (task.outputPath || task.outputDir)
      ) {
        const isOnSameTool = activeView === 'tool' && activeToolId === task.toolId
        if (!isOnSameTool) {
          setBgToast({
            id: task.id,
            title: task.title,
            revealPath: task.outputPath ?? task.outputDir ?? '',
            isFolder: !task.outputPath && Boolean(task.outputDir)
          })
        }
      }
    }
    const nextMap = new Map<string, string>()
    for (const task of tasks) {
      nextMap.set(task.id, task.status)
    }
    prevTaskStatusesRef.current = nextMap
  }, [tasks, activeView, activeToolId])

  useEffect(() => {
    if (!bgToast) return
    const timer = setTimeout(() => setBgToast(null), 7000)
    return () => clearTimeout(timer)
  }, [bgToast])

  useEffect(() => {
    if (activeView === 'tool' && activeToolId && TOOL_VIEW_REGISTRY[activeToolId]) {
      setVisitedToolIds((prev) =>
        prev.includes(activeToolId) ? prev : [...prev, activeToolId]
      )
    }
  }, [activeView, activeToolId])

  useEffect(() => {
    let disposed = false
    let cleanup: (() => void) | undefined
    void init().then((fn) => {
      if (disposed) {
        fn?.()
      } else {
        cleanup = fn
      }
    })
    return () => {
      disposed = true
      cleanup?.()
    }
  }, [init])

  // Sync Tailwind dark class with settings.theme ('system' | 'light' | 'dark')
  useEffect(() => {
    const root = document.documentElement
    const media = window.matchMedia('(prefers-color-scheme: dark)')

    const applyTheme = () => {
      const isDark = theme === 'dark' || (theme === 'system' && media.matches)
      root.classList.toggle('dark', isDark)
    }

    applyTheme()
    media.addEventListener('change', applyTheme)
    return () => media.removeEventListener('change', applyTheme)
  }, [theme])

  // Prevent browser default file-drop navigation anywhere in the window
  useEffect(() => {
    const preventNav = (e: DragEvent) => {
      e.preventDefault()
    }
    window.addEventListener('dragover', preventNav)
    window.addEventListener('drop', preventNav)
    return () => {
      window.removeEventListener('dragover', preventNav)
      window.removeEventListener('drop', preventNav)
    }
  }, [])

  if (!initialized) {
    return (
      <div className="flex h-full items-center justify-center bg-slate-50 text-slate-500 dark:bg-slate-950 dark:text-slate-400">
        <div className="flex items-center gap-2.5 text-sm">
          <Loader2 className="h-4 w-4 animate-spin text-indigo-500" />
          <span>正在加载 TinkerBox…</span>
        </div>
      </div>
    )
  }

  return (
    <div className="flex h-full w-full overflow-hidden bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      <Sidebar />

      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        <TopBar />

        <main className="min-h-0 flex-1 overflow-hidden">
          {activeView === 'home' && <HomeView />}
          {activeView === 'settings' && <SettingsView />}
          {activeView === 'models' && <ModelCenter />}
          {visitedToolIds.map((toolId) => {
            const ToolComponent = TOOL_VIEW_REGISTRY[toolId]
            if (!ToolComponent) return null
            const isVisible = activeView === 'tool' && activeToolId === toolId
            return (
              <div key={toolId} className={isVisible ? 'h-full' : 'hidden'}>
                <Suspense
                  fallback={
                    <div className="flex h-full items-center justify-center text-sm text-slate-400">
                      <Loader2 className="mr-2 h-4 w-4 animate-spin text-indigo-500" />
                      <span>正在加载工具…</span>
                    </div>
                  }
                >
                  <ToolComponent />
                </Suspense>
              </div>
            )
          })}
        </main>
      </div>

      <CommandPalette />
      <TaskDrawer />

      {bgToast && (
        <div className="fixed right-5 bottom-5 z-50 flex max-w-sm items-center gap-3 rounded-2xl border border-emerald-300/90 bg-white/95 px-4 py-3 shadow-xl backdrop-blur dark:border-emerald-800 dark:bg-slate-900/95">
          <CheckCircle2 className="h-5 w-5 shrink-0 text-emerald-500" />
          <div className="min-w-0 flex-1">
            <p className="truncate text-xs font-semibold text-slate-900 dark:text-slate-100">
              后台任务已完成
            </p>
            <p className="truncate text-[11px] text-slate-500 dark:text-slate-400">
              {bgToast.title}
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              if (bgToast.isFolder) {
                void window.workbench.openPath(bgToast.revealPath)
              } else {
                void window.workbench.revealInFolder(bgToast.revealPath)
              }
              setBgToast(null)
            }}
            className="flex shrink-0 items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1.5 text-xs font-semibold text-white transition hover:bg-emerald-500"
          >
            <FolderOpen className="h-3.5 w-3.5" />
            <span>
              {bgToast.isFolder ? getOpenFolderLabel(platform) : getRevealFileLabel(platform)}
            </span>
          </button>
          <button
            type="button"
            onClick={() => setBgToast(null)}
            className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600 dark:hover:bg-slate-800"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
    </div>
  )
}
