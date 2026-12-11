import { useState } from 'react'
import { UploadCloud } from 'lucide-react'
import type { DroppedFileInfo } from '@shared/core/task-types'

interface FileDropZoneProps {
  title: string
  subtitle: string
  acceptExtensions?: string[]
  multiple?: boolean
  compact?: boolean
  onFilesAdded: (files: DroppedFileInfo[]) => void
}

export function FileDropZone({
  title,
  subtitle,
  acceptExtensions,
  multiple = true,
  compact = false,
  onFilesAdded
}: FileDropZoneProps) {
  const [dragging, setDragging] = useState(false)

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault()
    setDragging(false)
    const rawFiles = Array.from(e.dataTransfer.files)
    if (rawFiles.length === 0) return
    const registered = await window.workbench.registerDroppedFiles(rawFiles, acceptExtensions)
    if (registered.length > 0) {
      onFilesAdded(multiple ? registered : [registered[0]])
    }
  }

  const handleClick = async () => {
    const picked = await window.workbench.openFilesDialog({
      title,
      extensions: acceptExtensions,
      multiple
    })
    if (picked.length > 0) {
      onFilesAdded(picked)
    }
  }

  return (
    <div
      onDragOver={(e) => {
        e.preventDefault()
        setDragging(true)
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => void handleDrop(e)}
      onClick={() => void handleClick()}
      className={`cursor-pointer rounded-2xl border-2 border-dashed text-center transition ${
        compact ? 'px-4 py-4' : 'px-6 py-10'
      } ${
        dragging
          ? 'border-indigo-500 bg-indigo-500/10'
          : 'border-slate-300/90 bg-white hover:border-indigo-400 hover:bg-indigo-50/30 dark:border-slate-700/90 dark:bg-slate-900/50 dark:hover:border-indigo-500/70'
      }`}
    >
      <div
        className={`mx-auto flex items-center justify-center rounded-xl bg-indigo-600/10 text-indigo-600 dark:bg-indigo-500/15 dark:text-indigo-400 ${
          compact ? 'h-8 w-8' : 'h-11 w-11'
        }`}
      >
        <UploadCloud className={compact ? 'h-4 w-4' : 'h-5 w-5'} />
      </div>
      <p className={`font-semibold text-slate-900 dark:text-slate-100 ${compact ? 'mt-2 text-xs' : 'mt-3 text-sm'}`}>
        {title}
      </p>
      <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">{subtitle}</p>
    </div>
  )
}
