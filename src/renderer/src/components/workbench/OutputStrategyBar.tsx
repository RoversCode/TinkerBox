import { FolderOpen } from 'lucide-react'
import type { ConflictPolicy, OutputLocationMode } from '@shared/core/task-types'

interface OutputStrategyBarProps {
  outputMode: OutputLocationMode
  customOutputDir: string
  conflictPolicy: ConflictPolicy
  filenameSuffix?: string
  showSuffix?: boolean
  /** Hide output location controls when WorkbenchActionFooter already pins them at the bottom. */
  hideLocation?: boolean
  /** Render flat without outer card container when nested inside a collapsible section. */
  embedded?: boolean
  onChange: (patch: {
    outputMode?: OutputLocationMode
    customOutputDir?: string
    conflictPolicy?: ConflictPolicy
    filenameSuffix?: string
  }) => void
}

export function OutputStrategyBar({
  outputMode,
  customOutputDir,
  conflictPolicy,
  filenameSuffix = '',
  showSuffix = false,
  hideLocation = false,
  embedded = false,
  onChange
}: OutputStrategyBarProps) {
  const handlePickDir = async () => {
    const dir = await window.workbench.openDirectoryDialog(
      '选择输出文件夹',
      customOutputDir || undefined
    )
    if (dir) {
      onChange({ outputMode: 'custom-dir', customOutputDir: dir })
    }
  }

  return (
    <div
      className={
        embedded
          ? 'space-y-3'
          : 'space-y-3 rounded-xl border border-slate-200/80 bg-slate-50/70 p-3.5 dark:border-slate-800 dark:bg-slate-900/60'
      }
    >
      {!embedded && (
        <div className="text-xs font-semibold text-slate-700 dark:text-slate-300">输出设置</div>
      )}

      <div className={hideLocation ? 'space-y-2.5' : 'grid grid-cols-1 gap-2.5 sm:grid-cols-2'}>
        {!hideLocation && (
          <label className="space-y-1">
            <span className="block text-[11px] text-slate-500 dark:text-slate-400">输出位置</span>
            <select
              value={outputMode}
              onChange={(e) =>
                onChange({ outputMode: e.target.value as OutputLocationMode })
              }
              className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800 outline-none focus:border-indigo-400 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
            >
              <option value="source-dir">源文件同目录</option>
              <option value="custom-dir">自定义目录</option>
            </select>
          </label>
        )}

        <label className="block space-y-1">
          <span className="block text-[11px] text-slate-500 dark:text-slate-400">重名处理</span>
          <select
            value={conflictPolicy}
            onChange={(e) =>
              onChange({ conflictPolicy: e.target.value as ConflictPolicy })
            }
            className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800 outline-none focus:border-indigo-400 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
          >
            <option value="auto-rename">自动递增序号</option>
            <option value="skip">跳过同名文件</option>
            <option value="overwrite">覆盖同名文件</option>
          </select>
        </label>
      </div>

      {conflictPolicy === 'overwrite' && (
        <p className="rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-[11px] text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-300">
          注意：将直接覆盖目标目录中的同名旧文件且不可恢复。
        </p>
      )}

      {!hideLocation && outputMode === 'custom-dir' && (
        <div className="flex items-center gap-2">
          <input
            readOnly
            value={customOutputDir || '未选择目录（将回退至源目录）'}
            className="flex-1 truncate rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-600 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-300"
          />
          <button
            type="button"
            onClick={() => void handlePickDir()}
            className="flex shrink-0 items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 transition hover:border-indigo-400 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
          >
            <FolderOpen className="h-3.5 w-3.5" />
            <span>选择</span>
          </button>
        </div>
      )}

      {showSuffix && (
        <label className="block space-y-1">
          <span className="block text-[11px] text-slate-500 dark:text-slate-400">
            输出文件名后缀（留空则沿用原名）
          </span>
          <input
            value={filenameSuffix}
            onChange={(e) => onChange({ filenameSuffix: e.target.value })}
            placeholder="例如 _compressed 或留空"
            className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800 outline-none focus:border-indigo-400 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
          />
        </label>
      )}
    </div>
  )
}
