import { Suspense, useEffect, useState } from 'react'
import { Loader2 } from 'lucide-react'
import { CommandPalette } from './components/shell/CommandPalette'
import { HomeView } from './components/shell/HomeView'
import { SettingsView } from './components/shell/SettingsView'
import { Sidebar } from './components/shell/Sidebar'
import { TaskDrawer } from './components/shell/TaskDrawer'
import { TopBar } from './components/shell/TopBar'
import { useWorkbenchStore } from './stores/workbench-store'
import { TOOL_VIEW_REGISTRY } from './tools/registry'

export function App() {
  const initialized = useWorkbenchStore((s) => s.initialized)
  const theme = useWorkbenchStore((s) => s.settings.theme)
  const activeView = useWorkbenchStore((s) => s.activeView)
  const activeToolId = useWorkbenchStore((s) => s.activeToolId)
  const init = useWorkbenchStore((s) => s.init)
  const [visitedToolIds, setVisitedToolIds] = useState<string[]>([])

  useEffect(() => {
    if (activeView === 'tool' && activeToolId && TOOL_VIEW_REGISTRY[activeToolId]) {
      setVisitedToolIds((prev) =>
        prev.includes(activeToolId) ? prev : [...prev, activeToolId]
      )
    }
  }, [activeView, activeToolId])

  useEffect(() => {
    let cleanup: (() => void) | undefined
    void init().then((fn) => {
      cleanup = fn
    })
    return () => {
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
          <span>正在加载 Tool Workbench…</span>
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
    </div>
  )
}
