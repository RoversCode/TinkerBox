import { RotateCcw, X } from 'lucide-react'

interface UndoClearBannerProps {
  message: string
  onUndo: () => void
  onDismiss: () => void
}

/**
 * Non-blocking inline undo strip shown briefly after clearing a workbench queue,
 * paired with ConfirmClearButton so destructive queue wipes are always reversible.
 */
export function UndoClearBanner({ message, onUndo, onDismiss }: UndoClearBannerProps) {
  return (
    <div className="mb-3 flex items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs shadow-xs dark:border-slate-700 dark:bg-slate-900">
      <span className="text-slate-600 dark:text-slate-300">{message}</span>
      <div className="flex shrink-0 items-center gap-1.5">
        <button
          type="button"
          onClick={onUndo}
          className="inline-flex items-center gap-1 rounded-lg bg-indigo-50 px-2.5 py-1 font-semibold text-indigo-600 transition hover:bg-indigo-100 dark:bg-indigo-950/60 dark:text-indigo-300 dark:hover:bg-indigo-950"
        >
          <RotateCcw className="h-3 w-3" />
          <span>撤销清空</span>
        </button>
        <button
          type="button"
          onClick={onDismiss}
          title="关闭提示"
          className="rounded-lg p-1 text-slate-400 transition hover:bg-slate-100 hover:text-slate-600 dark:hover:bg-slate-800"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  )
}
