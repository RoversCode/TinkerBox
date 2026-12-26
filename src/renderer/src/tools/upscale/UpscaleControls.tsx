import { useState } from 'react'
import { Boxes, FolderOpen, RefreshCw, Settings2, X } from 'lucide-react'
import {
  nativeScale,
  TEMPORAL_MODELS,
  type UpscaleOptions,
  type VideoUpscaleOptions
} from '@shared/tools/upscale/manifest'
import { useWorkbenchStore } from '@renderer/stores/workbench-store'
import { useModelStore } from '@renderer/stores/model-store'
import { models } from './model-labels'
import { OutputStrategyBar } from '@renderer/components/workbench/OutputStrategyBar'

const selectClass =
  'w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs outline-none focus:border-indigo-400 dark:border-slate-700 dark:bg-slate-950'
const subtle = 'text-[11px] leading-relaxed text-slate-500 dark:text-slate-400'
const section = 'space-y-2 border-b border-slate-200 pb-4 dark:border-slate-800'
type Patch = Partial<UpscaleOptions>

export function UpscaleControls({
  options,
  change,
  available,
  missing
}: {
  options: UpscaleOptions
  change: (patch: Patch) => void
  available: string[]
  missing: string[]
}) {
  const refresh = useWorkbenchStore((s) => s.refreshDependencies)
  const openModels = useWorkbenchStore((s) => s.openModels)
  const refreshModels = useModelStore((s) => s.reload)
  const openSettings = useWorkbenchStore((s) => s.setActiveSettings)
  const folder = useWorkbenchStore((s) => s.settings.upscaleModelsDir)
  const update = useWorkbenchStore((s) => s.updateSettings)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [advanced, setAdvanced] = useState(false)
  const scale = nativeScale(options.model)
  async function reload(dir?: string) {
    setBusy(true)
    setError('')
    try {
      if (dir !== undefined) await update({ upscaleModelsDir: dir })
      await Promise.all([refresh(), refreshModels()])
    } catch (err) {
      setError(String(err))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5 text-xs">
      {!!missing.length && (
        <div className="space-y-1 rounded-xl bg-amber-50 p-3 leading-5 text-amber-800 dark:bg-amber-900/25 dark:text-amber-300">
          <p>缺少 {missing.join('、')}。请检查本机安装和模型文件。</p>
          <button type="button" className="font-semibold underline" onClick={openSettings}>
            打开设置与环境
          </button>
        </div>
      )}
      <section className={section}>
        <div className="flex items-center justify-between">
          <label className="font-semibold" htmlFor={'model-' + ('format' in options ? 'image' : 'video')}>
            超分模型
          </label>
          <button
            type="button"
            title="重新检测模型"
            onClick={() => void reload()}
            disabled={busy}
            className="flex items-center gap-1 text-[11px] text-slate-500 hover:text-indigo-500 dark:text-slate-400"
          >
            {available.length} 个本地模型 <RefreshCw size={12} className={busy ? 'animate-spin' : ''} />
          </button>
        </div>
        <select
          id={'model-' + ('format' in options ? 'image' : 'video')}
          className={selectClass}
          value={options.model}
          onChange={(e) => {
            const model = e.target.value
            change({ model, scale: Math.min(nativeScale(model), options.scale) as UpscaleOptions['scale'] })
          }}
        >
          {!available.includes(options.model) && (
            <option disabled value={options.model}>
              模型不可用，请重新选择
            </option>
          )}
          {available.map((id) => (
            <option key={id} value={id}>
              {models[id]?.[0] ?? id}
            </option>
          ))}
        </select>
        <p className={subtle}>{models[options.model]?.[1] ?? '使用本地 NCNN 模型，请确认模型与引擎兼容。'}</p>
        <button
          type="button"
          onClick={() => openModels('format' in options ? 'image' : 'video')}
          className="inline-flex items-center gap-1.5 text-xs font-medium text-indigo-600 hover:underline dark:text-indigo-400"
        >
          <Boxes size={14} />
          管理与下载模型
        </button>
      </section>
      <section className={section}>
        <h3 className="font-semibold">放大倍率</h3>
        <div className="grid grid-cols-3 gap-2">
          {([2, 3, 4] as const).map((factor) => (
            <button
              key={factor}
              type="button"
              aria-pressed={factor === options.scale}
              disabled={factor > scale}
              onClick={() => change({ scale: factor })}
              className={
                'rounded-lg border py-2 text-sm font-semibold transition disabled:opacity-30 ' +
                (options.scale === factor
                  ? 'border-indigo-500 bg-indigo-50 text-indigo-600 dark:bg-indigo-500/15 dark:text-indigo-300'
                  : 'border-slate-200 hover:border-indigo-400 dark:border-slate-700')
              }
            >
              {factor}×
            </button>
          ))}
        </div>
        <p className={subtle}>
          {'format' in options
            ? '按宽高等比放大，保留原始文件。'
            : TEMPORAL_MODELS.includes(options.model)
              ? '以 7 帧为一组推理，按原时间轴导出。'
              : '逐帧超分，维持原有时间轴。快速运动的画面可尝试多帧模型。'}
        </p>
      </section>
      {'format' in options ? (
        <section className={section}>
          <label className="block space-y-2">
            <span className="font-semibold">图片格式</span>
            <select
              className={selectClass}
              value={options.format}
              onChange={(e) => change({ format: e.target.value as typeof options.format })}
            >
              <option value="png">PNG · 无损透明</option>
              <option value="jpeg">JPG · 透明处填白</option>
              <option value="webp">WebP · 保留透明</option>
            </select>
          </label>
          {options.format !== 'png' && (
            <label className="flex items-center gap-2 py-1">
              质量{' '}
              <input
                type="range"
                className="min-w-0 flex-1 accent-indigo-600"
                min={1}
                max={100}
                value={options.quality}
                onChange={(e) => change({ quality: Number(e.target.value) })}
              />
              {options.quality}
            </label>
          )}
          <label className="flex items-center gap-2 pt-1">
            <input
              type="checkbox"
              className="accent-indigo-600"
              checked={options.tta}
              onChange={(e) => change({ tta: e.target.checked })}
            />
            多方向推理（TTA，较慢）
          </label>
        </section>
      ) : (
        <section className={section}>
          <label className="block space-y-2">
            <span className="font-semibold">视频质量 · MP4</span>
            <select
              className={selectClass}
              value={options.quality}
              onChange={(e) => change({ quality: e.target.value as VideoUpscaleOptions['quality'] })}
            >
              <option value="high">高画质 · 文件较大</option>
              <option value="balanced">均衡 · 推荐</option>
              <option value="compact">小体积 · 压缩优先</option>
            </select>
          </label>
          <label className="flex items-center gap-2 pt-1">
            <input
              type="checkbox"
              className="accent-indigo-600"
              checked={options.keepAudio}
              onChange={(e) => change({ keepAudio: e.target.checked })}
            />
            保留音轨
          </label>
          <label className="flex items-center gap-2 pt-1">
            <input
              type="checkbox"
              className="accent-indigo-600"
              checked={options.stabilize}
              onChange={(e) => change({ stabilize: e.target.checked })}
            />
            轻度帧间降噪
          </label>
          {options.stabilize && <p className={subtle}>减少静态区域的闪烁，快速运动时可能出现拖影。</p>}
        </section>
      )}
      <section className="space-y-3">
        <button
          type="button"
          aria-expanded={advanced}
          onClick={() => setAdvanced(!advanced)}
          className="flex w-full items-center gap-1.5 font-medium text-slate-600 hover:text-indigo-500 dark:text-slate-300"
        >
          <Settings2 size={14} />
          更多设置<span className="ml-auto text-slate-400">{advanced ? '收起' : '展开'}</span>
        </button>
        {advanced && (
          <>
            <OutputStrategyBar {...options} hideLocation embedded onChange={change} />
            <div className="space-y-1.5">
              <button
                type="button"
                onClick={async () => {
                  const chosen = await window.workbench.openDirectoryDialog(
                    '选择 NCNN 模型目录',
                    folder || undefined
                  )
                  if (chosen) await reload(chosen)
                }}
                className="flex items-center gap-1.5 font-medium text-indigo-600 dark:text-indigo-400"
              >
                <FolderOpen size={14} />
                添加自定义模型目录
              </button>
              {folder && (
                <div className="flex gap-1 text-slate-500">
                  <span className="flex-1 truncate" title={folder}>
                    {folder}
                  </span>
                  <button title="移除自定义目录" onClick={() => void reload('')}>
                    <X size={14} />
                  </button>
                </div>
              )}
              <p className={subtle}>读取同名 .param 和 .bin 文件，图片与视频共用。请只使用可信的模型。</p>
            </div>
          </>
        )}
        {error && <p className="text-red-500">{error}</p>}
      </section>
    </div>
  )
}
