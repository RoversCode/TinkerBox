import type { ReactNode } from 'react'
import { CheckCircle2, FolderOpen, RotateCcw } from 'lucide-react'
import type { OutputLocationMode } from '@shared/core/task-types'
import { useWorkbenchStore } from '@renderer/stores/workbench-store'
import {
  formatShortDirLabel,
  getOpenFolderLabel,
  getRevealFileLabel
} from '@renderer/utils/format'

interface CompletedSummary {
  count: number
  revealPath: string
  /** Optional custom completion copy (e.g. "裁切导出完成" / "已完成 2 份 PDF"). */
  label?: string
  /** If true, opens the folder directly (e.g. PDF export subfolder); otherwise highlights the file in Finder/Explorer. */
  openAsFolder?: boolean
}

interface WorkbenchActionFooterProps {
  outputMode: OutputLocationMode
  customOutputDir: string
  onOutputChange: (patch: {
    outputMode?: OutputLocationMode
    customOutputDir?: string
  }) => void
  completedSummary?: CompletedSummary | null
  children: ReactNode
}

/**
 * Unified pinned action footer shared by Audio, Image, and PDF workbenches:
 * - Always displays where output files will be saved without needing to scroll
 * - Allows 1-click folder picking and 1-click reset back to source directory
 * - Surfaces a prominent 1-click "Reveal in Finder / Explorer" bar immediately after completion
 */
export function WorkbenchActionFooter({
  outputMode,
  customOutputDir,
  onOutputChange,
  completedSummary,
  children
}: WorkbenchActionFooterProps) {
  const platform = useWorkbenchStore((s) => s.appInfo?.platform)
  const isCustom = outputMode === 'custom-dir' && customOutputDir.trim().length > 0

  const handlePickOutputDir = async () => {
    const dir = await window.workbench.openDirectoryDialog(
      '选择输出文件夹',
      customOutputDir || undefined
    )
    if (dir) {
      onOutputChange({ outputMode: 'custom-dir', customOutputDir: dir })
    }
  }

  const handleOpenResult = () => {
    if (!completedSummary?.revealPath) return
    if (completedSummary.openAsFolder) {
      void window.workbench.openPath(completedSummary.revealPath)
    } else {
      void window.workbench.revealInFolder(completedSummary.revealPath)
    }
  }

  return (
    <div className="space-y-2.5 border-t border-slate-200/80 bg-white/90 p-4 dark:border-slate-800/80 dark:bg-slate-950/90">
      {/* Pinned output location strip (always visible without scrolling) */}
      <div className="flex items-center justify-between gap-2 rounded-lg bg-slate-100/80 px-2.5 py-1.5 text-[11px] dark:bg-slate-900">
        <div className="flex min-w-0 items-center gap-1.5 text-slate-600 dark:text-slate-300">
          <FolderOpen className="h-3.5 w-3.5 shrink-0 text-slate-400" />
          <span className="shrink-0 text-slate-400">保存到</span>
          <span
            title={isCustom ? customOutputDir : '与原始文件保存在同一个文件夹中'}
            className="truncate font-medium text-slate-700 dark:text-slate-200"
          >
            {isCustom ? formatShortDirLabel(customOutputDir) : '源文件同目录'}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {isCustom && (
            <button
              type="button"
              title="恢复保存到源文件同目录"
              onClick={() => onOutputChange({ outputMode: 'source-dir' })}
              className="rounded p-1 text-slate-400 transition hover:bg-slate-200/70 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
            >
              <RotateCcw className="h-3 w-3" />
            </button>
          )}
          <button
            type="button"
            onClick={() => void handlePickOutputDir()}
            className="rounded px-1.5 py-0.5 font-medium text-indigo-600 transition hover:bg-indigo-50 dark:text-indigo-400 dark:hover:bg-indigo-950/50"
          >
            更改
          </button>
        </div>
      </div>

      {/* Prominent 1-click reveal button right after tasks complete */}
      {completedSummary && completedSummary.count > 0 && completedSummary.revealPath && (
        <button
          type="button"
          onClick={handleOpenResult}
          className="flex w-full items-center justify-between gap-2 rounded-xl border border-emerald-300/90 bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-800 transition hover:bg-emerald-100 dark:border-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-200 dark:hover:bg-emerald-950"
        >
          <span className="flex items-center gap-1.5">
            <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
            <span>
              {completedSummary.label ??
                `已完成 ${completedSummary.count > 1 ? `${completedSummary.count} 个文件` : '1 个文件'}`}
            </span>
          </span>
          <span className="flex items-center gap-1 rounded-lg bg-emerald-600 px-2 py-1 text-[11px] font-semibold text-white shadow-xs">
            <FolderOpen className="h-3 w-3" />
            <span>
              {completedSummary.openAsFolder
                ? getOpenFolderLabel(platform)
                : getRevealFileLabel(platform)}
            </span>
          </span>
        </button>
      )}

      {children}
    </div>
  )
}
