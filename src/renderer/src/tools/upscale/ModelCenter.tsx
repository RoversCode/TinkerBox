import { useEffect, useState } from 'react'
import {
  AlertCircle,
  ArrowRight,
  ArrowUpRight,
  Check,
  ChevronDown,
  Clapperboard,
  Download,
  Film,
  FolderOpen,
  Image as ImageIcon,
  Layers,
  Paintbrush,
  RefreshCw,
  Sparkles,
  Trash2,
  X,
  Zap
} from 'lucide-react'
import {
  MODEL_REPOSITORY,
  baseModel,
  currentModel,
  externalAliases,
  type ManagedModel
} from '@shared/tools/upscale/library'
import { TEMPORAL_MODELS, type UpscaleKind } from '@shared/tools/upscale/manifest'
import { useModelStore } from '@renderer/stores/model-store'
import { useWorkbenchStore } from '@renderer/stores/workbench-store'
import { formatBytes } from '@renderer/utils/format'
import { models } from './model-labels'

const action =
  'inline-flex shrink-0 items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium transition hover:border-indigo-300 hover:text-indigo-600 disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:hover:text-indigo-300'
const primary =
  'inline-flex shrink-0 items-center justify-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-2 text-xs font-medium text-white transition hover:bg-indigo-500 disabled:opacity-50'
const muted = 'text-xs text-slate-500 dark:text-slate-400'
const panel =
  'overflow-hidden rounded-2xl border border-slate-200/90 bg-white dark:border-slate-800 dark:bg-slate-900/70'
const title = (id: string) => models[id]?.[0] ?? id
const stills = [baseModel.image, 'nomos8ksc-4x', 'hfa2k-4x', 'realesrgan-x4plus', 'realesrgan-x4plus-anime']
const animeVideo = 'realesr-animevideov3'

function ModelIcon({ id }: { id: string }) {
  const temporal = TEMPORAL_MODELS.includes(id)
  const anime = id.includes('anime') || id === 'digital-art-4x' || id === 'hfa2k-4x'
  const Icon =
    id === baseModel.image
      ? Zap
      : id === animeVideo
        ? Clapperboard
        : anime
          ? Paintbrush
          : temporal
            ? id === 'nanovsr-5.4m'
              ? Sparkles
              : Layers
            : ImageIcon
  const color = temporal
    ? 'bg-indigo-50 text-indigo-600 dark:bg-indigo-500/15 dark:text-indigo-300'
    : anime
      ? 'bg-amber-50 text-amber-600 dark:bg-amber-500/15 dark:text-amber-300'
      : 'bg-sky-50 text-sky-600 dark:bg-sky-500/15 dark:text-sky-300'
  return (
    <div className={'grid h-10 w-10 shrink-0 place-items-center rounded-xl ' + color}>
      <Icon size={20} />
    </div>
  )
}

