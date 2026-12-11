import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  FileImage,
  FolderOpen,
  Loader2,
  Lock,
  Play,
  Plus,
  StopCircle,
  X
} from 'lucide-react'
import type { DroppedFileInfo, TaskRecord } from '@shared/core/task-types'
import {
  PDF_ACCEPT_EXTENSIONS,
  PdfToImageOptionsSchema,
  type PdfImageFormat,
  type PdfOutputOrg,
  type PdfToImageOptions
} from '@shared/tools/pdf-to-image/manifest'
import { parsePageRange } from '@shared/tools/pdf-to-image/page-range'
import { ConfirmClearButton } from '@renderer/components/workbench/ConfirmClearButton'
import { FileDropZone } from '@renderer/components/workbench/FileDropZone'
import { OutputStrategyBar } from '@renderer/components/workbench/OutputStrategyBar'
import { UndoClearBanner } from '@renderer/components/workbench/UndoClearBanner'
import { WorkbenchActionFooter } from '@renderer/components/workbench/WorkbenchActionFooter'
import { useWorkbenchStore } from '@renderer/stores/workbench-store'
import { formatBytes, getOpenFolderLabel } from '@renderer/utils/format'
import {
  PdfPasswordRequiredError,
  exportPdfToImages,
  inspectPdfDocument,
  type PdfInspectResult
} from './pdf-client'

interface PdfQueueItem {
  id: string
  path: string
  name: string
  size: number
  inspectStatus: 'loading' | 'ready' | 'needs-password' | 'error'
  inspect?: PdfInspectResult
  inspectError?: string
  password: string
  passwordDraft: string
  lastTaskId?: string
  lastOutputDir?: string
}

function createInitialPdfOptions(
  saved: Record<string, unknown> | undefined,
  defaults: {
    outputMode: PdfToImageOptions['outputMode']
    customOutputDir: string
    conflictPolicy: PdfToImageOptions['conflictPolicy']
  }
): PdfToImageOptions {
  const parsed = PdfToImageOptionsSchema.safeParse({
    outputMode: defaults.outputMode,
    customOutputDir: defaults.customOutputDir,
    conflictPolicy: defaults.conflictPolicy,
    ...(saved ?? {})
  })
  return parsed.success ? parsed.data : PdfToImageOptionsSchema.parse({})
}

function formatPhysicalMm(widthPt: number, heightPt: number): string {
  const mmW = Math.round((widthPt / 72) * 25.4)
  const mmH = Math.round((heightPt / 72) * 25.4)
  return `${mmW} × ${mmH} mm`
}

const DPI_PRESETS = [72, 150, 300] as const

