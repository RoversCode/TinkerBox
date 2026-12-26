import { ListChecks, Loader2, Pin, Search } from 'lucide-react'
import { useWorkbenchStore } from '@renderer/stores/workbench-store'

export function TopBar() {
  const appInfo = useWorkbenchStore((s) => s.appInfo)
  const tools = useWorkbenchStore((s) => s.tools)
  const settings = useWorkbenchStore((s) => s.settings)
  const tasks = useWorkbenchStore((s) => s.tasks)
  const activeView = useWorkbenchStore((s) => s.activeView)
  const activeToolId = useWorkbenchStore((s) => s.activeToolId)
  const taskDrawerOpen = useWorkbenchStore((s) => s.taskDrawerOpen)
  const setCommandPaletteOpen = useWorkbenchStore((s) => s.setCommandPaletteOpen)
  const setTaskDrawerOpen = useWorkbenchStore((s) => s.setTaskDrawerOpen)
  const togglePinTool = useWorkbenchStore((s) => s.togglePinTool)

  const activeTool = activeToolId ? tools.find((t) => t.id === activeToolId) : undefined
  const isPinned = activeTool ? settings.pinnedToolIds.includes(activeTool.id) : false
  const runningCount = tasks.filter(
    (t) => t.status === 'running' || t.status === 'queued'
  ).length

  const shortcutHint = appInfo?.platform === 'darwin' ? '⌘K' : 'Ctrl K'

  const title =
    activeView === 'home'
      ? '首页'
      : activeView === 'settings'
        ? '设置与环境'
        : activeView === 'models'
          ? '模型管理'
        : activeTool?.name ?? '工具'

  return (
    <header className="titlebar-drag flex h-12 shrink-0 items-center justify-between border-b border-slate-200/80 bg-white/80 px-5 backdrop-blur dark:border-slate-800/80 dark:bg-slate-950/80">
      <div className="titlebar-no-drag flex items-center gap-2.5">
        <h1 className="text-sm font-semibold text-slate-900 dark:text-slate-100">{title}</h1>
        {activeTool && (
          <button
            type="button"
            onClick={() => void togglePinTool(activeTool.id)}
            title={isPinned ? '已置顶（点击取消置顶）' : '置顶到侧边栏'}
            className={`rounded-md p-1 transition ${
              isPinned
                ? 'text-indigo-500 hover:bg-indigo-50 dark:text-indigo-400 dark:hover:bg-indigo-950/50'
                : 'text-slate-400 hover:bg-slate-100 hover:text-indigo-600 dark:hover:bg-slate-800 dark:hover:text-indigo-400'
            }`}
          >
            <Pin className={`h-3.5 w-3.5 ${isPinned ? 'fill-current' : ''}`} />
          </button>
        )}
      </div>

      <div className="titlebar-no-drag flex items-center gap-2.5">
        <button
          type="button"
          onClick={() => setCommandPaletteOpen(true)}
          className="flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs text-slate-500 transition hover:border-slate-300 hover:text-slate-700 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400 dark:hover:border-slate-700 dark:hover:text-slate-200"
        >
          <Search className="h-3.5 w-3.5" />
          <span>快速搜索工具…</span>
          <kbd className="rounded bg-slate-200/80 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600 dark:bg-slate-800 dark:text-slate-400">
            {shortcutHint}
          </kbd>
        </button>

        <button
          type="button"
          onClick={() => setTaskDrawerOpen(!taskDrawerOpen)}
          className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
            taskDrawerOpen
              ? 'border-indigo-500 bg-indigo-600 text-white shadow-xs'
              : runningCount > 0
                ? 'border-indigo-500/40 bg-indigo-500/10 text-indigo-600 dark:text-indigo-300'
                : 'border-slate-200 bg-slate-50 text-slate-600 hover:border-slate-300 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400 dark:hover:border-slate-700'
          }`}
        >
          {runningCount > 0 ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <ListChecks className="h-3.5 w-3.5" />
          )}
          <span>{runningCount > 0 ? `处理中 ${runningCount}` : `任务 (${tasks.length})`}</span>
        </button>
      </div>
    </header>
  )
}
