import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Crop,
  Eye,
  FolderOpen,
  Layers,
  Loader2,
  Play,
  Plus,
  X
} from 'lucide-react'
import type { DroppedFileInfo, TaskRecord } from '@shared/core/task-types'
import {
  IMAGE_ACCEPT_EXTENSIONS,
  ImageProcessOptionsSchema,
  type ImageOutputFormat,
  type ImageProbeResult,
  type ImageProcessOptions,
  type ImageTransform
} from '@shared/tools/image-process/manifest'
import { ConfirmClearButton } from '@renderer/components/workbench/ConfirmClearButton'
import { FileDropZone } from '@renderer/components/workbench/FileDropZone'
import { OutputStrategyBar } from '@renderer/components/workbench/OutputStrategyBar'
import { UndoClearBanner } from '@renderer/components/workbench/UndoClearBanner'
import { WorkbenchActionFooter } from '@renderer/components/workbench/WorkbenchActionFooter'
import { useWorkbenchStore } from '@renderer/stores/workbench-store'
import {
  formatBytes,
  formatSavedDelta,
  getRevealFileLabel
} from '@renderer/utils/format'
import { InteractiveCropCanvas } from './InteractiveCropCanvas'

interface ImageQueueItem {
  id: string
  path: string
  name: string
  size: number
  probe?: ImageProbeResult
  lastTaskId?: string
  transform: ImageTransform
}

const DEFAULT_TRANSFORM: ImageTransform = {
  rotateDegrees: 0,
  flipHorizontal: false,
  flipVertical: false,
  crop: null
}

function createInitialOptions(
  saved: Record<string, unknown> | undefined,
  defaults: {
    outputMode: ImageProcessOptions['outputMode']
    customOutputDir: string
    conflictPolicy: ImageProcessOptions['conflictPolicy']
  }
): ImageProcessOptions {
  const parsed = ImageProcessOptionsSchema.safeParse({
    outputMode: defaults.outputMode,
    customOutputDir: defaults.customOutputDir,
    conflictPolicy: defaults.conflictPolicy,
    ...(saved ?? {})
  })
  return parsed.success ? parsed.data : ImageProcessOptionsSchema.parse({})
}