export function PdfToImageTool() {
  const settings = useWorkbenchStore((s) => s.settings)
  const tasks = useWorkbenchStore((s) => s.tasks)
  const platform = useWorkbenchStore((s) => s.appInfo?.platform)
  const commandPaletteOpen = useWorkbenchStore((s) => s.commandPaletteOpen)
  const taskDrawerOpen = useWorkbenchStore((s) => s.taskDrawerOpen)
  const isActiveTool = useWorkbenchStore(
    (s) => s.activeView === 'tool' && s.activeToolId === 'pdf-to-image'
  )
  const pendingCount = useWorkbenchStore(
    (s) => s.pendingToolFiles['pdf-to-image']?.length ?? 0
  )
  const consumePendingFiles = useWorkbenchStore((s) => s.consumePendingFiles)
  const saveToolOptions = useWorkbenchStore((s) => s.saveToolOptions)
  const cancelTask = useWorkbenchStore((s) => s.cancelTask)

  const [options, setOptions] = useState<PdfToImageOptions>(() =>
    createInitialPdfOptions(settings.toolOptions['pdf-to-image'], {
      outputMode: settings.defaultOutputMode,
      customOutputDir: settings.defaultOutputDir,
      conflictPolicy: settings.defaultConflictPolicy
    })
  )

  const [items, setItems] = useState<PdfQueueItem[]>([])
  const itemsRef = useRef<PdfQueueItem[]>([])
  itemsRef.current = items
  const [exporting, setExporting] = useState(false)
  const [activeTaskId, setActiveTaskId] = useState<string | null>(null)
  const [bannerError, setBannerError] = useState<string | null>(null)
  const [customDpiOpen, setCustomDpiOpen] = useState(
    () => !(DPI_PRESETS as readonly number[]).includes(options.dpi)
  )
  const [dpiDraft, setDpiDraft] = useState(() => String(options.dpi))
  const [moreSettingsOpen, setMoreSettingsOpen] = useState(false)
  const [clearedSnapshot, setClearedSnapshot] = useState<PdfQueueItem[] | null>(null)
  const clearUndoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const exportAbortRef = useRef<AbortController | null>(null)

  useEffect(() => {
    setDpiDraft(String(options.dpi))
  }, [options.dpi])

  const openFolderLabel = getOpenFolderLabel(platform)

  const dismissUndoBanner = useCallback(() => {
    if (clearUndoTimerRef.current) {
      clearTimeout(clearUndoTimerRef.current)
      clearUndoTimerRef.current = null
    }
    setClearedSnapshot(null)
  }, [])

  useEffect(() => {
    return () => {
      if (clearUndoTimerRef.current) clearTimeout(clearUndoTimerRef.current)
    }
  }, [])

  const updateOptions = useCallback(
    (patch: Partial<PdfToImageOptions>) => {
      setOptions((prev) => {
        const next = { ...prev, ...patch }
        void saveToolOptions('pdf-to-image', next)
        return next
      })
    },
    [saveToolOptions]
  )

  const runInspect = useCallback(async (itemId: string, filePath: string, password?: string) => {
    setItems((prev) =>
      prev.map((item) =>
        item.id === itemId
          ? { ...item, inspectStatus: 'loading', inspectError: undefined }
          : item
      )
    )
    try {
      const inspect = await inspectPdfDocument(filePath, password)
      setItems((prev) =>
        prev.map((item) =>
          item.id === itemId
            ? {
                ...item,
                inspectStatus: 'ready',
                inspect,
                inspectError: undefined,
                password: password ?? ''
              }
            : item
        )
      )
    } catch (err) {
      if (err instanceof PdfPasswordRequiredError) {
        setItems((prev) =>
          prev.map((item) =>
            item.id === itemId
              ? {
                  ...item,
                  inspectStatus: 'needs-password',
                  inspectError: err.incorrectPassword ? err.message : undefined
                }
              : item
          )
        )
        return
      }
      setItems((prev) =>
        prev.map((item) =>
          item.id === itemId
            ? {
                ...item,
                inspectStatus: 'error',
                inspectError: err instanceof Error ? err.message : 'PDF 解析失败'
              }
            : item
        )
      )
    }
  }, [])

  const addFiles = useCallback(
    (files: DroppedFileInfo[]) => {
      if (files.length === 0) return
      setBannerError(null)

      const currentItems = itemsRef.current
      const existingPaths = new Set(currentItems.map((i) => i.path))
      const newlyAdded: PdfQueueItem[] = []
      for (const file of files) {
        if (existingPaths.has(file.path)) continue
        existingPaths.add(file.path)
        newlyAdded.push({
          id: `${file.path}::${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          path: file.path,
          name: file.name,
          size: file.size,
          inspectStatus: 'loading',
          password: '',
          passwordDraft: ''
        })
      }

      if (newlyAdded.length === 0) return

      dismissUndoBanner()
      setItems((prev) => {
        const seen = new Set(prev.map((i) => i.path))
        const deduped = newlyAdded.filter((n) => !seen.has(n.path))
        return deduped.length > 0 ? [...prev, ...deduped] : prev
      })

      for (const item of newlyAdded) {
        void runInspect(item.id, item.path)
      }
    },
    [runInspect, dismissUndoBanner]
  )

  useEffect(() => {
    if (pendingCount === 0) return
    const pending = consumePendingFiles('pdf-to-image')
    if (pending.length > 0) {
      addFiles(pending)
    }
  }, [pendingCount, consumePendingFiles, addFiles])

  const taskMap = useMemo(() => {
    const map = new Map<string, TaskRecord>()
    for (const t of tasks) map.set(t.id, t)
    return map
  }, [tasks])

  const readyItems = items.filter((i) => i.inspectStatus === 'ready' && i.inspect)
  const hasUnlockedPassword = items.some((i) => i.password.length > 0)
  const completedSummary = useMemo(() => {
    let count = 0
    let latestDir = ''
    let latestTime = -1
    for (const item of items) {
      const t = item.lastTaskId ? taskMap.get(item.lastTaskId) : undefined
      const dir = t?.outputDir ?? item.lastOutputDir
      if (t?.status === 'completed' && !t.artifact?.skipped && dir) {
        count += 1
        const ts = t.finishedAt ?? t.createdAt ?? 0
        if (ts >= latestTime) {
          latestTime = ts
          latestDir = dir
        }
      }
    }
    return count > 0 && latestDir
      ? {
          count,
          revealPath: latestDir,
          openAsFolder: true,
          label: count === 1 ? 'PDF 导出已完成' : `已完成 ${count} 份 PDF`
        }
      : null
  }, [items, taskMap])

  const allPdfCompleted =
    readyItems.length > 0 &&
    !exporting &&
    completedSummary !== null &&
    completedSummary.count === readyItems.length

  const moreSettingsBadges = useMemo(() => {
    const badges: Array<{ label: string; warn?: boolean }> = []
    if (options.outputOrg === 'flat') badges.push({ label: '平铺输出' })
    if (options.conflictPolicy === 'overwrite') badges.push({ label: '重名覆盖', warn: true })
    if (options.conflictPolicy === 'skip') badges.push({ label: '跳过重名' })
    return badges
  }, [options.outputOrg, options.conflictPolicy])

  const handleClearQueue = () => {
    if (items.length === 0) return
    const snapshot = [...items]
    setItems([])
    setBannerError(null)
    setClearedSnapshot(snapshot)
    if (clearUndoTimerRef.current) clearTimeout(clearUndoTimerRef.current)
    clearUndoTimerRef.current = setTimeout(() => {
      setClearedSnapshot(null)
      clearUndoTimerRef.current = null
    }, 6000)
  }

  const handleUndoClear = () => {
    if (!clearedSnapshot) return
    const restored = clearedSnapshot
    setItems(restored)
    dismissUndoBanner()
    for (const item of restored) {
      if (item.inspectStatus === 'loading') {
        void runInspect(item.id, item.path, item.password || undefined)
      }
    }
  }

  const rangeValidationError = useMemo(() => {
    if (options.pageRangeMode !== 'custom' || readyItems.length === 0) return null
    for (const item of readyItems) {
      const parsed = parsePageRange(options.pageRange, item.inspect!.numPages)
      if (parsed.error) {
        return `${item.name}：${parsed.error}`
      }
    }
    return null
  }, [options.pageRangeMode, options.pageRange, readyItems])

  const handleStartExport = async () => {
    if (readyItems.length === 0 || exporting) return
    if (rangeValidationError) {
      setBannerError(rangeValidationError)
      return
    }

    setBannerError(null)
    setExporting(true)
    const controller = new AbortController()
    exportAbortRef.current = controller

    try {
      for (const item of readyItems) {
        if (controller.signal.aborted) break

        const totalDocPages = item.inspect!.numPages
        const pages =
          options.pageRangeMode === 'custom'
            ? parsePageRange(options.pageRange, totalDocPages).pages
            : Array.from({ length: totalDocPages }, (_, idx) => idx + 1)

        if (pages.length === 0) continue

        const result = await exportPdfToImages({
          filePath: item.path,
          title: `PDF 转图片 · ${item.name}`,
          password: item.password || undefined,
          pages,
          totalDocPages,
          options,
          signal: controller.signal,
          onTaskStarted: (taskId, outputDir) => {
            setActiveTaskId(taskId)
            setItems((prev) =>
              prev.map((entry) =>
                entry.id === item.id
                  ? { ...entry, lastTaskId: taskId, lastOutputDir: outputDir }
                  : entry
              )
            )
          }
        })

        setActiveTaskId(null)
        if (controller.signal.aborted || result.status === 'cancelled') {
          break
        }
      }
    } catch (err) {
      if (!controller.signal.aborted) {
        setBannerError(err instanceof Error ? err.message : String(err))
      }
    } finally {
      exportAbortRef.current = null
      setActiveTaskId(null)
      setExporting(false)
    }
  }

  const handleAddMore = async () => {
    const picked = await window.workbench.openFilesDialog({
      title: '选择 PDF 文件',
      extensions: PDF_ACCEPT_EXTENSIONS,
      multiple: true
    })
    addFiles(picked)
  }

  const startExportRef = useRef(handleStartExport)
  startExportRef.current = handleStartExport

  useEffect(() => {
    if (!isActiveTool) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        (e.metaKey || e.ctrlKey) &&
        e.key === 'Enter' &&
        !commandPaletteOpen &&
        !taskDrawerOpen &&
        !exporting &&
        readyItems.length > 0 &&
        !rangeValidationError
      ) {
        e.preventDefault()
        void startExportRef.current()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [
    isActiveTool,
    commandPaletteOpen,
    taskDrawerOpen,
    exporting,
    readyItems.length,
    rangeValidationError
  ])

  const commitDpiDraft = () => {
    const raw = dpiDraft.trim()
    const val = Number(raw)
    if (raw !== '' && Number.isFinite(val)) {
      const clamped = Math.max(36, Math.min(600, Math.round(val)))
      updateOptions({ dpi: clamped })
      setDpiDraft(String(clamped))
    } else {
      setDpiDraft(String(options.dpi))
    }
  }

  return (
    <div className="flex h-full flex-col overflow-hidden">
      {/* Sub-header */}
      <div className="flex items-center justify-between border-b border-slate-200/80 bg-white/70 px-5 py-2.5 dark:border-slate-800/80 dark:bg-slate-950/60">
        <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
          <FileImage className="h-4 w-4 text-indigo-500" />
          <span>离线高清渲染 · 内置中文字体 CMap 与真实 DPI 元数据写入</span>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void handleAddMore()}
            disabled={exporting}
            className="flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition hover:border-indigo-300 hover:text-indigo-600 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>添加 PDF</span>
          </button>
          <ConfirmClearButton
            count={items.length}
            requireConfirm={items.length >= 2 || hasUnlockedPassword}
            disabled={exporting}
            onConfirm={handleClearQueue}
          />
        </div>
      </div>

      {/* Main split */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Left PDF queue */}
        <div className="flex min-w-0 flex-1 flex-col overflow-hidden p-5">
          {clearedSnapshot && (
            <UndoClearBanner
              message={`已清空 ${clearedSnapshot.length} 份 PDF`}
              onUndo={handleUndoClear}
              onDismiss={dismissUndoBanner}
            />
          )}

          {bannerError && (
            <div className="mb-3 flex items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-300">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>{bannerError}</span>
            </div>
          )}

          {items.length === 0 ? (
            <div className="flex flex-1 items-center justify-center">
              <div className="w-full max-w-xl">
                <FileDropZone
                  title="拖入 PDF 文档或文件夹，或点击选择"
                  subtitle="支持批量导入多份 PDF · 支持含中文与扫描件的离线高清渲染"
                  acceptExtensions={PDF_ACCEPT_EXTENSIONS}
                  onFilesAdded={addFiles}
                />
              </div>
            </div>
          ) : (
            <div className="flex min-h-0 flex-1 flex-col gap-3">
              {!exporting && (
                <FileDropZone
                  compact
                  title="继续拖入更多 PDF 文档"
                  subtitle="按顺序逐份逐页流式导出，控制内存占用不卡顿"
                  acceptExtensions={PDF_ACCEPT_EXTENSIONS}
                  onFilesAdded={addFiles}
                />
              )}

              <div className="min-h-0 flex-1 space-y-3 overflow-y-auto pr-1">
                {items.map((item) => {
                  const task = item.lastTaskId ? taskMap.get(item.lastTaskId) : undefined
                  const expectedPages =
                    item.inspect && options.pageRangeMode === 'custom'
                      ? parsePageRange(options.pageRange, item.inspect.numPages)
                      : null

                  return (
                    <div
                      key={item.id}
                      className="rounded-2xl border border-slate-200/80 bg-white p-4 shadow-xs dark:border-slate-800 dark:bg-slate-900/60"
                    >
                      <div className="flex gap-4">
                        {/* Thumbnail */}
                        <div className="flex h-24 w-18 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-slate-200 bg-slate-100 dark:border-slate-700 dark:bg-slate-800">
                          {item.inspectStatus === 'loading' ? (
                            <Loader2 className="h-5 w-5 animate-spin text-indigo-500" />
                          ) : item.inspectStatus === 'needs-password' ? (
                            <Lock className="h-5 w-5 text-amber-500" />
                          ) : item.inspect?.thumbnailDataUrl ? (
                            <img
                              src={item.inspect.thumbnailDataUrl}
                              alt={item.name}
                              className="h-full w-full object-contain bg-white"
                            />
                          ) : (
                            <AlertCircle className="h-5 w-5 text-rose-500" />
                          )}
                        </div>

                        {/* Metadata & status */}
                        <div className="min-w-0 flex-1">
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <p className="truncate text-sm font-semibold text-slate-900 dark:text-slate-100">
                                {item.name}
                              </p>
                              <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                                <span>{formatBytes(item.size)}</span>
                                {item.inspect && (
                                  <>
                                    <span>·</span>
                                    <span className="font-medium text-slate-700 dark:text-slate-200">
                                      共 {item.inspect.numPages} 页
                                    </span>
                                    <span>·</span>
                                    <span>
                                      {formatPhysicalMm(
                                        item.inspect.pageWidthPt,
                                        item.inspect.pageHeightPt
                                      )}
                                    </span>
                                    {expectedPages && !expectedPages.error && (
                                      <span className="rounded bg-indigo-500/10 px-1.5 py-0.5 text-[11px] font-medium text-indigo-600 dark:text-indigo-400">
                                        将导出 {expectedPages.pages.length} 页
                                      </span>
                                    )}
                                    {!task && (
                                      <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-500 dark:bg-slate-800 dark:text-slate-400">
                                        待导出
                                      </span>
                                    )}
                                  </>
                                )}
                              </div>
                            </div>

                            <div className="flex shrink-0 items-center gap-1.5">
                              {task?.status === 'completed' &&
                                !task.artifact?.skipped &&
                                (task.outputDir || item.lastOutputDir) && (
                                  <>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        void window.workbench.openPath(
                                          task.outputDir ?? item.lastOutputDir ?? ''
                                        )
                                      }
                                      className="inline-flex items-center gap-1 rounded-lg border border-emerald-300/80 bg-emerald-50 px-2.5 py-1 text-[11px] font-semibold text-emerald-700 transition hover:bg-emerald-100 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300"
                                    >
                                      <FolderOpen className="h-3.5 w-3.5" />
                                      <span>{openFolderLabel}</span>
                                    </button>
                                    {!exporting && (
                                      <span className="h-4 w-px bg-slate-200 dark:bg-slate-800" />
                                    )}
                                  </>
                                )}

                              {!exporting && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setItems((prev) => prev.filter((e) => e.id !== item.id))
                                  }
                                  title="移除"
                                  className="rounded-lg p-1.5 text-slate-400 transition hover:bg-rose-50 hover:text-rose-500 dark:hover:bg-rose-950/40"
                                >
                                  <X className="h-4 w-4" />
                                </button>
                              )}
                            </div>
                          </div>

                          {/* Password prompt for encrypted PDFs */}
                          {item.inspectStatus === 'needs-password' && (
                            <div className="mt-3 space-y-1.5 rounded-xl border border-amber-200 bg-amber-50/70 p-2.5 dark:border-amber-900/60 dark:bg-amber-950/30">
                              <p className="text-xs font-medium text-amber-800 dark:text-amber-200">
                                {item.inspectError ?? '此 PDF 需要打开密码才能读取和导出'}
                              </p>
                              <div className="flex items-center gap-2">
                                <input
                                  type="password"
                                  value={item.passwordDraft}
                                  onChange={(e) =>
                                    setItems((prev) =>
                                      prev.map((entry) =>
                                        entry.id === item.id
                                          ? { ...entry, passwordDraft: e.target.value }
                                          : entry
                                      )
                                    )
                                  }
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter') {
                                      void runInspect(item.id, item.path, item.passwordDraft)
                                    }
                                  }}
                                  placeholder="输入 PDF 打开密码"
                                  className="flex-1 rounded-lg border border-amber-300 bg-white px-2.5 py-1 text-xs text-slate-800 outline-none dark:border-amber-800 dark:bg-slate-950 dark:text-slate-200"
                                />
                                <button
                                  type="button"
                                  onClick={() =>
                                    void runInspect(item.id, item.path, item.passwordDraft)
                                  }
                                  className="rounded-lg bg-amber-600 px-3 py-1 text-xs font-medium text-white hover:bg-amber-500"
                                >
                                  解锁
                                </button>
                              </div>
                            </div>
                          )}

                          {item.inspectStatus === 'error' && (
                            <p className="mt-2 text-xs text-rose-500">{item.inspectError}</p>
                          )}

                          {/* Live task progress */}
                          {task && (
                            <div className="mt-3 space-y-1.5">
                              <div className="flex items-center justify-between text-xs">
                                <span
                                  className={`flex items-center gap-1.5 font-medium ${
                                    task.status === 'completed'
                                      ? task.artifact?.skipped
                                        ? 'text-amber-600 dark:text-amber-400'
                                        : 'text-emerald-600 dark:text-emerald-400'
                                      : task.status === 'failed'
                                        ? 'text-rose-500'
                                        : task.status === 'cancelled'
                                          ? 'text-amber-500'
                                          : 'text-indigo-600 dark:text-indigo-400'
                                  }`}
                                >
                                  {task.status === 'running' && (
                                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                  )}
                                  {task.status === 'completed' && !task.artifact?.skipped && (
                                    <CheckCircle2 className="h-3.5 w-3.5" />
                                  )}
                                  <span>{task.error ?? task.progress.message ?? task.status}</span>
                                </span>
                                {task.status === 'running' && (
                                  <span className="font-mono text-slate-500">
                                    {task.progress.percent}%
                                  </span>
                                )}
                              </div>

                              {task.status === 'running' && (
                                <div className="h-1.5 overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800">
                                  <div
                                    className="h-full rounded-full bg-indigo-600 transition-all duration-150"
                                    style={{ width: `${Math.max(3, task.progress.percent)}%` }}
                                  />
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                  )
                })}
              </div>
            </div>
          )}
        </div>

        {/* Right parameter sidebar */}
        <aside className="flex w-80 shrink-0 flex-col border-l border-slate-200/80 bg-white dark:border-slate-800/80 dark:bg-slate-950/80">
          <div className="flex-1 space-y-4 overflow-y-auto p-4">
            <div className="space-y-3 rounded-xl border border-slate-200/80 bg-slate-50/70 p-3.5 dark:border-slate-800 dark:bg-slate-900/60">
              <div className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                渲染与导出参数
              </div>

              {/* Format */}
              <label className="block space-y-1">
                <span className="block text-[11px] text-slate-500 dark:text-slate-400">
                  图片格式
                </span>
                <select
                  value={options.format}
                  onChange={(e) =>
                    updateOptions({ format: e.target.value as PdfImageFormat })
                  }
                  className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-800 outline-none focus:border-indigo-400 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
                >
                  <option value="png">PNG（文字/图表最清晰，推荐）</option>
                  <option value="jpeg">JPG / MozJPEG（体积小）</option>
                  <option value="webp">WebP（高压缩比）</option>
                </select>
              </label>

              {options.format !== 'png' && (
                <div className="space-y-1">
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="text-slate-500 dark:text-slate-400">图像质量</span>
                    <span className="font-mono font-semibold text-indigo-600 dark:text-indigo-400">
                      {options.quality}
                    </span>
                  </div>
                  <input
                    type="range"
                    min={40}
                    max={100}
                    value={options.quality}
                    onChange={(e) => updateOptions({ quality: Number(e.target.value) })}
                    className="w-full accent-indigo-600"
                  />
                </div>
              )}

              {/* DPI presets — numeric input only shown when Custom DPI is active */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="text-slate-500 dark:text-slate-400">清晰度（DPI）</span>
                  <span className="font-mono font-semibold text-indigo-600 dark:text-indigo-400">
                    {options.dpi} DPI
                  </span>
                </div>
                <div className="grid grid-cols-4 gap-1.5">
                  {(
                    [
                      [72, '72 网页'],
                      [150, '150 日常'],
                      [300, '300 高清']
                    ] as Array<[number, string]>
                  ).map(([dpi, label]) => (
                    <button
                      key={dpi}
                      type="button"
                      onClick={() => {
                        setCustomDpiOpen(false)
                        updateOptions({ dpi })
                      }}
                      className={`rounded-lg border py-1.5 text-[11px] font-medium transition ${
                        !customDpiOpen && options.dpi === dpi
                          ? 'border-indigo-500 bg-indigo-600 text-white'
                          : 'border-slate-200 bg-white text-slate-600 hover:border-indigo-300 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-300'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={() => setCustomDpiOpen(true)}
                    className={`rounded-lg border py-1.5 text-[11px] font-medium transition ${
                      customDpiOpen
                        ? 'border-indigo-500 bg-indigo-600 text-white'
                        : 'border-slate-200 bg-white text-slate-600 hover:border-indigo-300 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-300'
                    }`}
                  >
                    自定义
                  </button>
                </div>
                {customDpiOpen && (
                  <input
                    type="number"
                    min={36}
                    max={600}
                    value={dpiDraft}
                    onChange={(e) => {
                      const raw = e.target.value
                      setDpiDraft(raw)
                      const val = Number(raw)
                      if (raw.trim() !== '' && Number.isInteger(val) && val >= 36 && val <= 600) {
                        updateOptions({ dpi: val })
                      }
                    }}
                    onBlur={commitDpiDraft}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        commitDpiDraft()
                      }
                    }}
                    placeholder="36 - 600 DPI"
                    className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1 font-mono text-xs text-slate-800 outline-none focus:border-indigo-400 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
                  />
                )}
              </div>

              {/* Page range */}
              <div className="space-y-1.5 border-t border-slate-200/70 pt-3 dark:border-slate-800">
                <span className="block text-[11px] text-slate-500 dark:text-slate-400">
                  导出页码范围
                </span>
                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    onClick={() => updateOptions({ pageRangeMode: 'all' })}
                    className={`rounded-lg border py-1.5 text-xs font-medium transition ${
                      options.pageRangeMode === 'all'
                        ? 'border-indigo-500 bg-indigo-600 text-white'
                        : 'border-slate-200 bg-white text-slate-600 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-300'
                    }`}
                  >
                    全部页面
                  </button>
                  <button
                    type="button"
                    onClick={() => updateOptions({ pageRangeMode: 'custom' })}
                    className={`rounded-lg border py-1.5 text-xs font-medium transition ${
                      options.pageRangeMode === 'custom'
                        ? 'border-indigo-500 bg-indigo-600 text-white'
                        : 'border-slate-200 bg-white text-slate-600 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-300'
                    }`}
                  >
                    自定义页码
                  </button>
                </div>

                {options.pageRangeMode === 'custom' && (
                  <div className="space-y-1">
                    <input
                      value={options.pageRange}
                      onChange={(e) => updateOptions({ pageRange: e.target.value })}
                      placeholder="例如：1-3, 5, 8-12"
                      className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-800 outline-none focus:border-indigo-400 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
                    />
                    {rangeValidationError && (
                      <p className="text-[11px] text-rose-500">{rangeValidationError}</p>
                    )}
                  </div>
                )}
              </div>
            </div>

            {/* Progressive disclosure: output folder org & conflict policy */}
            <div className="rounded-xl border border-slate-200/80 bg-slate-50/70 dark:border-slate-800 dark:bg-slate-900/60">
              <button
                type="button"
                onClick={() => setMoreSettingsOpen((o) => !o)}
                className="flex w-full items-center justify-between gap-2 px-3.5 py-2.5 text-left"
              >
                <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                  <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                    更多设置
                  </span>
                  {moreSettingsBadges.length === 0 ? (
                    <span className="text-[11px] text-slate-400">目录结构 · 重名处理</span>
                  ) : (
                    moreSettingsBadges.map((badge) => (
                      <span
                        key={badge.label}
                        className={`rounded-md px-1.5 py-0.5 text-[10px] font-medium ${
                          badge.warn
                            ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                            : 'bg-indigo-500/10 text-indigo-600 dark:text-indigo-300'
                        }`}
                      >
                        {badge.label}
                      </span>
                    ))
                  )}
                </div>
                {moreSettingsOpen ? (
                  <ChevronUp className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                ) : (
                  <ChevronDown className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                )}
              </button>

              {moreSettingsOpen && (
                <div className="space-y-3 border-t border-slate-200/70 px-3.5 py-3 dark:border-slate-800">
                  <label className="block space-y-1">
                    <span className="block text-[11px] text-slate-500 dark:text-slate-400">
                      文件组织方式
                    </span>
                    <select
                      value={options.outputOrg}
                      onChange={(e) =>
                        updateOptions({ outputOrg: e.target.value as PdfOutputOrg })
                      }
                      className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-800 outline-none focus:border-indigo-400 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
                    >
                      <option value="subfolder">每份 PDF 自动建同名子文件夹（推荐）</option>
                      <option value="flat">直接平铺输出到目标目录</option>
                    </select>
                  </label>

                  <div className="border-t border-slate-200/70 pt-2.5 dark:border-slate-800">
                    <OutputStrategyBar
                      hideLocation
                      embedded
                      outputMode={options.outputMode}
                      customOutputDir={options.customOutputDir}
                      conflictPolicy={options.conflictPolicy}
                      onChange={(patch) => updateOptions(patch)}
                    />
                  </div>
                </div>
              )}
            </div>
          </div>

          <WorkbenchActionFooter
            outputMode={options.outputMode}
            customOutputDir={options.customOutputDir}
            onOutputChange={(patch) => updateOptions(patch)}
            completedSummary={completedSummary}
          >
            {exporting ? (
              <button
                type="button"
                onClick={() => {
                  exportAbortRef.current?.abort()
                  if (activeTaskId) void cancelTask(activeTaskId)
                }}
                className="flex w-full items-center justify-center gap-2 rounded-xl bg-rose-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-rose-500"
              >
                <StopCircle className="h-4 w-4" />
                <span>取消导出</span>
              </button>
            ) : (
              <button
                type="button"
                disabled={readyItems.length === 0 || Boolean(rangeValidationError)}
                onClick={() => void handleStartExport()}
                className="flex w-full items-center justify-center gap-2 rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Play className="h-4 w-4" />
                <span>
                  {readyItems.length === 0
                    ? '请先添加 PDF 文件'
                    : readyItems.length === 1
                      ? allPdfCompleted
                        ? '重新导出图片'
                        : '开始导出图片'
                      : allPdfCompleted
                        ? `重新批量导出 (${readyItems.length} 份)`
                        : `开始批量导出 (${readyItems.length} 份)`}
                </span>
              </button>
            )}
          </WorkbenchActionFooter>
        </aside>
      </div>
    </div>
  )
}
