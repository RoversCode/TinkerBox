import { useEffect, useMemo, useRef, useState } from 'react'
import { Home, ListChecks, Search, Settings } from 'lucide-react'
import { useWorkbenchStore } from '@renderer/stores/workbench-store'
import { ToolIcon } from './ToolIcon'

interface PaletteItem {
  id: string
  title: string
  subtitle: string
  icon?: string
  kind: 'tool' | 'action'
  onSelect: () => void
}

export function CommandPalette() {
  const open = useWorkbenchStore((s) => s.commandPaletteOpen)
  const setOpen = useWorkbenchStore((s) => s.setCommandPaletteOpen)
  const tools = useWorkbenchStore((s) => s.tools)
  const openTool = useWorkbenchStore((s) => s.openTool)
  const setActiveHome = useWorkbenchStore((s) => s.setActiveHome)
  const setActiveSettings = useWorkbenchStore((s) => s.setActiveSettings)
  const openModels = useWorkbenchStore((s) => s.openModels)
  const setTaskDrawerOpen = useWorkbenchStore((s) => s.setTaskDrawerOpen)

  const [query, setQuery] = useState('')
  const [selectedIdx, setSelectedIdx] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setOpen(!useWorkbenchStore.getState().commandPaletteOpen)
      } else if (e.key === 'Escape' && useWorkbenchStore.getState().commandPaletteOpen) {
        e.preventDefault()
        e.stopImmediatePropagation()
        setOpen(false)
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [setOpen])

  useEffect(() => {
    if (open) {
      setQuery('')
      setSelectedIdx(0)
      requestAnimationFrame(() => inputRef.current?.focus())
    }
  }, [open])

  const items = useMemo<PaletteItem[]>(() => {
    const q = query.trim().toLowerCase()
    const toolItems: PaletteItem[] = tools
      .filter((t) => {
        if (!q) return true
        const haystack = [
          t.name,
          t.shortName,
          t.description,
          ...t.keywords,
          ...(t.acceptExtensions ?? [])
        ]
          .join(' ')
          .toLowerCase()
        return haystack.includes(q)
      })
      .map((t) => ({
        id: `tool:${t.id}`,
        title: t.name,
        subtitle: t.description,
        icon: t.icon,
        kind: 'tool',
        onSelect: () => {
          openTool(t.id)
          setOpen(false)
        }
      }))

    const actions: PaletteItem[] = [
      {
        id: 'action:home',
        title: '返回首页',
        subtitle: '智能拖放文件并快速启动匹配工具',
        kind: 'action' as const,
        onSelect: () => {
          setActiveHome()
          setOpen(false)
        }
      },
      {
        id: 'action:tasks',
        title: '查看后台任务队列',
        subtitle: '查看转换进度、取消任务或打开输出目录',
        kind: 'action' as const,
        onSelect: () => {
          setTaskDrawerOpen(true)
          setOpen(false)
        }
      },
      {
        id: 'action:models',
        title: '打开模型管理',
        subtitle: '下载、更新或切换图片和视频超分模型 · ModelScope',
        kind: 'action' as const,
        onSelect: () => {
          openModels()
          setOpen(false)
        }
      },
      {
        id: 'action:settings',
        title: '打开设置与环境检测',
        subtitle: '配置默认输出路径、主题、并发数与外部依赖',
        kind: 'action' as const,
        onSelect: () => {
          setActiveSettings()
          setOpen(false)
        }
      }
    ].filter((a) => !q || `${a.title} ${a.subtitle}`.toLowerCase().includes(q))

    return [...toolItems, ...actions]
  }, [query, tools, openTool, openModels, setActiveHome, setActiveSettings, setTaskDrawerOpen, setOpen])

  useEffect(() => {
    if (selectedIdx >= items.length) {
      setSelectedIdx(Math.max(0, items.length - 1))
    }
  }, [items.length, selectedIdx])

  if (!open) return null

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-slate-950/50 pt-24 backdrop-blur-xs"
      onClick={() => setOpen(false)}
    >
      <div
        className="w-full max-w-lg overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-slate-800 dark:bg-slate-900"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-3 border-b border-slate-200 px-4 py-3 dark:border-slate-800">
          <Search className="h-4 w-4 text-slate-400" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value)
              setSelectedIdx(0)
            }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault()
                setSelectedIdx((prev) => (items.length ? (prev + 1) % items.length : 0))
              } else if (e.key === 'ArrowUp') {
                e.preventDefault()
                setSelectedIdx((prev) =>
                  items.length ? (prev - 1 + items.length) % items.length : 0
                )
              } else if (e.key === 'Enter' && items[selectedIdx]) {
                e.preventDefault()
                items[selectedIdx].onSelect()
              }
            }}
            placeholder="输入工具名、格式（如 ncm / mp3 / pdf / webp / 裁切）…"
            className="w-full bg-transparent text-sm text-slate-900 outline-none placeholder:text-slate-400 dark:text-slate-100"
          />
          <kbd className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-500 dark:bg-slate-800 dark:text-slate-400">
            ESC
          </kbd>
        </div>

        <div className="max-h-80 overflow-y-auto p-2">
          {items.length === 0 ? (
            <p className="py-8 text-center text-sm text-slate-400">未找到匹配的工具或操作</p>
          ) : (
            items.map((item, idx) => (
              <button
                key={item.id}
                type="button"
                onMouseEnter={() => setSelectedIdx(idx)}
                onClick={item.onSelect}
                className={`flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left transition ${
                  idx === selectedIdx
                    ? 'bg-indigo-600 text-white'
                    : 'text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800'
                }`}
              >
                <div
                  className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${
                    idx === selectedIdx
                      ? 'bg-white/20 text-white'
                      : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
                  }`}
                >
                  {item.kind === 'tool' && item.icon ? (
                    <ToolIcon name={item.icon} className="h-4 w-4" />
                  ) : item.id === 'action:home' ? (
                    <Home className="h-4 w-4" />
                  ) : item.id === 'action:tasks' ? (
                    <ListChecks className="h-4 w-4" />
                  ) : (
                    <Settings className="h-4 w-4" />
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">{item.title}</p>
                  <p
                    className={`truncate text-xs ${
                      idx === selectedIdx
                        ? 'text-indigo-100'
                        : 'text-slate-500 dark:text-slate-400'
                    }`}
                  >
                    {item.subtitle}
                  </p>
                </div>
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  )
}
