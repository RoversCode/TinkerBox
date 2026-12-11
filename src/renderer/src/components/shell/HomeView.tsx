import { useState } from 'react'
import { ArrowRight, FolderOpen, Pin, UploadCloud } from 'lucide-react'
import type { DroppedFileInfo } from '@shared/core/task-types'
import { matchToolsByExtensions } from '@shared/tools/index'
import { useWorkbenchStore } from '@renderer/stores/workbench-store'
import {
  formatTimeAgo,
  getOpenFolderLabel,
  getRevealFileLabel
} from '@renderer/utils/format'
import { ToolIcon } from './ToolIcon'

interface MatchedToolBucket {
  toolId: string
  toolName: string
  icon: string
  files: DroppedFileInfo[]
}

export function HomeView() {
  const tools = useWorkbenchStore((s) => s.tools)
  const platform = useWorkbenchStore((s) => s.appInfo?.platform)
  const settings = useWorkbenchStore((s) => s.settings)
  const tasks = useWorkbenchStore((s) => s.tasks)
  const openTool = useWorkbenchStore((s) => s.openTool)
  const togglePinTool = useWorkbenchStore((s) => s.togglePinTool)

  const [dragging, setDragging] = useState(false)
  const [ambiguousBuckets, setAmbiguousBuckets] = useState<MatchedToolBucket[] | null>(null)
  const [dropNotice, setDropNotice] = useState<string | null>(null)

  const handleSmartFiles = (files: DroppedFileInfo[]) => {
    setDropNotice(null)
    setAmbiguousBuckets(null)

    if (files.length === 0) {
      setDropNotice('未检测到可处理的文件，请拖入图片、PDF 或音频/加密音乐文件。')
      return
    }

    const buckets: MatchedToolBucket[] = []
    for (const tool of tools) {
      const extSet = new Set((tool.acceptExtensions ?? []).map((e) => e.toLowerCase()))
      const matched = files.filter((f) => extSet.has(f.ext.toLowerCase()))
      if (matched.length > 0) {
        buckets.push({
          toolId: tool.id,
          toolName: tool.name,
          icon: tool.icon,
          files: matched
        })
      }
    }

    if (buckets.length === 0) {
      const exts = Array.from(new Set(files.map((f) => f.ext || '无扩展名'))).join(', ')
      const supported = matchToolsByExtensions(files.map((f) => f.ext))
      if (supported.length === 0) {
        setDropNotice(`暂未找到支持 ${exts} 格式的工具，可在下方直接选择工具。`)
      }
      return
    }

    if (buckets.length === 1) {
      openTool(buckets[0].toolId, buckets[0].files)
      return
    }

    setAmbiguousBuckets(buckets)
  }

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault()
    setDragging(false)
    const rawFiles = Array.from(e.dataTransfer.files)
    if (rawFiles.length === 0) return
    const registered = await window.workbench.registerDroppedFiles(rawFiles)
    handleSmartFiles(registered)
  }

  const handleClickSelect = async () => {
    const allExts = Array.from(
      new Set(tools.flatMap((t) => t.acceptExtensions ?? []))
    )
    const picked = await window.workbench.openFilesDialog({
      title: '选择任意支持的文件',
      extensions: allExts,
      multiple: true
    })
    if (picked.length > 0) {
      handleSmartFiles(picked)
    }
  }

  const recentTasks = tasks.slice(0, 5)

  return (
    <div className="h-full overflow-y-auto p-6">
      <div className="mx-auto max-w-5xl space-y-7">
        {/* Smart drop zone */}
        <section>
          <div
            onDragOver={(e) => {
              e.preventDefault()
              setDragging(true)
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => void handleDrop(e)}
            onClick={() => void handleClickSelect()}
            className={`group cursor-pointer rounded-2xl border-2 border-dashed p-9 text-center transition ${
              dragging
                ? 'border-indigo-500 bg-indigo-500/10'
                : 'border-slate-300/90 bg-white hover:border-indigo-400 hover:bg-indigo-50/40 dark:border-slate-700/90 dark:bg-slate-900/60 dark:hover:border-indigo-500/70 dark:hover:bg-indigo-950/20'
            }`}
          >
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-indigo-600/10 text-indigo-600 transition group-hover:scale-105 dark:bg-indigo-500/15 dark:text-indigo-400">
              <UploadCloud className="h-6 w-6" />
            </div>
            <h2 className="mt-4 text-base font-semibold text-slate-900 dark:text-slate-100">
              拖入任意文件或文件夹，自动匹配工具打开
            </h2>
            <p className="mt-1.5 text-sm text-slate-500 dark:text-slate-400">
              全部文件 100% 本地离线处理 · 支持图片、PDF 以及网易云 NCM / QQ QMC / 酷狗 / 酷我 / MP3 / FLAC 等音频
            </p>
          </div>

          {dropNotice && (
            <p className="mt-2.5 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2 text-xs text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-300">
              {dropNotice}
            </p>
          )}

          {ambiguousBuckets && (
            <div className="mt-3 rounded-xl border border-indigo-200 bg-indigo-50/70 p-4 dark:border-indigo-900/60 dark:bg-indigo-950/30">
              <p className="text-xs font-medium text-indigo-900 dark:text-indigo-200">
                检测到多种类型文件，请选择要优先打开的工具：
              </p>
              <div className="mt-2.5 flex flex-wrap gap-2">
                {ambiguousBuckets.map((bucket) => (
                  <button
                    key={bucket.toolId}
                    type="button"
                    onClick={() => openTool(bucket.toolId, bucket.files)}
                    className="flex items-center gap-2 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white shadow-xs transition hover:bg-indigo-500"
                  >
                    <ToolIcon name={bucket.icon} className="h-3.5 w-3.5" />
                    <span>
                      用「{bucket.toolName}」打开 {bucket.files.length} 个文件
                    </span>
                    <ArrowRight className="h-3.5 w-3.5" />
                  </button>
                ))}
              </div>
            </div>
          )}
        </section>

        {/* Installed tools grid */}
        <section>
          <div className="mb-3 flex items-center justify-between">
            <h3 className="text-xs font-semibold tracking-wider text-slate-400 uppercase dark:text-slate-500">
              可用工具 ({tools.length})
            </h3>
            <span className="text-xs text-slate-400">随时按 ⌘/Ctrl + K 快速切换</span>
          </div>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {tools.map((tool) => {
              const pinned = settings.pinnedToolIds.includes(tool.id)
              return (
                <div
                  key={tool.id}
                  onClick={() => openTool(tool.id)}
                  className="group relative flex cursor-pointer flex-col justify-between rounded-2xl border border-slate-200/80 bg-white p-5 shadow-xs transition hover:-translate-y-0.5 hover:border-indigo-300 hover:shadow-md dark:border-slate-800 dark:bg-slate-900/70 dark:hover:border-indigo-500/60"
                >
                  <div>
                    <div className="flex items-start justify-between">
                      <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-indigo-600/10 text-indigo-600 dark:bg-indigo-500/15 dark:text-indigo-400">
                        <ToolIcon name={tool.icon} className="h-5 w-5" />
                      </div>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation()
                          void togglePinTool(tool.id)
                        }}
                        title={pinned ? '已置顶（点击取消置顶）' : '置顶到侧边栏'}
                        className={`rounded-lg p-1.5 transition hover:bg-slate-100 hover:text-indigo-600 dark:hover:bg-slate-800 dark:hover:text-indigo-400 ${
                          pinned ? 'text-indigo-600 dark:text-indigo-400' : 'text-slate-400'
                        }`}
                      >
                        <Pin className={`h-4 w-4 ${pinned ? 'fill-current' : ''}`} />
                      </button>
                    </div>
                    <h4 className="mt-3.5 text-base font-semibold text-slate-900 dark:text-slate-100">
                      {tool.name}
                    </h4>
                    <p className="mt-1 text-xs leading-relaxed text-slate-500 dark:text-slate-400">
                      {tool.description}
                    </p>
                  </div>

                  {tool.acceptExtensions && tool.acceptExtensions.length > 0 && (
                    <div className="mt-4 flex flex-wrap gap-1.5">
                      {tool.acceptExtensions.slice(0, 6).map((ext) => (
                        <span
                          key={ext}
                          className="rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600 uppercase dark:bg-slate-800 dark:text-slate-300"
                        >
                          {ext.replace('.', '')}
                        </span>
                      ))}
                      {tool.acceptExtensions.length > 6 && (
                        <span className="rounded-md bg-slate-100 px-2 py-0.5 text-[11px] text-slate-500 dark:bg-slate-800 dark:text-slate-400">
                          +{tool.acceptExtensions.length - 6}
                        </span>
                      )}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        </section>

        {/* Recent task history */}
        {recentTasks.length > 0 && (
          <section>
            <h3 className="mb-3 text-xs font-semibold tracking-wider text-slate-400 uppercase dark:text-slate-500">
              最近任务
            </h3>
            <div className="divide-y divide-slate-200/70 overflow-hidden rounded-2xl border border-slate-200/80 bg-white dark:divide-slate-800/70 dark:border-slate-800 dark:bg-slate-900/60">
              {recentTasks.map((task) => (
                <div key={task.id} className="flex items-center justify-between gap-3 px-4 py-3">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium text-slate-800 dark:text-slate-200">
                      {task.title}
                    </p>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      {task.error ?? task.progress.message ?? task.status}
                      {task.finishedAt ? ` · ${formatTimeAgo(task.finishedAt)}` : ''}
                    </p>
                  </div>
                  {task.status === 'completed' &&
                    !task.artifact?.skipped &&
                    (task.outputPath || task.outputDir) && (
                      <button
                        type="button"
                        onClick={() => {
                          if (task.outputPath) {
                            void window.workbench.revealInFolder(task.outputPath)
                          } else if (task.outputDir) {
                            void window.workbench.openPath(task.outputDir)
                          }
                        }}
                        className="flex shrink-0 items-center gap-1 rounded-lg border border-emerald-300/80 bg-emerald-50 px-2.5 py-1 text-xs font-medium text-emerald-700 transition hover:bg-emerald-100 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300"
                      >
                        <FolderOpen className="h-3.5 w-3.5" />
                        <span>
                          {task.outputPath
                            ? getRevealFileLabel(platform)
                            : getOpenFolderLabel(platform)}
                        </span>
                      </button>
                    )}
                </div>
              ))}
            </div>
          </section>
        )}
      </div>
    </div>
  )
}
