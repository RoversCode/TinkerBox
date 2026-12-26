import { useCallback, useEffect, useMemo, useState } from 'react'
import { CircleStop, FileImage, Film, FolderOpen, Loader2, Play, Plus, X } from 'lucide-react'
import type { DroppedFileInfo, TaskRecord } from '@shared/core/task-types'
import {
  imageUpscaleManifest,
  videoUpscaleManifest,
  nativeScale,
  type UpscaleKind,
  type UpscaleOptions
} from '@shared/tools/upscale/manifest'
import { currentModel } from '@shared/tools/upscale/library'
import { useModelStore } from '@renderer/stores/model-store'
import { ConfirmClearButton } from '@renderer/components/workbench/ConfirmClearButton'
import { FileDropZone } from '@renderer/components/workbench/FileDropZone'
import { UndoClearBanner } from '@renderer/components/workbench/UndoClearBanner'
import { WorkbenchActionFooter } from '@renderer/components/workbench/WorkbenchActionFooter'
import { useWorkbenchStore } from '@renderer/stores/workbench-store'
import { formatBytes } from '@renderer/utils/format'
import { UpscaleControls } from './UpscaleControls'
import { UpscalePreview } from './UpscalePreview'

interface Item extends DroppedFileInfo {
  taskId?: string
}

const inProgress = (t?: TaskRecord) => t?.status === 'queued' || t?.status === 'running'

export function ImageUpscaleTool() {
  return <UpscaleTool kind="image" />
}

export function VideoUpscaleTool() {
  return <UpscaleTool kind="video" />
}