export function ImageProcessTool() {
  const settings = useWorkbenchStore((s) => s.settings)
  const tasks = useWorkbenchStore((s) => s.tasks)
  const platform = useWorkbenchStore((s) => s.appInfo?.platform)
  const commandPaletteOpen = useWorkbenchStore((s) => s.commandPaletteOpen)
  const taskDrawerOpen = useWorkbenchStore((s) => s.taskDrawerOpen)
  const isActiveTool = useWorkbenchStore(
    (s) => s.activeView === 'tool' && s.activeToolId === 'image-process'
  )
  const pendingCount = useWorkbenchStore(
    (s) => s.pendingToolFiles['image-process']?.length ?? 0
  )
  const consumePendingFiles = useWorkbenchStore((s) => s.consumePendingFiles)
  const saveToolOptions = useWorkbenchStore((s) => s.saveToolOptions)

  const [options, setOptions] = useState<ImageProcessOptions>(() =>
    createInitialOptions(settings.toolOptions['image-process'], {
      outputMode: settings.defaultOutputMode,
      customOutputDir: settings.defaultOutputDir,
      conflictPolicy: settings.defaultConflictPolicy
    })
  )

  const [items, setItems] = useState<ImageQueueItem[]>([])
  const itemsRef = useRef<ImageQueueItem[]>([])
  itemsRef.current = items
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [moreSettingsOpen, setMoreSettingsOpen] = useState(false)
  const [clearedSnapshot, setClearedSnapshot] = useState<{
    items: ImageQueueItem[]
    selectedId: string | null
  } | null>(null)
  const clearUndoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [compareItem, setCompareItem] = useState<{
    name: string
    beforeUrl: string
    afterUrl: string
    inputSize?: number
    outputSize?: number
  } | null>(null)
  const [submitting, setSubmitting] = useState(false)

  const revealFileLabel = getRevealFileLabel(platform)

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
    (patch: Partial<ImageProcessOptions>) => {
      setOptions((prev) => {
        const next = { ...prev, ...patch }
        const persistable = { ...next }
        delete persistable.transform
        void saveToolOptions('image-process', persistable)
        return next
      })
    },
    [saveToolOptions]
  )

  const probeImageItem = useCallback((itemId: string, filePath: string) => {
    void window.workbench
      .probeImage(filePath)
      .then((probe) => {
        setItems((prev) =>
          prev.map((entry) => (entry.id === itemId ? { ...entry, probe } : entry))
        )
      })
      .catch(() => {
        // Leave probe undefined on unsupported/corrupt files; backend will surface error
      })
  }, [])

  const addFiles = useCallback(
    (files: DroppedFileInfo[]) => {
      if (files.length === 0) return

      const currentItems = itemsRef.current
      const existingPaths = new Set(currentItems.map((i) => i.path))
      const newlyAdded: ImageQueueItem[] = []
      for (const file of files) {
        if (existingPaths.has(file.path)) continue
        existingPaths.add(file.path)
        newlyAdded.push({
          id: `${file.path}::${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          path: file.path,
          name: file.name,
          size: file.size,
          transform: { ...DEFAULT_TRANSFORM }
        })
      }

      if (newlyAdded.length === 0) return

      dismissUndoBanner()
      setItems((prev) => {
        const seen = new Set(prev.map((i) => i.path))
        const deduped = newlyAdded.filter((n) => !seen.has(n.path))
        return deduped.length > 0 ? [...prev, ...deduped] : prev
      })
      setSelectedId((prev) => prev ?? newlyAdded[0].id)

      // Probe metadata asynchronously
      for (const item of newlyAdded) {
        probeImageItem(item.id, item.path)
      }
    },
    [dismissUndoBanner, probeImageItem]
  )

  // Consume any files handed off from Home Smart Drop (works on mount AND subsequent drops)
  useEffect(() => {
    if (pendingCount === 0) return
    const pending = consumePendingFiles('image-process')
    if (pending.length > 0) {
      addFiles(pending)
    }
  }, [pendingCount, consumePendingFiles, addFiles])

  // Keyboard shortcuts [ / ] to step through crop queue quickly (only while unobstructed & active)
  useEffect(() => {
    if (!isActiveTool || commandPaletteOpen || taskDrawerOpen || compareItem || options.mode !== 'crop' || items.length < 2) {
      return
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return
      const tag = (e.target as HTMLElement | null)?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return
      if (e.key === '[' || e.key === ']') {
        e.preventDefault()
        const idx = items.findIndex((i) => i.id === selectedId)
        if (idx === -1) return
        const nextIdx =
          e.key === ']'
            ? (idx + 1) % items.length
            : (idx - 1 + items.length) % items.length
        setSelectedId(items[nextIdx].id)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [isActiveTool, commandPaletteOpen, taskDrawerOpen, compareItem, items, options.mode, selectedId])

  // Close Before/After modal on Escape only when no higher overlay is open
  useEffect(() => {
    if (!isActiveTool || !compareItem) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.defaultPrevented ||
        useWorkbenchStore.getState().commandPaletteOpen ||
        useWorkbenchStore.getState().taskDrawerOpen
      ) {
        return
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        setCompareItem(null)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [isActiveTool, compareItem])

  const taskMap = useMemo(() => {
    const map = new Map<string, TaskRecord>()
    for (const t of tasks) {
      map.set(t.id, t)
    }
    return map
  }, [tasks])

  const selectedItem = items.find((i) => i.id === selectedId) ?? items[0] ?? null

  const hasDirtyCrop = useMemo(
    () =>
      items.some((item) => {
        const t = item.transform
        if (t.rotateDegrees !== 0 || t.flipHorizontal || t.flipVertical) return true
        if (t.crop && item.probe) {
          return (
            t.crop.left !== 0 ||
            t.crop.top !== 0 ||
            t.crop.width !== item.probe.width ||
            t.crop.height !== item.probe.height
          )
        }
        return false
      }),
    [items]
  )

  const runningCount = useMemo(
    () =>
      items.filter((item) => {
        const t = item.lastTaskId ? taskMap.get(item.lastTaskId) : undefined
        return t?.status === 'running' || t?.status === 'queued'
      }).length,
    [items, taskMap]
  )

  const startableItems = useMemo(
    () =>
      items.filter((item) => {
        const t = item.lastTaskId ? taskMap.get(item.lastTaskId) : undefined
        return t?.status !== 'running' && t?.status !== 'queued'
      }),
    [items, taskMap]
  )

  const selectedTask = selectedItem?.lastTaskId ? taskMap.get(selectedItem.lastTaskId) : undefined
  const isSelectedRunning =
    selectedTask?.status === 'running' || selectedTask?.status === 'queued'

  const completedSummary = useMemo(() => {
    if (options.mode === 'crop') {
      if (
        selectedTask?.status === 'completed' &&
        !selectedTask.artifact?.skipped &&
        selectedTask.outputPath
      ) {
        return {
          count: 1,
          revealPath: selectedTask.outputPath,
          label: '裁切导出已完成'
        }
      }
      return null
    }
    let count = 0
    let latestPath = ''
    let latestTime = -1
    for (const item of items) {
      const t = item.lastTaskId ? taskMap.get(item.lastTaskId) : undefined
      if (t?.status === 'completed' && !t.artifact?.skipped && t.outputPath) {
        count += 1
        const ts = t.finishedAt ?? t.createdAt ?? 0
        if (ts >= latestTime) {
          latestTime = ts
          latestPath = t.outputPath
        }
      }
    }
    return count > 0 && latestPath ? { count, revealPath: latestPath } : null
  }, [options.mode, selectedTask, items, taskMap])

  const moreSettingsBadges = useMemo(() => {
    const badges: Array<{ label: string; warn?: boolean }> = []
    if (options.maxWidth) badges.push({ label: `限宽 ${options.maxWidth}px` })
    if (options.maxHeight) badges.push({ label: `限高 ${options.maxHeight}px` })
    if (options.preserveMetadata) badges.push({ label: '保留 EXIF' })
    if (options.filenameSuffix.trim() === '') badges.push({ label: '无后缀' })
    else if (options.filenameSuffix.trim() !== '_processed') badges.push({ label: '自定义后缀' })
    if (options.conflictPolicy === 'overwrite') badges.push({ label: '重名覆盖', warn: true })
    if (options.conflictPolicy === 'skip') badges.push({ label: '跳过重名' })
    return badges
  }, [options])

  const allBatchCompleted =
    items.length > 0 &&
    runningCount === 0 &&
    completedSummary !== null &&
    options.mode === 'batch' &&
    completedSummary.count === items.length
  const showQualitySlider = options.format !== 'png' || options.pngPalette

  const removeItem = (id: string) => {
    setItems((prev) => {
      const next = prev.filter((i) => i.id !== id)
      if (selectedId === id) {
        setSelectedId(next[0]?.id ?? null)
      }
      return next
    })
  }

  const handleClearQueue = () => {
    if (items.length === 0) return
    const snapshot = { items: [...items], selectedId }
    setItems([])
    setSelectedId(null)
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
    setItems(restored.items)
    setSelectedId(restored.selectedId)
    dismissUndoBanner()
    for (const item of restored.items) {
      if (!item.probe) {
        probeImageItem(item.id, item.path)
      }
    }
  }

  const handleRunBatch = async () => {
    if (startableItems.length === 0 || submitting) return
    setSubmitting(true)
    try {
      const batchItems = [...startableItems]
      const payloads = batchItems.map((item) => ({
        toolId: 'image-process',
        title: `图片处理 · ${item.name}`,
        inputPath: item.path,
        options: {
          ...options,
          mode: 'batch',
          transform: undefined
        }
      }))
      const created = await window.workbench.enqueueTasks(payloads)
      const createdByItemId = new Map<string, string>()
      batchItems.forEach((item, idx) => {
        const taskId = created[idx]?.id
        if (taskId) createdByItemId.set(item.id, taskId)
      })
      setItems((prev) =>
        prev.map((item) => {
          const nextTaskId = createdByItemId.get(item.id)
          return nextTaskId ? { ...item, lastTaskId: nextTaskId } : item
        })
      )
    } finally {
      setSubmitting(false)
    }
  }

  const handleExportCurrentCrop = async () => {
    if (!selectedItem || submitting || isSelectedRunning) return
    setSubmitting(true)
    try {
      const suffix = options.filenameSuffix.trim() || '_cropped'
      const created = await window.workbench.enqueueTasks([
        {
          toolId: 'image-process',
          title: `裁切导出 · ${selectedItem.name}`,
          inputPath: selectedItem.path,
          options: {
            ...options,
            mode: 'crop',
            filenameSuffix: suffix,
            transform: selectedItem.transform
          }
        }
      ])
      const taskId = created[0]?.id
      if (taskId) {
        setItems((prev) =>
          prev.map((i) => (i.id === selectedItem.id ? { ...i, lastTaskId: taskId } : i))
        )
      }
    } finally {
      setSubmitting(false)
    }
  }

  const primaryActionRef = useRef(() => {
    if (options.mode === 'batch') {
      void handleRunBatch()
    } else {
      void handleExportCurrentCrop()
    }
  })
  primaryActionRef.current = () => {
    if (options.mode === 'batch') {
      void handleRunBatch()
    } else {
      void handleExportCurrentCrop()
    }
  }

  useEffect(() => {
    if (!isActiveTool) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        (e.metaKey || e.ctrlKey) &&
        e.key === 'Enter' &&
        !commandPaletteOpen &&
        !taskDrawerOpen &&
        !compareItem
      ) {
        const ready =
          options.mode === 'batch'
            ? startableItems.length > 0 && !submitting
            : Boolean(selectedItem) && !submitting && !isSelectedRunning
        if (ready) {
          e.preventDefault()
          primaryActionRef.current()
        }
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [
    isActiveTool,
    options.mode,
    startableItems.length,
    selectedItem,
    submitting,
    isSelectedRunning,
    commandPaletteOpen,
    taskDrawerOpen,
    compareItem
  ])

  const handleAddMoreClick = async () => {
    const picked = await window.workbench.openFilesDialog({
      title: '添加图片文件',
      extensions: IMAGE_ACCEPT_EXTENSIONS,
      multiple: true
    })
    addFiles(picked)
  }

  const updateSelectedTransform = useCallback(
    (nextTransform: ImageTransform) => {
      if (!selectedItem) return
      setItems((prev) =>
        prev.map((i) => (i.id === selectedItem.id ? { ...i, transform: nextTransform } : i))
      )
    },
    [selectedItem]
  )

  return (
    <div className="flex h-full flex-col overflow-hidden">
      {/* Sub-header mode switch */}
      <div className="flex items-center justify-between border-b border-slate-200/80 bg-white/70 px-5 py-2.5 dark:border-slate-800/80 dark:bg-slate-950/60">
        <div className="flex rounded-xl border border-slate-200 bg-slate-100/80 p-0.5 dark:border-slate-800 dark:bg-slate-900">
          <button
            type="button"
            onClick={() => updateOptions({ mode: 'batch' })}
            className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition ${
              options.mode === 'batch'
                ? 'bg-white text-indigo-600 shadow-xs dark:bg-slate-800 dark:text-indigo-400'
                : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
            }`}
          >
            <Layers className="h-3.5 w-3.5" />
            <span>批量格式转换与压缩</span>
          </button>
          <button
            type="button"
            onClick={() => updateOptions({ mode: 'crop' })}
            className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition ${
              options.mode === 'crop'
                ? 'bg-white text-indigo-600 shadow-xs dark:bg-slate-800 dark:text-indigo-400'
                : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
            }`}
          >
            <Crop className="h-3.5 w-3.5" />
            <span>交互式裁切与旋转</span>
          </button>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void handleAddMoreClick()}
            className="flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition hover:border-indigo-300 hover:text-indigo-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>添加图片</span>
          </button>
          <ConfirmClearButton
            count={items.length}
            requireConfirm={items.length >= 2 || hasDirtyCrop}
            disabled={runningCount > 0}
            onConfirm={handleClearQueue}
          />
        </div>
      </div>

      {/* Main split workspace */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Left / Center workspace */}
        <div className="flex min-w-0 flex-1 flex-col overflow-hidden p-5">
          {clearedSnapshot && (
            <UndoClearBanner
              message={`已清空 ${clearedSnapshot.items.length} 张图片`}
              onUndo={handleUndoClear}
              onDismiss={dismissUndoBanner}
            />
          )}

          {items.length === 0 ? (
            <div className="flex flex-1 items-center justify-center">
              <div className="w-full max-w-xl">
                <FileDropZone
                  title="拖入图片或文件夹，或点击选择"
                  subtitle="支持 PNG / JPG / WebP / AVIF / TIFF / GIF / SVG · 保留 Display P3 广色域色彩"
                  acceptExtensions={IMAGE_ACCEPT_EXTENSIONS}
                  onFilesAdded={addFiles}
                />
              </div>
            </div>
          ) : options.mode === 'batch' ? (
            <div className="flex min-h-0 flex-1 flex-col gap-3">
              <FileDropZone
                compact
                title="继续拖入更多图片加入队列"
                subtitle="支持直接拖入整个图片文件夹"
                acceptExtensions={IMAGE_ACCEPT_EXTENSIONS}
                onFilesAdded={addFiles}
              />

              <div className="min-h-0 flex-1 overflow-y-auto rounded-2xl border border-slate-200/80 bg-white dark:border-slate-800 dark:bg-slate-900/60">
                <div className="divide-y divide-slate-200/70 dark:divide-slate-800/70">
                  {items.map((item) => {
                    const task = item.lastTaskId ? taskMap.get(item.lastTaskId) : undefined
                    const delta =
                      task?.status === 'completed' && task.artifact
                        ? formatSavedDelta(task.artifact.inputSize, task.artifact.outputSize)
                        : null

                    return (
                      <div
                        key={item.id}
                        className="flex items-center gap-3.5 px-4 py-3 transition hover:bg-slate-50/80 dark:hover:bg-slate-800/40"
                      >
                        <img
                          src={window.workbench.getLocalMediaUrl(item.path)}
                          alt={item.name}
                          className="checkerboard-bg h-11 w-11 shrink-0 rounded-lg border border-slate-200/80 object-cover dark:border-slate-700"
                        />

                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <p className="truncate text-sm font-medium text-slate-900 dark:text-slate-100">
                              {item.name}
                            </p>
                            {item.probe && (
                              <span className="shrink-0 rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] text-slate-500 uppercase dark:bg-slate-800 dark:text-slate-400">
                                {item.probe.format} · {item.probe.width}×{item.probe.height}
                              </span>
                            )}
                          </div>

                          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                            <span>原始 {formatBytes(item.size)}</span>
                            {task?.status === 'running' || task?.status === 'queued' ? (
                              <span className="flex items-center gap-1 text-indigo-600 dark:text-indigo-400">
                                <Loader2 className="h-3 w-3 animate-spin" />
                                {task.progress.message ?? '处理中…'}
                              </span>
                            ) : task?.status === 'completed' && task.artifact ? (
                              task.artifact.skipped ? (
                                <span className="text-amber-600 dark:text-amber-400">
                                  已跳过（目标文件已存在）
                                </span>
                              ) : (
                                <>
                                  <span>→</span>
                                  <span className="font-semibold text-slate-700 dark:text-slate-200">
                                    {formatBytes(task.artifact.outputSize)}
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
                                  <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500" />
                                </>
                              )
                            ) : task?.status === 'failed' ? (
                              <span className="text-rose-500">{task.error}</span>
                            ) : (
                              <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-500 dark:bg-slate-800 dark:text-slate-400">
                                待处理
                              </span>
                            )}
                          </div>

                          {(task?.status === 'running' || task?.status === 'queued') && (
                            <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800">
                              <div
                                className="h-full rounded-full bg-indigo-600 transition-all duration-150"
                                style={{ width: `${Math.max(4, task.progress.percent)}%` }}
                              />
                            </div>
                          )}
                        </div>

                        <div className="flex shrink-0 items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedId(item.id)
                              updateOptions({ mode: 'crop' })
                            }}
                            title="进入裁切"
                            className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-100 hover:text-indigo-600 dark:hover:bg-slate-800 dark:hover:text-indigo-400"
                          >
                            <Crop className="h-4 w-4" />
                          </button>

                          {task?.status === 'completed' &&
                            !task.artifact?.skipped &&
                            task.outputPath && (
                              <>
                                <button
                                  type="button"
                                  onClick={() =>
                                    setCompareItem({
                                      name: item.name,
                                      beforeUrl: window.workbench.getLocalMediaUrl(item.path),
                                      afterUrl: window.workbench.getLocalMediaUrl(task.outputPath!),
                                      inputSize: task.artifact?.inputSize,
                                      outputSize: task.artifact?.outputSize
                                    })
                                  }
                                  title="前后效果对比"
                                  className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-100 hover:text-indigo-600 dark:hover:bg-slate-800 dark:hover:text-indigo-400"
                                >
                                  <Eye className="h-4 w-4" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    void window.workbench.revealInFolder(task.outputPath!)
                                  }
                                  className="inline-flex items-center gap-1 rounded-lg border border-emerald-300/80 bg-emerald-50 px-2.5 py-1 text-[11px] font-semibold text-emerald-700 transition hover:bg-emerald-100 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300"
                                >
                                  <FolderOpen className="h-3.5 w-3.5" />
                                  <span>{revealFileLabel}</span>
                                </button>
                              </>
                            )}

                          <span className="h-4 w-px bg-slate-200 dark:bg-slate-800" />
                          <button
                            type="button"
                            disabled={task?.status === 'running' || task?.status === 'queued'}
                            onClick={() => removeItem(item.id)}
                            title="移除"
                            className="rounded-lg p-1.5 text-slate-400 transition hover:bg-rose-50 hover:text-rose-500 disabled:opacity-40 dark:hover:bg-rose-950/40"
                          >
                            <X className="h-4 w-4" />
                          </button>
                        </div>
                      </div>
                    )
                  })}
                </div>
              </div>
            </div>
          ) : (
            /* Interactive Crop Mode */
            <div className="flex min-h-0 flex-1 gap-4 overflow-hidden">
              {/* Mini thumbnail strip for switching queued images */}
              {items.length > 1 && (
                <div className="w-36 shrink-0 space-y-2 overflow-y-auto rounded-2xl border border-slate-200/80 bg-white p-2 dark:border-slate-800 dark:bg-slate-900/60">
                  <p className="px-1 text-[11px] font-medium text-slate-400">
                    待裁切 ({items.length}) · [ / ] 切换
                  </p>
                  {items.map((item) => {
                    const active = item.id === selectedItem?.id
                    const task = item.lastTaskId ? taskMap.get(item.lastTaskId) : undefined
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => setSelectedId(item.id)}
                        className={`relative block w-full overflow-hidden rounded-xl border p-1.5 text-left transition ${
                          active
                            ? 'border-indigo-500 bg-indigo-50/70 dark:bg-indigo-950/40'
                            : 'border-transparent hover:bg-slate-100 dark:hover:bg-slate-800/70'
                        }`}
                      >
                        <img
                          src={window.workbench.getLocalMediaUrl(item.path)}
                          alt={item.name}
                          className="checkerboard-bg h-16 w-full rounded-lg object-cover"
                        />
                        <p className="mt-1 truncate text-[11px] font-medium text-slate-700 dark:text-slate-300">
                          {item.name}
                        </p>
                        {task?.status === 'completed' && !task.artifact?.skipped && (
                          <CheckCircle2 className="absolute top-2.5 right-2.5 h-4 w-4 rounded-full bg-white text-emerald-500 shadow" />
                        )}
                      </button>
                    )
                  })}
                </div>
              )}

              <div className="min-w-0 flex-1">
                {selectedItem && (
                  <InteractiveCropCanvas
                    key={selectedItem.id}
                    imageUrl={window.workbench.getLocalMediaUrl(selectedItem.path)}
                    transform={selectedItem.transform}
                    onTransformChange={updateSelectedTransform}
                  />
                )}
              </div>
            </div>
          )}
        </div>

        {/* Right parameter sidebar */}
        <aside className="flex w-80 shrink-0 flex-col border-l border-slate-200/80 bg-white dark:border-slate-800/80 dark:bg-slate-950/80">
          <div className="flex-1 space-y-4 overflow-y-auto p-4">
            <div className="space-y-3 rounded-xl border border-slate-200/80 bg-slate-50/70 p-3.5 dark:border-slate-800 dark:bg-slate-900/60">
              <div className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                格式与压缩参数
              </div>

              <label className="block space-y-1">
                <span className="block text-[11px] text-slate-500 dark:text-slate-400">
                  输出格式
                </span>
                <select
                  value={options.format}
                  onChange={(e) =>
                    updateOptions({ format: e.target.value as ImageOutputFormat })
                  }
                  className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-800 outline-none focus:border-indigo-400 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
                >
                  <option value="webp">WebP（高压缩比，推荐）</option>
                  <option value="jpeg">JPG / MozJPEG（通用兼容性最佳）</option>
                  <option value="png">PNG（支持透明通道与量化压缩）</option>
                  <option value="avif">AVIF（极致小体积）</option>
                  <option value="original">保持原格式仅压缩</option>
                </select>
              </label>

              {(options.format === 'png' || options.format === 'original') && (
                <label className="flex cursor-pointer items-center justify-between gap-2 pt-1">
                  <div>
                    <span className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                      PNG 智能调色板压缩
                    </span>
                    <span className="block text-[10px] text-slate-400">
                      类似 TinyPNG，显著减小 PNG 体积
                    </span>
                  </div>
                  <input
                    type="checkbox"
                    checked={options.pngPalette}
                    onChange={(e) => updateOptions({ pngPalette: e.target.checked })}
                    className="h-4 w-4 rounded accent-indigo-600"
                  />
                </label>
              )}

              {showQualitySlider ? (
                <div className="space-y-1">
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="text-slate-500 dark:text-slate-400">画质 / 压缩强度</span>
                    <span className="font-mono font-semibold text-indigo-600 dark:text-indigo-400">
                      {options.quality}
                    </span>
                  </div>
                  <input
                    type="range"
                    min={10}
                    max={100}
                    value={options.quality}
                    onChange={(e) => updateOptions({ quality: Number(e.target.value) })}
                    className="w-full accent-indigo-600"
                  />
                  <div className="flex justify-between text-[10px] text-slate-400">
                    <span>体积更小</span>
                    <span>均衡 (80-85)</span>
                    <span>近无损</span>
                  </div>
                </div>
              ) : (
                <p className="rounded-lg bg-slate-100/80 px-2.5 py-2 text-[11px] text-slate-500 dark:bg-slate-800/70 dark:text-slate-400">
                  当前为无损 PNG 输出，无需调整画质；开启「智能调色板压缩」可进一步减小体积。
                </p>
              )}
            </div>

            {/* Progressive disclosure: secondary resize, EXIF, conflict & suffix controls */}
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
                    <span className="text-[11px] text-slate-400">尺寸限制 · EXIF · 重名处理</span>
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
                  <div className="grid grid-cols-2 gap-2">
                    <label className="space-y-1">
                      <span className="block text-[11px] text-slate-500 dark:text-slate-400">
                        最大宽度 (可选)
                      </span>
                      <input
                        type="number"
                        min={1}
                        placeholder="不限制"
                        value={options.maxWidth ?? ''}
                        onChange={(e) =>
                          updateOptions({
                            maxWidth: e.target.value ? Math.max(1, Number(e.target.value)) : null
                          })
                        }
                        className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800 outline-none focus:border-indigo-400 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
                      />
                    </label>
                    <label className="space-y-1">
                      <span className="block text-[11px] text-slate-500 dark:text-slate-400">
                        最大高度 (可选)
                      </span>
                      <input
                        type="number"
                        min={1}
                        placeholder="不限制"
                        value={options.maxHeight ?? ''}
                        onChange={(e) =>
                          updateOptions({
                            maxHeight: e.target.value ? Math.max(1, Number(e.target.value)) : null
                          })
                        }
                        className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800 outline-none focus:border-indigo-400 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
                      />
                    </label>
                  </div>

                  <label className="flex cursor-pointer items-center justify-between gap-2">
                    <div>
                      <span className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                        保留拍摄 EXIF 元数据
                      </span>
                      <span className="block text-[10px] text-slate-400">
                        关闭时自动剥离位置隐私，仍保留广色域 ICC
                      </span>
                    </div>
                    <input
                      type="checkbox"
                      checked={options.preserveMetadata}
                      onChange={(e) => updateOptions({ preserveMetadata: e.target.checked })}
                      className="h-4 w-4 rounded accent-indigo-600"
                    />
                  </label>

                  <div className="border-t border-slate-200/70 pt-2.5 dark:border-slate-800">
                    <OutputStrategyBar
                      hideLocation
                      embedded
                      outputMode={options.outputMode}
                      customOutputDir={options.customOutputDir}
                      conflictPolicy={options.conflictPolicy}
                      filenameSuffix={options.filenameSuffix}
                      showSuffix
                      onChange={(patch) => updateOptions(patch)}
                    />
                  </div>
                </div>
              )}
            </div>

            {options.mode === 'crop' && selectedTask?.status === 'failed' && (
              <div className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-600 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-300">
                <p className="font-medium">导出失败</p>
                {selectedTask.error && <p className="mt-1">{selectedTask.error}</p>}
              </div>
            )}

            {options.mode === 'crop' &&
              selectedTask?.status === 'completed' &&
              selectedTask.artifact?.skipped && (
                <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-300">
                  已跳过导出（目标文件已存在）
                </div>
              )}
          </div>

          <WorkbenchActionFooter
            outputMode={options.outputMode}
            customOutputDir={options.customOutputDir}
            onOutputChange={(patch) => updateOptions(patch)}
            completedSummary={completedSummary}
          >
            {options.mode === 'batch' ? (
              <button
                type="button"
                disabled={startableItems.length === 0 || submitting}
                onClick={() => void handleRunBatch()}
                className="flex w-full items-center justify-center gap-2 rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {runningCount > 0 && startableItems.length === 0 ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    <span>正在处理 ({runningCount})…</span>
                  </>
                ) : items.length === 0 ? (
                  <>
                    <Play className="h-4 w-4" />
                    <span>请先添加图片</span>
                  </>
                ) : (
                  <>
                    <Play className="h-4 w-4" />
                    <span>
                      {startableItems.length === 1
                        ? allBatchCompleted
                          ? '重新处理图片'
                          : '开始处理图片'
                        : allBatchCompleted
                          ? `重新批量处理 (${startableItems.length})`
                          : `开始批量处理 (${startableItems.length})`}
                    </span>
                  </>
                )}
              </button>
            ) : (
              <button
                type="button"
                disabled={!selectedItem || submitting || isSelectedRunning}
                onClick={() => void handleExportCurrentCrop()}
                className="flex w-full items-center justify-center gap-2 rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {isSelectedRunning ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    <span>正在导出裁切…</span>
                  </>
                ) : (
                  <>
                    <Crop className="h-4 w-4" />
                    <span>导出当前裁切图片</span>
                  </>
                )}
              </button>
            )}
          </WorkbenchActionFooter>
        </aside>
      </div>

      {/* Before / After visual comparison modal */}
      {compareItem && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-6 backdrop-blur-xs"
          onClick={() => setCompareItem(null)}
        >
          <div
            className="flex max-h-[85vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-slate-800 dark:bg-slate-900"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5 dark:border-slate-800">
              <div className="min-w-0">
                <p className="truncate text-sm font-semibold text-slate-900 dark:text-slate-100">
                  效果对比 · {compareItem.name}
                </p>
                <p className="text-xs text-slate-500">
                  处理前 {formatBytes(compareItem.inputSize)} → 处理后{' '}
                  {formatBytes(compareItem.outputSize)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setCompareItem(null)}
                title="关闭对比 (Esc)"
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="grid min-h-0 flex-1 grid-cols-2 gap-4 overflow-y-auto p-5">
              <div className="space-y-2">
                <span className="inline-block rounded-md bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                  原图 · {formatBytes(compareItem.inputSize)}
                </span>
                <div className="checkerboard-bg flex h-96 items-center justify-center overflow-hidden rounded-xl border border-slate-200 dark:border-slate-800">
                  <img
                    src={compareItem.beforeUrl}
                    alt="Before"
                    className="max-h-full max-w-full object-contain"
                  />
                </div>
              </div>
              <div className="space-y-2">
                <span className="inline-block rounded-md bg-emerald-500/15 px-2 py-0.5 text-xs font-medium text-emerald-600 dark:text-emerald-400">
                  输出 · {formatBytes(compareItem.outputSize)}
                </span>
                <div className="checkerboard-bg flex h-96 items-center justify-center overflow-hidden rounded-xl border border-slate-200 dark:border-slate-800">
                  <img
                    src={compareItem.afterUrl}
                    alt="After"
                    className="max-h-full max-w-full object-contain"
                  />
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