function ModelRow({
  id,
  entry,
  selected,
  canUse,
  external,
  alias
}: {
  id: string
  entry?: ManagedModel
  selected: boolean
  canUse: boolean
  external?: boolean
  alias?: string
}) {
  const [confirm, setConfirm] = useState(false)
  const install = useModelStore((s) => s.install)
  const remove = useModelStore((s) => s.remove)
  const cancel = useModelStore((s) => s.cancel)
  const select = useModelStore((s) => s.select)
  const video = useWorkbenchStore((s) => s.modelKind === 'video')
  const progress = useModelStore((s) => s.transfers[id])
  const busy = useWorkbenchStore((s) =>
    s.tasks.some((t) => t.model === id && (t.status === 'running' || t.status === 'queued'))
  )
  const inUse = useWorkbenchStore((s) =>
    ['image', 'video'].some((k) => s.settings.toolOptions[k + '-upscale']?.model === id)
  )
  const installed = Boolean(entry?.installedVersion)
  const damaged = entry?.state === 'damaged'
  const update = entry?.state === 'update'
  const percent = progress ? Math.min(100, Math.floor((progress.received * 100) / progress.total)) : 0
  const downloadLabel = damaged ? '修复' : update ? '更新' : '下载'
  const meta = entry
    ? [
        installed ? 'v' + entry.installedVersion : 'v' + entry.version,
        update ? '可更新至 v' + entry.version : null,
        formatBytes(entry.bytes),
        damaged ? '文件损坏' : installed ? '已下载' : null
      ]
        .filter(Boolean)
        .join(' · ')
    : null
  return (
    <div data-model={id} className={'px-5 py-4 ' + (selected ? 'bg-indigo-50/50 dark:bg-indigo-500/10' : '')}>
      <div className="flex items-center gap-3.5">
        <ModelIcon id={id} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="break-all text-sm font-semibold text-slate-900 dark:text-slate-100">
              {title(id)}
            </span>
            {video && (
              <span className="rounded-md bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                {TEMPORAL_MODELS.includes(id) ? '多帧' : '逐帧'}
              </span>
            )}
            {entry ? (
              <span
                className={
                  'text-[11px] tabular-nums ' +
                  (damaged
                    ? 'text-red-500'
                    : update
                      ? 'text-indigo-500'
                      : 'text-slate-500 dark:text-slate-400')
                }
              >
                {meta}
              </span>
            ) : (
              !external && (
                <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-500 dark:bg-slate-800 dark:text-slate-300">
                  内置
                </span>
              )
            )}
            {busy && <span className="text-[11px] text-amber-600 dark:text-amber-400">任务使用中</span>}
          </div>
          <p className={'mt-1 leading-5 ' + muted}>{models[id]?.[1] ?? '本机 NCNN 模型'}</p>
          {alias && !installed && (
            <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
              本机已有 {title(alias)}，可免下载使用。
            </p>
          )}
          {progress && (
            <div className="mt-2 flex items-center gap-3">
              <div
                role="progressbar"
                aria-label={title(id) + ' 下载进度'}
                aria-valuenow={percent}
                className="h-1.5 max-w-64 min-w-12 flex-1 overflow-hidden rounded-full bg-slate-200 dark:bg-slate-700"
              >
                <div className="h-full rounded-full bg-indigo-500" style={{ width: percent + '%' }} />
              </div>
              <span className="text-[11px] whitespace-nowrap text-indigo-600 tabular-nums dark:text-indigo-300">
                {percent === 100
                  ? '正在校验'
                  : percent + '% · ' + formatBytes(progress.received) + ' / ' + formatBytes(progress.total)}
              </span>
            </div>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {progress ? (
            <button type="button" className={action} onClick={() => void cancel(id)}>
              <X size={14} />
              取消下载
            </button>
          ) : (
            <>
              {selected ? (
                <span className="inline-flex items-center gap-1 text-xs font-semibold text-indigo-600 dark:text-indigo-300">
                  <Check size={15} />
                  {alias ? '正在用本机版' : '当前使用'}
                </span>
              ) : canUse && !damaged ? (
                <button type="button" className={action} onClick={() => void select(id)}>
                  使用此模型
                </button>
              ) : alias ? (
                <button type="button" className={action} onClick={() => void select(alias)}>
                  使用本机版
                </button>
              ) : null}
              {entry && entry.state !== 'installed' && (
                <button
                  type="button"
                  disabled={busy}
                  className={update ? primary : action}
                  onClick={() => void install(id)}
                >
                  <Download size={14} />
                  {downloadLabel}
                </button>
              )}
              {entry && installed && !confirm && (
                <button
                  type="button"
                  disabled={busy}
                  className="rounded-lg p-2 text-slate-400 hover:bg-red-50 hover:text-red-600 disabled:opacity-40 dark:hover:bg-red-950/50"
                  aria-label={'删除 ' + title(id)}
                  title="删除本机下载的模型"
                  onClick={() => setConfirm(true)}
                >
                  <Trash2 size={15} />
                </button>
              )}
            </>
          )}
        </div>
      </div>
      {confirm && (
        <div
          role="alertdialog"
          aria-label={'确认删除 ' + title(id)}
          className="mt-3 flex items-center justify-between gap-3 rounded-xl bg-red-50 p-3 text-xs leading-5 text-red-800 dark:bg-red-950/40 dark:text-red-200"
        >
          <p>
            删除本机的 {title(id)}，释放 {formatBytes(entry?.installedBytes)}？
            {inUse ? '使用它的工具将切回内置模型。' : '之后可以重新下载。'}
          </p>
          <div className="flex shrink-0 gap-2">
            <button
              type="button"
              className={action + ' text-slate-700 dark:text-slate-200'}
              onClick={() => setConfirm(false)}
            >
              取消
            </button>
            <button
              type="button"
              disabled={busy}
              className="rounded-lg bg-red-600 px-3 py-2 font-medium text-white disabled:opacity-50"
              onClick={() => {
                setConfirm(false)
                void remove(id)
              }}
            >
              确认删除
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

export function ModelCenter() {
  const { library, checking, checked, error, check, reload, openFolder } = useModelStore()
  const kind = useWorkbenchStore((s) => s.modelKind)
  const openModels = useWorkbenchStore((s) => s.openModels)
  const openTool = useWorkbenchStore((s) => s.openTool)
  const settings = useWorkbenchStore((s) => s.settings)
  const deps = useWorkbenchStore((s) => s.dependencies)
  const { id: current, choices } = currentModel(kind, settings, deps, library)
  const video = kind === 'video'
  const label = video ? '视频' : '图片'
  const packages = new Map(library.entries.map((m) => [m.id, m]))
  const listed = video ? [...TEMPORAL_MODELS, animeVideo, ...stills] : [...stills, animeVideo]
  const local = choices.filter(
    (id) =>
      !listed.includes(id) && !listed.some((known) => packages.has(known) && externalAliases[known] === id)
  )
  const total = library.entries.reduce((bytes, m) => bytes + m.installedBytes, 0)
  const downloaded = library.entries.filter((m) => m.installedVersion).length
  const updates = library.entries.filter((m) => m.state === 'update').length
  useEffect(() => {
    void reload()
  }, [reload])
  function row(id: string, external = false) {
    const entry = packages.get(id)
    if (!entry && !choices.includes(id)) return null
    const alias = externalAliases[id]
    return (
      <ModelRow
        key={id}
        id={id}
        selected={(current === id || current === alias) && choices.includes(current)}
        canUse={choices.includes(id)}
        entry={entry}
        external={external}
        alias={choices.includes(alias) ? alias : undefined}
      />
    )
  }
  function tab(key: UpscaleKind) {
    const Icon = key === 'image' ? ImageIcon : Film
    return (
      <button
        type="button"
        aria-pressed={kind === key}
        onClick={() => openModels(key)}
        className={
          'inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-medium transition ' +
          (kind === key
            ? 'bg-white text-indigo-600 shadow-sm dark:bg-slate-700 dark:text-indigo-300'
            : 'text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100')
        }
      >
        <Icon size={15} />
        {key === 'image' ? '图片模型' : '视频模型'}
      </button>
    )
  }
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-5xl space-y-5 px-7 py-7">
        <header className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-xl font-semibold tracking-tight">超分模型</h2>
            <p className={'mt-1.5 ' + muted}>按需下载，离线使用。图片和视频始终在本机处理。</p>
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              className={action}
              title={library.directory}
              disabled={!library.directory}
              onClick={() => void openFolder()}
            >
              <FolderOpen size={15} />
              打开模型目录
            </button>
            <button type="button" className={primary} disabled={checking} onClick={() => void check()}>
              <RefreshCw size={14} className={checking ? 'animate-spin' : ''} />
              {checking ? '检查中…' : '检查更新'}
            </button>
          </div>
        </header>
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
          <div className="flex items-center gap-2.5">
            <a
              href={MODEL_REPOSITORY}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-0.5 font-medium text-indigo-600 hover:underline dark:text-indigo-300"
            >
              ModelScope
              <ArrowUpRight size={13} />
            </a>
            <span className="h-3 border-l border-slate-300 dark:border-slate-700" />
            <span>
              已下载 {downloaded} / {library.entries.length} 个 · 占用 {formatBytes(total)}
            </span>
          </div>
          <span role="status" className="text-xs text-emerald-600 dark:text-emerald-400">
            {!error && (updates ? updates + ' 个模型可更新' : checked ? '已是最新版本' : '')}
          </span>
        </div>
        {error && (
          <div
            role="alert"
            className="flex items-center gap-2 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-800 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-300"
          >
            <AlertCircle size={16} className="shrink-0" />
            <span className="flex-1 break-all">{error}</span>
            <button type="button" aria-label="关闭提示" onClick={() => useModelStore.setState({ error: '' })}>
              <X size={15} />
            </button>
          </div>
        )}
        <div className="flex items-center justify-between gap-2">
          <div className="inline-flex rounded-xl bg-slate-200/70 p-1 dark:bg-slate-800">
            {tab('image')}
            {tab('video')}
          </div>
          <button
            type="button"
            className="flex items-center gap-1 text-xs font-medium text-indigo-600 hover:underline dark:text-indigo-300"
            onClick={() => openTool(kind + '-upscale')}
          >
            前往{label}超分
            <ArrowRight size={14} />
          </button>
        </div>
        <section key={kind} className={panel + ' divide-y divide-slate-100 dark:divide-slate-800'}>
          {listed.map((id) => row(id))}
        </section>
        {!!local.length && (
          <details
            key={kind + local.includes(current)}
            open={local.includes(current)}
            className={panel + ' group'}
          >
            <summary className="flex cursor-pointer list-none items-center gap-2 px-5 py-4">
              <ChevronDown size={16} className="-rotate-90 text-slate-400 group-open:rotate-0" />
              <span className="text-sm font-semibold">本机其他模型 · {local.length}</span>
              <span className={muted}>来自 Upscayl 或自定义目录 · 只读</span>
            </summary>
            <div className="divide-y divide-slate-100 border-t border-slate-100 dark:divide-slate-800 dark:border-slate-800">
              {local.map((id) => row(id, true))}
            </div>
          </details>
        )}
      </div>
    </div>
  )
}