function UpscaleTool({ kind }: { kind: UpscaleKind }) {
  const image = kind === 'image'
  const manifest = image ? imageUpscaleManifest : videoUpscaleManifest
  const label = image ? '图片' : '视频'
  const Icon = image ? FileImage : Film
  const id = manifest.id
  const settings = useWorkbenchStore((s) => s.settings)
  const deps = useWorkbenchStore((s) => s.dependencies)
  const tasks = useWorkbenchStore((s) => s.tasks)
  const pending = useWorkbenchStore((s) => s.pendingToolFiles[id])
  const consume = useWorkbenchStore((s) => s.consumePendingFiles)
  const save = useWorkbenchStore((s) => s.saveToolOptions)
  const [items, setItems] = useState<Item[]>([])
  const [cleared, setCleared] = useState<Item[]>([])
  const [selected, setSelected] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [notice, setNotice] = useState('')
  const library = useModelStore((s) => s.library)
  const { id: model, choices: models } = useMemo(
    () => currentModel(kind, settings, deps, library),
    [kind, settings, deps, library]
  )
  const options = useMemo<UpscaleOptions>(() => {
    const result = manifest.optionsSchema.safeParse({
      outputMode: settings.defaultOutputMode,
      customOutputDir: settings.defaultOutputDir,
      conflictPolicy: settings.defaultConflictPolicy,
      ...settings.toolOptions[id]
    })
    const saved = result.success ? result.data : manifest.optionsSchema.parse({})
    return manifest.optionsSchema.parse({
      ...saved,
      model,
      scale: Math.min(saved.scale, nativeScale(model))
    })
  }, [settings, model, manifest, id])
  const change = (patch: Partial<UpscaleOptions>) => {
    const next = manifest.optionsSchema.parse({ ...options, ...patch })
    void save(id, next).catch((e) => setNotice(String(e)))
  }
  const missing: string[] =
    manifest.requiredDeps?.filter((key) => !deps.find((d) => d.id === key)?.available) ?? []
  if (!models.length) missing.push('Real-ESRGAN 或 Upscayl')
  const ready = !missing.length && models.includes(options.model)
  const byId = useMemo(() => new Map(tasks.map((t) => [t.id, t])), [tasks])
  const entries = items.map((item) => ({ item, task: byId.get(item.taskId ?? '') }))
  const current = entries.find((e) => e.item.path === selected) ?? entries[0]
  const active = entries.filter((e) => inProgress(e.task))
  const completed = entries.filter((e) => e.task?.outputPath && !e.task.artifact?.skipped)
  const waiting = entries.filter(
    (e) => !e.task || e.task.status === 'failed' || e.task.status === 'cancelled'
  )
  const batch = waiting.length ? waiting : entries
  const busy = submitting || active.length > 0

  const add = useCallback((files: Item[]) => {
    if (!files.length) return
    setCleared([])
    setNotice('')
    setItems((prev) => {
      const seen = new Set(prev.map((file) => file.path))
      const added = files.filter((f) => {
        if (seen.has(f.path)) return false
        seen.add(f.path)
        return true
      })
      return [...prev, ...added]
    })
  }, [])
  useEffect(() => {
    if (pending?.length) add(consume(id))
  }, [add, consume, id, pending])
  useEffect(() => {
    if (!cleared.length) return
    const timer = setTimeout(() => setCleared([]), 6000)
    return () => clearTimeout(timer)
  }, [cleared])

  async function submit() {
    if (!ready || busy || !batch.length) return
    setSubmitting(true)
    setNotice('')
    try {
      const created = await window.workbench.enqueueTasks(
        batch.map(({ item }) => ({
          toolId: id,
          inputPath: item.path,
          options: { ...options, previewAt: undefined },
          title: manifest.name + ' ' + options.scale + '× · ' + item.name
        }))
      )
      const ids = new Map(created.map((t) => [t.inputPath, t.id]))
      setItems((prev) =>
        prev.map((item) => (ids.has(item.path) ? { ...item, taskId: ids.get(item.path) } : item))
      )
      setSelected(batch[0].item.path)
    } catch (err) {
      setNotice(String(err))
    } finally {
      setSubmitting(false)
    }
  }
  const cancel = (task: TaskRecord) => window.workbench.cancelTask(task.id)
  const pickFiles = async () =>
    add(
      await window.workbench.openFilesDialog({
        title: '添加' + label,
        multiple: true,
        extensions: manifest.acceptExtensions
      })
    )
  return (
    <div className="flex h-full">
      <div
        className="relative flex min-w-0 flex-1 flex-col gap-4 p-5"
        onDragOver={(e) => {
          if (items.length) {
            e.preventDefault()
            setDragging(true)
          }
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false)
        }}
        onDrop={async (e) => {
          if (!items.length) return
          e.preventDefault()
          setDragging(false)
          const files = await window.workbench.registerDroppedFiles(
            Array.from(e.dataTransfer.files),
            manifest.acceptExtensions
          )
          if (files.length) add(files)
          else setNotice('没有找到支持的' + label + '文件')
        }}
      >
        {cleared.length > 0 && (
          <UndoClearBanner
            message={'已清空 ' + cleared.length + ' 个文件'}
            onUndo={() => add(cleared)}
            onDismiss={() => setCleared([])}
          />
        )}
        {notice && (
          <div
            role="alert"
            className="flex justify-between rounded-lg bg-amber-100 p-2 text-xs text-amber-900"
          >
            {notice}
            <button type="button" onClick={() => setNotice('')}>
              <X size={14} />
            </button>
          </div>
        )}
        {!current ? (
          <div className="flex flex-1 flex-col justify-center">
            <FileDropZone
              title={'拖入' + label + '或文件夹，或点击选择'}
              subtitle={
                image ? '支持批量 JPG、PNG、WebP、AVIF、TIFF' : '支持批量 MP4、MOV、MKV、WebM、AVI 等视频'
              }
              acceptExtensions={manifest.acceptExtensions}
              onFilesAdded={add}
            />
            <p className="mt-4 text-center text-xs text-slate-500 dark:text-slate-400">
              {image ? '完成后可拖动对比原图与超分细节' : '每段视频单独导出为 MP4，支持后台处理'}
            </p>
          </div>
        ) : (
          <>
            <UpscalePreview
              key={current.item.path}
              file={current.item}
              task={current.task}
              options={options}
              busy={busy}
            />
            <section className="flex min-h-28 max-h-[42%] flex-col gap-1.5">
              <div className="flex items-center justify-between gap-1">
                <h3 className="text-xs font-semibold">
                  {label}列表 · {items.length}
                </h3>
                <div className="flex items-center gap-1">
                  <ConfirmClearButton
                    count={items.length}
                    disabled={busy}
                    onConfirm={() => {
                      setCleared(items)
                      setItems([])
                      setSelected('')
                    }}
                  />
                  <button
                    type="button"
                    onClick={() => void pickFiles()}
                    className="flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-medium text-indigo-600 hover:bg-indigo-50 dark:text-indigo-400 dark:hover:bg-indigo-950"
                  >
                    <Plus size={14} />
                    添加{label}
                  </button>
                </div>
              </div>
              <div className="space-y-1.5 overflow-y-auto">
                {entries.map(({ item, task }) => (
                  <div
                    key={item.path}
                    className={
                      'flex items-center gap-2 rounded-xl border p-2 text-xs ' +
                      (item === current.item
                        ? 'border-indigo-400 bg-indigo-50/50 dark:bg-indigo-500/10'
                        : 'border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900')
                    }
                  >
                    <button
                      type="button"
                      title={item.path}
                      onClick={() => setSelected(item.path)}
                      className="flex min-w-0 flex-1 items-center gap-2 text-left"
                    >
                      <Icon size={18} className="mx-1 shrink-0 text-slate-400" />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-medium">{item.name}</span>
                        <span
                          className={
                            'mt-1 block break-all text-[11px] ' +
                            (task?.error ? 'text-rose-500' : 'text-slate-500 dark:text-slate-400')
                          }
                        >
                          {formatBytes(item.size)}
                          {task?.artifact &&
                            !task.artifact.skipped &&
                            ' → ' + formatBytes(task.artifact.outputSize)}
                          {' · '}
                          {task?.error ?? task?.progress.message ?? '待处理'}
                        </span>
                        {task?.status === 'running' && (
                          <span className="mt-1 block h-1 rounded bg-slate-200 dark:bg-slate-800">
                            <span
                              className="block h-1 rounded bg-indigo-500"
                              style={{ width: task.progress.percent + '%' }}
                            />
                          </span>
                        )}
                      </span>
                    </button>
                    {task?.outputPath && (
                      <button
                        type="button"
                        title="定位结果"
                        className="rounded p-1.5 text-emerald-600 hover:bg-emerald-500/10"
                        onClick={() => void window.workbench.revealInFolder(task.outputPath!)}
                      >
                        <FolderOpen size={15} />
                      </button>
                    )}
                    {task && inProgress(task) ? (
                      <button
                        type="button"
                        title="取消任务"
                        onClick={() => void cancel(task)}
                        className="rounded p-1.5 text-rose-500"
                      >
                        <CircleStop size={15} />
                      </button>
                    ) : (
                      <button
                        type="button"
                        title="移出列表"
                        disabled={submitting}
                        onClick={() => setItems((prev) => prev.filter((f) => f !== item))}
                        className="rounded p-1.5 text-slate-400 hover:text-rose-500"
                      >
                        <X size={15} />
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </section>
          </>
        )}
        {dragging && (
          <div className="pointer-events-none absolute inset-3 grid place-items-center rounded-2xl border-2 border-dashed border-indigo-400 bg-indigo-100/90 text-sm text-indigo-700">
            松开以添加{label}
          </div>
        )}
      </div>
      <aside className="flex w-[320px] shrink-0 flex-col border-l border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-950">
        <UpscaleControls options={options} change={change} available={models} missing={missing} />
        <WorkbenchActionFooter
          outputMode={options.outputMode}
          customOutputDir={options.customOutputDir}
          onOutputChange={change}
          completedSummary={
            completed.length && !busy
              ? { count: completed.length, revealPath: completed[0].task!.outputPath! }
              : null
          }
        >
          {active.length > 0 ? (
            <button
              type="button"
              onClick={async () => {
                for (const e of [...active].reverse()) await cancel(e.task!)
              }}
              className="flex w-full items-center justify-center gap-2 rounded-xl border border-rose-300 py-3 text-sm text-rose-600 dark:text-rose-400"
            >
              <CircleStop size={16} />
              取消剩余任务（{active.length}）
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void submit()}
              disabled={!ready || !items.length || busy}
              className="flex w-full items-center justify-center gap-2 rounded-xl bg-indigo-600 py-3 text-sm font-semibold text-white shadow-sm hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-45"
            >
              {submitting ? <Loader2 className="animate-spin" size={16} /> : <Play size={16} />}
              {!waiting.length && items.length ? '重新超分' : '开始超分'}
              {items.length > 0 && '（' + batch.length + '）'}
            </button>
          )}
        </WorkbenchActionFooter>
      </aside>
    </div>
  )
}
