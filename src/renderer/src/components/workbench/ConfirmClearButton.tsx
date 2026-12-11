import { useEffect, useState } from 'react'
import { Trash2 } from 'lucide-react'

interface ConfirmClearButtonProps {
  count: number
  requireConfirm?: boolean
  disabled?: boolean
  onConfirm: () => void
}

/**
 * Prevents accidental queue wipes without interrupting flow with a modal dialog.
 * Single-item queues without custom edits clear immediately (paired with an Undo banner);
 * multi-item queues or dirty edits require a second click within 4 seconds.
 */
export function ConfirmClearButton({
  count,
  requireConfirm,
  disabled = false,
  onConfirm
}: ConfirmClearButtonProps) {
  const [armed, setArmed] = useState(false)
  const needsTwoStep = requireConfirm ?? count >= 2

  useEffect(() => {
    if (!armed) return
    const timer = setTimeout(() => setArmed(false), 4000)
    return () => clearTimeout(timer)
  }, [armed])

  useEffect(() => {
    if (count === 0) setArmed(false)
  }, [count])

  if (count === 0) return null

  return (
    <button
      type="button"
      disabled={disabled}
      onBlur={() => setArmed(false)}
      onClick={() => {
        if (!needsTwoStep || armed) {
          setArmed(false)
          onConfirm()
        } else {
          setArmed(true)
        }
      }}
      className={`flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-medium transition disabled:opacity-50 ${
        armed
          ? 'bg-rose-600 text-white shadow-xs hover:bg-rose-500'
          : 'text-slate-500 hover:bg-rose-50 hover:text-rose-600 dark:text-slate-400 dark:hover:bg-rose-950/40 dark:hover:text-rose-400'
      }`}
    >
      <Trash2 className="h-3.5 w-3.5" />
      <span>{armed ? `再点确认清空 (${count})` : `清空 (${count})`}</span>
    </button>
  )
}
