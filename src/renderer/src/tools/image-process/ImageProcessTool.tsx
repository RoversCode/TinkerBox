import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  CheckCircle2,
  Crop,
  Eye,
  FolderOpen,
  Layers,
  Loader2,
  Play,
  Plus,
  Trash2,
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
import { FileDropZone } from '@renderer/components/workbench/FileDropZone'
import { OutputStrategyBar } from '@renderer/components/workbench/OutputStrategyBar'
import { useWorkbenchStore } from '@renderer/stores/workbench-store'
import { formatBytes, formatSavedDelta } from '@renderer/utils/format'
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
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [compareItem, setCompareItem] = useState<{
    name: string
    beforeUrl: string
    afterUrl: string
    inputSize?: number
    outputSize?: number
  } | null>(null)
  const [submitting, setSubmitting] = useState(false)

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

  const addFiles = useCallback((files: DroppedFileInfo[]) => {
    if (files.length === 0) return

    const newlyAdded: ImageQueueItem[] = []
    setItems((prev) => {
      const existingPaths = new Set(prev.map((i) => i.path))
      const next = [...prev]
      for (const file of files) {
        if (existingPaths.has(file.path)) continue
        existingPaths.add(file.path)
        const entry: ImageQueueItem = {
          id: `${file.path}::${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          path: file.path,
          name: file.name,
          size: file.size,
          transform: { ...DEFAULT_TRANSFORM }
        }
        newlyAdded.push(entry)
        next.push(entry)
      }
      return next
    })

    if (newlyAdded.length > 0) {
      setSelectedId((prev) => prev ?? newlyAdded[0].id)
      // Probe metadata asynchronously
      for (const item of newlyAdded) {
        void window.workbench
          .probeImage(item.path)
          .then((probe) => {
            setItems((prev) =>
              prev.map((entry) => (entry.id === item.id ? { ...entry, probe } : entry))
            )
          })
          .catch(() => {
            // Leave probe undefined on unsupported/corrupt files; backend will surface error
          })
      }
    }
  }, [])

  // Consume any files handed off from Home Smart Drop (works on mount AND subsequent drops)
  useEffect(() => {
    if (pendingCount === 0) return
    const pending = consumePendingFiles('image-process')
    if (pending.length > 0) {
      addFiles(pending)
    }
  }, [pendingCount, consumePendingFiles, addFiles])

  // Keyboard shortcuts [ / ] to step through crop queue quickly
  useEffect(() => {
    if (options.mode !== 'crop' || items.length < 2) return
    const onKeyDown = (e: KeyboardEvent) => {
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
  }, [items, options.mode, selectedId])

  const taskMap = useMemo(() => {
    const map = new Map<string, TaskRecord>()
    for (const t of tasks) {
      map.set(t.id, t)
    }
    return map
  }, [tasks])

  const selectedItem = items.find((i) => i.id === selectedId) ?? items[0] ?? null

  const removeItem = (id: string) => {
    setItems((prev) => {
      const next = prev.filter((i) => i.id !== id)
      if (selectedId === id) {
        setSelectedId(next[0]?.id ?? null)
      }
      return next
    })
  }

  const handleRunBatch = async () => {
    if (items.length === 0 || submitting) return
    setSubmitting(true)
    try {
      const payloads = items.map((item) => ({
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
      setItems((prev) =>
        prev.map((item, idx) => ({
          ...item,
          lastTaskId: created[idx]?.id ?? item.lastTaskId
        }))
      )
    } finally {
      setSubmitting(false)
    }
  }

  const handleExportCurrentCrop = async () => {
    if (!selectedItem || submitting) return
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
          {items.length > 0 && (
            <button
              type="button"
              onClick={() => {
                setItems([])
                setSelectedId(null)
              }}
              className="flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs text-slate-500 transition hover:bg-rose-50 hover:text-rose-600 dark:text-slate-400 dark:hover:bg-rose-950/40 dark:hover:text-rose-400"
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>清空 ({items.length})</span>
            </button>
          )}
        </div>
      </div>

      {/* Main split workspace */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Left / Center workspace */}
        <div className="flex min-w-0 flex-1 flex-col overflow-hidden p-5">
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
                              </>
                            ) : task?.status === 'failed' ? (
                              <span className="text-rose-500">{task.error}</span>
                            ) : null}
                          </div>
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

                          {task?.status === 'completed' && task.outputPath && (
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
                                title="在文件夹中定位"
                                className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-100 hover:text-emerald-600 dark:hover:bg-slate-800 dark:hover:text-emerald-400"
                              >
                                <FolderOpen className="h-4 w-4" />
                              </button>
                            </>
                          )}

                          <button
                            type="button"
                            onClick={() => removeItem(item.id)}
                            title="移除"
                            className="rounded-lg p-1.5 text-slate-400 transition hover:bg-rose-50 hover:text-rose-500 dark:hover:bg-rose-950/40"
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
                        {task?.status === 'completed' && (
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

              <div className="grid grid-cols-2 gap-2 border-t border-slate-200/70 pt-3 dark:border-slate-800">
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

              <label className="flex cursor-pointer items-center justify-between gap-2 pt-1">
                <div>
                  <span className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                    保留拍摄 EXIF 元数据
                  </span>
                  <span className="block text-[10px] text-slate-400">
                    关闭时自动剥离位置隐私，但仍保留广色域 ICC
                  </span>
                </div>
                <input
                  type="checkbox"
                  checked={options.preserveMetadata}
                  onChange={(e) => updateOptions({ preserveMetadata: e.target.checked })}
                  className="h-4 w-4 rounded accent-indigo-600"
                />
              </label>
            </div>

            <OutputStrategyBar
              outputMode={options.outputMode}
              customOutputDir={options.customOutputDir}
              conflictPolicy={options.conflictPolicy}
              filenameSuffix={options.filenameSuffix}
              showSuffix
              onChange={(patch) => updateOptions(patch)}
            />

            {options.mode === 'crop' && selectedItem?.lastTaskId && (
              (() => {
                const task = taskMap.get(selectedItem.lastTaskId)
                if (!task) return null
                return (
                  <div className="rounded-xl border border-slate-200/80 bg-slate-50 p-3 text-xs dark:border-slate-800 dark:bg-slate-900">
                    <div className="flex items-center justify-between">
                      <span className="font-medium text-slate-700 dark:text-slate-200">
                        {task.status === 'completed'
                          ? '裁切导出成功'
                          : task.status === 'failed'
                            ? '导出失败'
                            : '正在处理…'}
                      </span>
                      {task.status === 'completed' && task.outputPath && (
                        <button
                          type="button"
                          onClick={() => void window.workbench.revealInFolder(task.outputPath!)}
                          className="flex items-center gap-1 font-medium text-indigo-600 hover:underline dark:text-indigo-400"
                        >
                          <FolderOpen className="h-3.5 w-3.5" />
                          <span>定位文件</span>
                        </button>
                      )}
                    </div>
                    {task.artifact?.outputSize !== undefined && (
                      <p className="mt-1 text-slate-500">
                        {formatBytes(task.artifact.inputSize)} →{' '}
                        {formatBytes(task.artifact.outputSize)}
                      </p>
                    )}
                    {task.error && <p className="mt-1 text-rose-500">{task.error}</p>}
                  </div>
                )
              })()
            )}
          </div>

          <div className="border-t border-slate-200/80 p-4 dark:border-slate-800/80">
            {options.mode === 'batch' ? (
              <button
                type="button"
                disabled={items.length === 0 || submitting}
                onClick={() => void handleRunBatch()}
                className="flex w-full items-center justify-center gap-2 rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Play className="h-4 w-4" />
                <span>开始批量处理 ({items.length})</span>
              </button>
            ) : (
              <button
                type="button"
                disabled={!selectedItem || submitting}
                onClick={() => void handleExportCurrentCrop()}
                className="flex w-full items-center justify-center gap-2 rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Crop className="h-4 w-4" />
                <span>导出当前裁切图片</span>
              </button>
            )}
          </div>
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
