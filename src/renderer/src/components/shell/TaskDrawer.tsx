import { useEffect } from 'react'
import {
  AlertCircle,
  Ban,
  CheckCircle2,
  FolderOpen,
  Loader2,
  Trash2,
  X
} from 'lucide-react'
import { useWorkbenchStore } from '@renderer/stores/workbench-store'
import {
  formatBytes,
  formatSavedDelta,
  formatTimeAgo,
  getOpenFolderLabel,
  getRevealFileLabel
} from '@renderer/utils/format'

export function TaskDrawer() {
  const open = useWorkbenchStore((s) => s.taskDrawerOpen)
  const setOpen = useWorkbenchStore((s) => s.setTaskDrawerOpen)
  const platform = useWorkbenchStore((s) => s.appInfo?.platform)
  const tasks = useWorkbenchStore((s) => s.tasks)
  const cancelTask = useWorkbenchStore((s) => s.cancelTask)
  const clearFinishedTasks = useWorkbenchStore((s) => s.clearFinishedTasks)

  useEffect(() => {
    if (!open) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || useWorkbenchStore.getState().commandPaletteOpen) return
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopImmediatePropagation()
        setOpen(false)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, setOpen])

  if (!open) return null

  const hasFinished = tasks.some(
    (t) => t.status === 'completed' || t.status === 'failed' || t.status === 'cancelled'
  )

  return (
    <div
      className="fixed inset-0 z-40 flex justify-end bg-slate-950/40 backdrop-blur-xs"
      onClick={() => setOpen(false)}
    >
      <div
        className="flex h-full w-full max-w-md flex-col border-l border-slate-200 bg-white shadow-2xl dark:border-slate-800 dark:bg-slate-950"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4 dark:border-slate-800">
          <div>
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              后台任务队列
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              切换工具不会中断正在运行的任务
            </p>
          </div>
          <div className="flex items-center gap-2">
            {hasFinished && (
              <button
                type="button"
                onClick={() => void clearFinishedTasks()}
                className="flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-medium text-slate-500 transition hover:bg-slate-100 hover:text-slate-800 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-200"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>清理已结束</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="flex-1 space-y-3 overflow-y-auto p-4">
          {tasks.length === 0 ? (
            <div className="flex h-52 flex-col items-center justify-center text-center text-sm text-slate-400">
              <p>当前没有任务记录</p>
              <p className="mt-1 text-xs text-slate-400/80">
                执行图片、PDF 或音频处理后会在这里实时显示
              </p>
            </div>
          ) : (
            tasks.map((task) => {
              const delta =
                !task.artifact?.skipped &&
                task.artifact?.inputSize &&
                task.artifact?.outputSize !== undefined
                  ? formatSavedDelta(task.artifact.inputSize, task.artifact.outputSize)
                  : null

              return (
                <div
                  key={task.id}
                  className="rounded-xl border border-slate-200/80 bg-slate-50/70 p-3.5 dark:border-slate-800 dark:bg-slate-900/70"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        {task.status === 'running' || task.status === 'queued' ? (
                          <Loader2 className="h-4 w-4 shrink-0 animate-spin text-indigo-500" />
                        ) : task.status === 'completed' ? (
                          task.artifact?.skipped ? (
                            <Ban className="h-4 w-4 shrink-0 text-amber-500" />
                          ) : (
                            <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-500" />
                          )
                        ) : task.status === 'cancelled' ? (
                          <Ban className="h-4 w-4 shrink-0 text-amber-500" />
                        ) : (
                          <AlertCircle className="h-4 w-4 shrink-0 text-rose-500" />
                        )}
                        <p className="truncate text-sm font-medium text-slate-900 dark:text-slate-100">
                          {task.title}
                        </p>
                      </div>
                      <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                        {task.error ? task.error : task.progress.message ?? task.status}
                        {task.finishedAt ? ` · ${formatTimeAgo(task.finishedAt)}` : ''}
                      </p>
                    </div>

                    {(task.status === 'running' || task.status === 'queued') && (
                      <button
                        type="button"
                        onClick={() => void cancelTask(task.id)}
                        className="shrink-0 rounded-md border border-slate-200 px-2 py-1 text-xs font-medium text-slate-600 transition hover:border-rose-300 hover:bg-rose-50 hover:text-rose-600 dark:border-slate-700 dark:text-slate-300 dark:hover:border-rose-800 dark:hover:bg-rose-950/50 dark:hover:text-rose-400"
                      >
                        取消
                      </button>
                    )}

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
                          className="flex shrink-0 items-center gap-1 rounded-md border border-emerald-300/80 bg-emerald-50 px-2 py-1 text-xs font-medium text-emerald-700 transition hover:bg-emerald-100 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300"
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

                  {(task.status === 'running' || task.status === 'queued') && (
                    <div className="mt-2.5 h-1.5 overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800">
                      <div
                        className="h-full rounded-full bg-indigo-600 transition-all duration-150"
                        style={{ width: `${Math.max(4, task.progress.percent)}%` }}
                      />
                    </div>
                  )}

                  {task.status === 'completed' &&
                    !task.artifact?.skipped &&
                    task.artifact?.outputSize !== undefined && (
                    <div className="mt-2 flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                      <span>
                        {formatBytes(task.artifact.inputSize)} →{' '}
                        <strong className="font-semibold text-slate-700 dark:text-slate-200">
                          {formatBytes(task.artifact.outputSize)}
                        </strong>
                      </span>
                      {delta && (
                        <span
                          className={`rounded px-1.5 py-0.5 text-[11px] font-medium ${
                            delta.positive
                              ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                              : 'bg-amber-500/15 text-amber-600 dark:text-amber-400'
                          }`}
                        >
                          {delta.label}
                        </span>
                      )}
                    </div>
                  )}
                </div>
              )
            })
          )}
        </div>
      </div>
    </div>
  )
}
