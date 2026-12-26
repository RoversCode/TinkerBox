import { Boxes, Home, ListChecks, Pin, Settings, Sparkles } from 'lucide-react'
import { useModelStore } from '@renderer/stores/model-store'
import { TOOL_CATEGORY_LABELS, type ToolCategory } from '@shared/core/tool-manifest'
import { useWorkbenchStore } from '@renderer/stores/workbench-store'
import { ToolIcon } from './ToolIcon'

const CATEGORY_ORDER: ToolCategory[] = ['image', 'document', 'media', 'dev', 'other']

export function Sidebar() {
  const appInfo = useWorkbenchStore((s) => s.appInfo)
  const tools = useWorkbenchStore((s) => s.tools)
  const settings = useWorkbenchStore((s) => s.settings)
  const tasks = useWorkbenchStore((s) => s.tasks)
  const activeView = useWorkbenchStore((s) => s.activeView)
  const activeToolId = useWorkbenchStore((s) => s.activeToolId)
  const taskDrawerOpen = useWorkbenchStore((s) => s.taskDrawerOpen)
  const setActiveHome = useWorkbenchStore((s) => s.setActiveHome)
  const setActiveSettings = useWorkbenchStore((s) => s.setActiveSettings)
  const openModels = useWorkbenchStore((s) => s.openModels)
  const downloading = useModelStore((s) => Object.keys(s.transfers).length)
  const openTool = useWorkbenchStore((s) => s.openTool)
  const setTaskDrawerOpen = useWorkbenchStore((s) => s.setTaskDrawerOpen)

  const runningCount = tasks.filter(
    (t) => t.status === 'running' || t.status === 'queued'
  ).length

  const pinnedSet = new Set(settings.pinnedToolIds)
  const pinnedTools = settings.pinnedToolIds
    .map((id) => tools.find((t) => t.id === id))
    .filter((t): t is NonNullable<typeof t> => Boolean(t))

  // Never duplicate pinned tools in category groups below (eliminates double highlight in sidebar)
  const groupedTools = CATEGORY_ORDER.map((category) => ({
    category,
    label: TOOL_CATEGORY_LABELS[category],
    items: tools.filter((t) => t.category === category && !pinnedSet.has(t.id))
  })).filter((group) => group.items.length > 0)

  const isMac = appInfo?.platform === 'darwin'

  return (
    <aside className="flex h-full w-60 shrink-0 flex-col border-r border-slate-200/80 bg-slate-100/75 dark:border-slate-800/80 dark:bg-slate-900/75">
      {/* Draggable header space for macOS traffic lights */}
      <div
        className={`titlebar-drag flex shrink-0 items-center gap-2.5 border-b border-slate-200/70 px-4 dark:border-slate-800/70 ${
          isMac ? 'h-12 pt-5 pb-2 pl-20' : 'h-12'
        }`}
      >
        <div className="flex h-6 w-6 items-center justify-center rounded-md bg-indigo-600 text-white shadow-sm">
          <Sparkles className="h-3.5 w-3.5" />
        </div>
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold tracking-tight text-slate-900 dark:text-slate-100">
            TinkerBox
          </p>
        </div>
      </div>

      {/* Navigation body */}
      <div className="flex-1 space-y-5 overflow-y-auto px-3 py-3">
        <div>
          <button
            type="button"
            onClick={setActiveHome}
            className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm font-medium transition ${
              activeView === 'home'
                ? 'bg-indigo-600 text-white shadow-sm'
                : 'text-slate-700 hover:bg-slate-200/70 dark:text-slate-300 dark:hover:bg-slate-800/70'
            }`}
          >
            <Home className="h-4 w-4 shrink-0" />
            <span>首页 · 快速开始</span>
          </button>
        </div>

        {pinnedTools.length > 0 && (
          <div>
            <div className="mb-1.5 flex items-center gap-1.5 px-2.5 text-[11px] font-semibold tracking-wider text-slate-400 uppercase dark:text-slate-500">
              <Pin className="h-3 w-3" />
              <span>常用置顶</span>
            </div>
            <div className="space-y-0.5">
              {pinnedTools.map((tool) => {
                const active = activeView === 'tool' && activeToolId === tool.id
                return (
                  <button
                    key={`pin-${tool.id}`}
                    type="button"
                    onClick={() => openTool(tool.id)}
                    className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm font-medium transition ${
                      active
                        ? 'bg-indigo-600 text-white shadow-sm'
                        : 'text-slate-700 hover:bg-slate-200/70 dark:text-slate-300 dark:hover:bg-slate-800/70'
                    }`}
                  >
                    <ToolIcon name={tool.icon} className="h-4 w-4 shrink-0" />
                    <span className="truncate">{tool.name}</span>
                  </button>
                )
              })}
            </div>
          </div>
        )}

        {groupedTools.map((group) => (
          <div key={group.category}>
            <div className="mb-1.5 px-2.5 text-[11px] font-semibold tracking-wider text-slate-400 uppercase dark:text-slate-500">
              {group.label}
            </div>
            <div className="space-y-0.5">
              {group.items.map((tool) => {
                const active = activeView === 'tool' && activeToolId === tool.id
                return (
                  <button
                    key={tool.id}
                    type="button"
                    onClick={() => openTool(tool.id)}
                    className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm font-medium transition ${
                      active
                        ? 'bg-indigo-600 text-white shadow-sm'
                        : 'text-slate-700 hover:bg-slate-200/70 dark:text-slate-300 dark:hover:bg-slate-800/70'
                    }`}
                  >
                    <ToolIcon name={tool.icon} className="h-4 w-4 shrink-0" />
                    <span className="truncate">{tool.name}</span>
                  </button>
                )
              })}
            </div>
          </div>
        ))}
      </div>

      {/* Bottom utilities */}
      <div className="space-y-1 border-t border-slate-200/70 p-3 dark:border-slate-800/70">
        <button
          type="button"
          onClick={() => setTaskDrawerOpen(!taskDrawerOpen)}
          className={`flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-sm font-medium transition ${
            taskDrawerOpen
              ? 'bg-indigo-600/15 text-indigo-700 dark:bg-indigo-500/20 dark:text-indigo-300'
              : 'text-slate-700 hover:bg-slate-200/70 dark:text-slate-300 dark:hover:bg-slate-800/70'
          }`}
        >
          <span className="flex items-center gap-2.5">
            <ListChecks className="h-4 w-4 shrink-0" />
            <span>任务队列</span>
          </span>
          {runningCount > 0 ? (
            <span className="rounded-full bg-indigo-600 px-2 py-0.5 text-xs font-semibold text-white">
              {runningCount}
            </span>
          ) : tasks.length > 0 ? (
            <span className="rounded-full bg-slate-200 px-2 py-0.5 text-xs font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-400">
              {tasks.length}
            </span>
          ) : null}
        </button>

        <button
          type="button"
          aria-label="模型管理"
          onClick={() => openModels()}
          className={'flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm font-medium transition ' +
            (activeView === 'models'
              ? 'bg-indigo-600 text-white shadow-sm'
              : 'text-slate-700 hover:bg-slate-200/70 dark:text-slate-300 dark:hover:bg-slate-800/70')}
        >
          <Boxes className="h-4 w-4 shrink-0" />
          <span>模型管理</span>
          {downloading > 0 && <span className="ml-auto text-xs">{downloading} 个下载中</span>}
        </button>

        <button
          type="button"
          onClick={setActiveSettings}
          className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm font-medium transition ${
            activeView === 'settings'
              ? 'bg-indigo-600 text-white shadow-sm'
              : 'text-slate-700 hover:bg-slate-200/70 dark:text-slate-300 dark:hover:bg-slate-800/70'
          }`}
        >
          <Settings className="h-4 w-4 shrink-0" />
          <span>设置与环境</span>
        </button>
      </div>
    </aside>
  )
}
