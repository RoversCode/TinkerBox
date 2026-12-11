import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  FolderOpen,
  KeyRound,
  Loader2,
  Lock,
  Music,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Settings,
  Sliders,
  Sparkles,
  Unlock,
  Upload,
  X
} from 'lucide-react'
import type { DroppedFileInfo, TaskRecord } from '@shared/core/task-types'
import {
  AUDIO_ACCEPT_EXTENSIONS,
  AudioProcessOptionsSchema,
  ENCRYPTED_AUDIO_EXTENSIONS,
  type AudioBitDepth,
  type AudioChannels,
  type AudioNamingPattern,
  type AudioOutputFormat,
  type AudioProbeResult,
  type AudioProcessOptions,
  type AudioSampleRate
} from '@shared/tools/audio-process/manifest'
import { ConfirmClearButton } from '@renderer/components/workbench/ConfirmClearButton'
import { FileDropZone } from '@renderer/components/workbench/FileDropZone'
import { OutputStrategyBar } from '@renderer/components/workbench/OutputStrategyBar'
import { UndoClearBanner } from '@renderer/components/workbench/UndoClearBanner'
import { WorkbenchActionFooter } from '@renderer/components/workbench/WorkbenchActionFooter'
import { useWorkbenchStore } from '@renderer/stores/workbench-store'
import {
  formatBytes,
  formatDuration,
  formatSampleRate,
  formatSavedDelta,
  getRevealFileLabel
} from '@renderer/utils/format'
import { AudioMiniPlayer, type AudioPreviewTrack } from './AudioMiniPlayer'
import { parseEKeyImportText } from '@shared/tools/audio-process/ekey-parser'

interface AudioQueueItem {
  id: string
  path: string
  name: string
  ext: string
  size: number
  isEncryptedHint: boolean
  probe?: AudioProbeResult
  lastTaskId?: string
}

type QueueFilter = 'all' | 'encrypted' | 'standard'

const ENCRYPTED_EXT_SET = new Set<string>(ENCRYPTED_AUDIO_EXTENSIONS)

const FORMAT_OPTIONS: Array<{
  value: AudioOutputFormat
  label: string
  shortLabel: string
  lossless: boolean
  supportsCover: boolean
  supportsVbr: boolean
}> = [
  { value: 'mp3', label: 'MP3 (LAME · 通用兼容性最佳)', shortLabel: 'MP3', lossless: false, supportsCover: true, supportsVbr: true },
  { value: 'flac', label: 'FLAC (无损压缩 · 推荐归档)', shortLabel: 'FLAC', lossless: true, supportsCover: true, supportsVbr: false },
  { value: 'aac', label: 'M4A / AAC (高音质低体积)', shortLabel: 'M4A/AAC', lossless: false, supportsCover: true, supportsVbr: false },
  { value: 'wav', label: 'WAV (无压缩 PCM · 专业剪辑)', shortLabel: 'WAV', lossless: true, supportsCover: false, supportsVbr: false },
  { value: 'opus', label: 'Opus (极高压缩效率)', shortLabel: 'Opus', lossless: false, supportsCover: false, supportsVbr: false },
  { value: 'ogg', label: 'OGG Vorbis (开源有损)', shortLabel: 'OGG', lossless: false, supportsCover: false, supportsVbr: true },
  { value: 'alac', label: 'ALAC / M4A (Apple 无损)', shortLabel: 'ALAC', lossless: true, supportsCover: true, supportsVbr: false },
  { value: 'aiff', label: 'AIFF (无压缩 PCM · macOS)', shortLabel: 'AIFF', lossless: true, supportsCover: true, supportsVbr: false }
]

const SAMPLE_RATE_OPTIONS: Array<{ value: AudioSampleRate; label: string }> = [
  { value: 'original', label: '保持原采样率' },
  { value: 8000, label: '8 kHz（电话语音）' },
  { value: 12000, label: '12 kHz' },
  { value: 16000, label: '16 kHz（清晰语音）' },
  { value: 22050, label: '22.05 kHz' },
  { value: 24000, label: '24 kHz' },
  { value: 32000, label: '32 kHz' },
  { value: 44100, label: '44.1 kHz（CD 标准）' },
  { value: 48000, label: '48 kHz（视频 / 专业标准）' },
  { value: 88200, label: '88.2 kHz（高解析）' },
  { value: 96000, label: '96 kHz（Hi-Res）' },
  { value: 192000, label: '192 kHz（母带级）' }
]

const BITRATE_PRESETS = [64, 96, 128, 192, 256, 320] as const

interface QuickPreset {
  id: string
  label: string
  patch: Partial<AudioProcessOptions>
}

const QUICK_PRESETS: QuickPreset[] = [
  {
    id: 'mp3-320',
    label: '车载/通用 MP3 320k',
    patch: {
      workflowMode: 'convert',
      format: 'mp3',
      bitrateMode: 'cbr',
      bitrateKbps: 320,
      sampleRate: 44100,
      channels: 'original'
    }
  },
  {
    id: 'flac-cd',
    label: 'CD 无损 FLAC',
    patch: {
      workflowMode: 'convert',
      format: 'flac',
      bitDepth: '16',
      flacCompression: 5,
      sampleRate: 44100,
      channels: 'original'
    }
  },
  {
    id: 'aac-256',
    label: '移动设备 AAC 256k',
    patch: {
      workflowMode: 'convert',
      format: 'aac',
      bitrateKbps: 256,
      sampleRate: 'original',
      channels: 'original'
    }
  },
  {
    id: 'wav-48-24',
    label: '剪辑母带 WAV 48k/24b',
    patch: {
      workflowMode: 'convert',
      format: 'wav',
      bitDepth: '24',
      sampleRate: 48000,
      channels: 2
    }
  },
  {
    id: 'opus-podcast',
    label: '语音瘦身 Opus 64k',
    patch: {
      workflowMode: 'convert',
      format: 'opus',
      bitrateKbps: 64,
      sampleRate: 48000,
      channels: 1
    }
  }
]

function createInitialOptions(
  saved: Record<string, unknown> | undefined,
  defaults: {
    outputMode: AudioProcessOptions['outputMode']
    customOutputDir: string
    conflictPolicy: AudioProcessOptions['conflictPolicy']
  }
): AudioProcessOptions {
  const parsed = AudioProcessOptionsSchema.safeParse({
    outputMode: defaults.outputMode,
    customOutputDir: defaults.customOutputDir,
    conflictPolicy: defaults.conflictPolicy,
    ...(saved ?? {})
  })
  const data = parsed.success ? parsed.data : AudioProcessOptionsSchema.parse({})
  if (data.format !== 'wav' && data.bitDepth === '32f') {
    return { ...data, bitDepth: 'original' }
  }
  return data
}

function isPresetActive(options: AudioProcessOptions, preset: QuickPreset): boolean {
  for (const [key, value] of Object.entries(preset.patch)) {
    if (options[key as keyof AudioProcessOptions] !== value) {
      return false
    }
  }
  return true
}

function findMatchedEKey(item: AudioQueueItem, ekeyMap: Record<string, string>): string | undefined {
  const normalized = new Map<string, string>()
  for (const [k, v] of Object.entries(ekeyMap)) {
    const tk = k.trim().toLowerCase()
    const tv = v.trim()
    if (tk && tv) normalized.set(tk, tv)
  }
  if (normalized.size === 0) return undefined

  const candidates = [item.path, item.name, ...(item.probe?.ekeyLookupKeys ?? [])]
  for (const key of candidates) {
    const hit = normalized.get(key.trim().toLowerCase())
    if (hit) return hit
  }
  return undefined
}

export function AudioProcessTool() {
  const settings = useWorkbenchStore((s) => s.settings)
  const dependencies = useWorkbenchStore((s) => s.dependencies)
  const tasks = useWorkbenchStore((s) => s.tasks)
  const platform = useWorkbenchStore((s) => s.appInfo?.platform)
  const commandPaletteOpen = useWorkbenchStore((s) => s.commandPaletteOpen)
  const taskDrawerOpen = useWorkbenchStore((s) => s.taskDrawerOpen)
  const isActiveTool = useWorkbenchStore(
    (s) => s.activeView === 'tool' && s.activeToolId === 'audio-process'
  )
  const pendingCount = useWorkbenchStore(
    (s) => s.pendingToolFiles['audio-process']?.length ?? 0
  )
  const consumePendingFiles = useWorkbenchStore((s) => s.consumePendingFiles)
  const saveToolOptions = useWorkbenchStore((s) => s.saveToolOptions)
  const refreshDependencies = useWorkbenchStore((s) => s.refreshDependencies)
  const setActiveSettings = useWorkbenchStore((s) => s.setActiveSettings)

  const [options, setOptions] = useState<AudioProcessOptions>(() =>
    createInitialOptions(settings.toolOptions['audio-process'], {
      outputMode: settings.defaultOutputMode,
      customOutputDir: settings.defaultOutputDir,
      conflictPolicy: settings.defaultConflictPolicy
    })
  )

  const [items, setItems] = useState<AudioQueueItem[]>([])
  const itemsRef = useRef<AudioQueueItem[]>([])
  itemsRef.current = items
  const [filter, setFilter] = useState<QueueFilter>('all')
  const [submitting, setSubmitting] = useState(false)
  const [recheckingDeps, setRecheckingDeps] = useState(false)
  const [moreSettingsOpen, setMoreSettingsOpen] = useState(false)
  const [bitrateDraft, setBitrateDraft] = useState(() => String(options.bitrateKbps))

  useEffect(() => {
    setBitrateDraft(String(options.bitrateKbps))
  }, [options.bitrateKbps])

  // Non-blocking undo buffer for queue clear
  const [clearedSnapshot, setClearedSnapshot] = useState<AudioQueueItem[] | null>(null)
  const clearUndoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  // Session-only external EKey mapping (Tier B support)
  const [ekeyMap, setEkeyMap] = useState<Record<string, string>>({})
  const [ekeyPanelOpen, setEkeyPanelOpen] = useState(false)
  const [ekeyDraftText, setEkeyDraftText] = useState('')
  const [ekeyNotice, setEkeyNotice] = useState<{ ok: boolean; text: string } | null>(null)
  const ekeyFileInputRef = useRef<HTMLInputElement | null>(null)

  // Bottom mini player state (track metadata is derived live from items + taskMap)
  const [previewTarget, setPreviewTarget] = useState<{
    itemId: string
    variant: 'source' | 'output'
  } | null>(null)
  const [miniPlayerPlaying, setMiniPlayerPlaying] = useState(false)
  const [togglePlaySignal, setTogglePlaySignal] = useState(0)

  const ffmpegDep = dependencies.find((d) => d.id === 'ffmpeg')
  const ffmpegAvailable = Boolean(ffmpegDep?.available)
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
    (patch: Partial<AudioProcessOptions>) => {
      setOptions((prev) => {
        const next = { ...prev, ...patch }
        // 32-bit Float is WAV-only; reset cleanly when switching away from WAV so UI & backend never diverge
        if (next.format !== 'wav' && next.bitDepth === '32f') {
          next.bitDepth = 'original'
        }
        const persistable = { ...next }
        delete persistable.ekeyMap
        void saveToolOptions('audio-process', persistable)
        return next
      })
    },
    [saveToolOptions]
  )

  const probeAudioItem = useCallback((itemId: string, filePath: string) => {
    void window.workbench
      .probeAudio(filePath)
      .then((probe) => {
        setItems((prev) =>
          prev.map((entry) => (entry.id === itemId ? { ...entry, probe } : entry))
        )
        if (probe.unlockability === 'needs-ekey') {
          setEkeyPanelOpen(true)
        }
      })
      .catch(() => {
        // Leave probe undefined; backend will surface detailed error on execution
      })
  }, [])

  const addFiles = useCallback(
    (files: DroppedFileInfo[]) => {
      if (files.length === 0) return

      const currentItems = itemsRef.current
      const existingPaths = new Set(currentItems.map((i) => i.path))
      const newlyAdded: AudioQueueItem[] = []
      for (const file of files) {
        if (existingPaths.has(file.path)) continue
        existingPaths.add(file.path)
        const ext = file.ext.toLowerCase()
        newlyAdded.push({
          id: `${file.path}::${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          path: file.path,
          name: file.name,
          ext,
          size: file.size,
          isEncryptedHint: ENCRYPTED_EXT_SET.has(ext)
        })
      }

      if (newlyAdded.length === 0) return

      dismissUndoBanner()
      const wasEmpty = currentItems.length === 0
      setItems((prev) => {
        const seen = new Set(prev.map((i) => i.path))
        const deduped = newlyAdded.filter((n) => !seen.has(n.path))
        return deduped.length > 0 ? [...prev, ...deduped] : prev
      })

      // Smart workflow auto-suggestion when dropping into an empty queue:
      // If all dropped files are standard audio, auto-switch to 'convert' so user doesn't hit skipped tasks.
      if (wasEmpty && !newlyAdded.some((f) => f.isEncryptedHint)) {
        updateOptions({ workflowMode: 'convert' })
      }

      for (const item of newlyAdded) {
        probeAudioItem(item.id, item.path)
      }
    },
    [updateOptions, dismissUndoBanner, probeAudioItem]
  )

  // Consume files routed from Home Smart Drop
  useEffect(() => {
    if (pendingCount === 0) return
    const pending = consumePendingFiles('audio-process')
    if (pending.length > 0) {
      addFiles(pending)
    }
  }, [pendingCount, consumePendingFiles, addFiles])

  const taskMap = useMemo(() => {
    const map = new Map<string, TaskRecord>()
    for (const t of tasks) {
      map.set(t.id, t)
    }
    return map
  }, [tasks])

  const encryptedCount = useMemo(
    () => items.filter((i) => i.probe?.isEncrypted ?? i.isEncryptedHint).length,
    [items]
  )
  const standardCount = items.length - encryptedCount
  const showQueueFilter = encryptedCount > 0 && standardCount > 0
  const onlyStandardQueue = items.length > 0 && encryptedCount === 0
  const needsEKeyCount = useMemo(
    () =>
      items.filter(
        (i) => i.probe?.unlockability === 'needs-ekey' && !findMatchedEKey(i, ekeyMap)
      ).length,
    [items, ekeyMap]
  )

  // Reset filter automatically when queue no longer mixes encrypted & standard files
  useEffect(() => {
    if (!showQueueFilter && filter !== 'all') {
      setFilter('all')
    }
  }, [showQueueFilter, filter])

  // If queue only contains plain audio files, unlock-only is a no-op — switch cleanly to convert
  useEffect(() => {
    if (onlyStandardQueue && options.workflowMode === 'unlock-only') {
      updateOptions({ workflowMode: 'convert' })
    }
  }, [onlyStandardQueue, options.workflowMode, updateOptions])

  const filteredItems = useMemo(() => {
    if (filter === 'encrypted') {
      return items.filter((i) => i.probe?.isEncrypted ?? i.isEncryptedHint)
    }
    if (filter === 'standard') {
      return items.filter((i) => !(i.probe?.isEncrypted ?? i.isEncryptedHint))
    }
    return items
  }, [items, filter])

  const activeFormatMeta = useMemo(
    () => FORMAT_OPTIONS.find((f) => f.value === options.format) ?? FORMAT_OPTIONS[0],
    [options.format]
  )

  // Suggest lossless direct unlock when user is in convert mode with same embedded container & neutral audio settings
  const losslessDirectTip = useMemo(() => {
    if (
      options.workflowMode !== 'convert' ||
      items.length === 0 ||
      standardCount > 0 ||
      options.sampleRate !== 'original' ||
      options.channels !== 'original' ||
      options.normalizeLoudness
    ) {
      return null
    }
    const allMatchContainer = items.every((item) => {
      const p = item.probe
      if (!p || !p.isEncrypted || !p.detectedContainer) return false
      const unlockable =
        p.unlockability === 'ready' ||
        (p.unlockability === 'needs-ekey' && Boolean(findMatchedEKey(item, ekeyMap)))
      if (!unlockable) return false
      return p.detectedContainer === options.format
    })
    if (!allMatchContainer) return null
    return options.format.toUpperCase()
  }, [
    options.workflowMode,
    options.format,
    options.sampleRate,
    options.channels,
    options.normalizeLoudness,
    items,
    standardCount,
    ekeyMap
  ])

  const moreSettingsBadges = useMemo(() => {
    const badges: Array<{ label: string; warn?: boolean }> = []
    if (options.workflowMode === 'convert') {
      if (options.channels === 1) badges.push({ label: '单声道' })
      if (options.channels === 2) badges.push({ label: '立体声' })
      if (options.normalizeLoudness) badges.push({ label: '响度均衡' })
      if (!options.preserveMetadata) badges.push({ label: '去标签' })
      if (activeFormatMeta.supportsCover && !options.preserveCover) {
        badges.push({ label: '去封面' })
      }
      if (!options.copyLyrics) badges.push({ label: '不复制歌词' })
    }
    if (options.namingPattern !== 'original') badges.push({ label: '按标签命名' })
    if (options.filenameSuffix.trim().length > 0) badges.push({ label: '自定义后缀' })
    if (options.conflictPolicy === 'overwrite') badges.push({ label: '重名覆盖', warn: true })
    if (options.conflictPolicy === 'skip') badges.push({ label: '跳过重名' })
    return badges
  }, [options, activeFormatMeta.supportsCover])

  const sampleRateWarning = useMemo(() => {
    if (options.workflowMode !== 'convert') return null
    if (options.format === 'opus') {
      const validOpus = new Set(['original', 8000, 12000, 16000, 24000, 48000])
      if (!validOpus.has(options.sampleRate)) {
        return 'Opus 规范仅支持 8/12/16/24/48 kHz，转码时将自动重采样至最接近的合法档位（如 48 kHz）。'
      }
      if (options.sampleRate === 'original') {
        return 'Opus 遇到 44.1 kHz / 96 kHz 源文件时将自动重采样至 48 kHz，保证转码稳定。'
      }
    }
    if (options.format === 'mp3') {
      if (typeof options.sampleRate === 'number' && options.sampleRate > 48000) {
        return 'MP3 (LAME) 最高支持 48 kHz，转码时将自动钳制至 48 kHz。'
      }
    }
    if (options.format === 'aac') {
      if (typeof options.sampleRate === 'number' && options.sampleRate > 96000) {
        return 'AAC 最高支持 96 kHz，转码时将自动钳制至 96 kHz。'
      }
    }
    if (options.format === 'ogg' && options.bitrateMode === 'cbr') {
      if (typeof options.sampleRate === 'number' && options.sampleRate > 48000) {
        return 'OGG CBR 模式最高支持 48 kHz（高采样率请切至动态 VBR），转码时将自动钳制至 48 kHz。'
      }
    }
    return null
  }, [options.workflowMode, options.format, options.sampleRate, options.bitrateMode])

  const handleAddFiles = async () => {
    const picked = await window.workbench.openFilesDialog({
      title: '添加音频或加密音乐文件',
      extensions: AUDIO_ACCEPT_EXTENSIONS,
      multiple: true
    })
    addFiles(picked)
  }

  const handleRemoveItem = (id: string) => {
    setItems((prev) => prev.filter((i) => i.id !== id))
    if (previewTarget?.itemId === id) {
      setPreviewTarget(null)
    }
  }

  const handleRecheckDeps = async () => {
    setRecheckingDeps(true)
    try {
      await refreshDependencies(true)
    } finally {
      setRecheckingDeps(false)
    }
  }

  const handleImportEKeyText = (raw: string) => {
    const res = parseEKeyImportText(raw)
    if (res.count === 0) {
      setEkeyNotice({ ok: false, text: res.error ?? '未识别到有效 EKey' })
      return
    }
    setEkeyMap((prev) => ({ ...prev, ...res.entries }))
    setEkeyNotice({ ok: true, text: `已导入 ${res.count} 条外部 EKey 映射` })
    setEkeyDraftText('')
  }

  const handleEKeyFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    const text = await file.text()
    handleImportEKeyText(text)
  }

  const handleClearQueue = () => {
    if (items.length === 0) return
    const snapshot = [...items]
    setItems([])
    setPreviewTarget(null)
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
    setItems(restored)
    dismissUndoBanner()
    for (const item of restored) {
      if (!item.probe) {
        probeAudioItem(item.id, item.path)
      }
    }
  }

  const handleOpenPreview = (item: AudioQueueItem, variant: 'source' | 'output' = 'source') => {
    const task = item.lastTaskId ? taskMap.get(item.lastTaskId) : undefined
    const hasOutput = Boolean(
      task?.status === 'completed' && !task.artifact?.skipped && task.outputPath
    )
    const targetVariant = variant === 'output' && hasOutput ? 'output' : 'source'
    if (previewTarget?.itemId === item.id && previewTarget.variant === targetVariant) {
      setTogglePlaySignal((n) => n + 1)
      return
    }
    setPreviewTarget({
      itemId: item.id,
      variant: targetVariant
    })
  }

  const activePreviewTrack = useMemo<AudioPreviewTrack | null>(() => {
    if (!previewTarget) return null
    const item = items.find((i) => i.id === previewTarget.itemId)
    if (!item) return null
    const task = item.lastTaskId ? taskMap.get(item.lastTaskId) : undefined
    const outputPath =
      task?.status === 'completed' && !task.artifact?.skipped ? task.outputPath : undefined
    const title = item.probe?.tags?.title
      ? item.probe.tags.artist
        ? `${item.probe.tags.title} - ${item.probe.tags.artist}`
        : item.probe.tags.title
      : item.name
    const isEncrypted = item.probe?.isEncrypted ?? item.isEncryptedHint
    const sourceLabel = item.probe?.isEncrypted
      ? item.probe.encryptedLabel ?? '加密音频'
      : (item.probe?.detectedContainer ?? item.ext.replace(/^\./, '')).toUpperCase()
    const outputFormat =
      typeof task?.artifact?.extra?.outputFormat === 'string'
        ? task.artifact.extra.outputFormat.toUpperCase()
        : undefined
    return {
      itemId: item.id,
      title,
      coverDataUrl: item.probe?.coverDataUrl,
      sourcePath: item.path,
      outputPath,
      sourceLabel,
      outputLabel:
        outputFormat ??
        (options.workflowMode === 'convert' ? options.format.toUpperCase() : '还原无损'),
      isEncrypted,
      ekey: findMatchedEKey(item, ekeyMap)
    }
  }, [previewTarget, items, taskMap, options.workflowMode, options.format, ekeyMap])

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

  const completedSummary = useMemo(() => {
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
  }, [items, taskMap])

  const handleStartBatch = async () => {
    if (startableItems.length === 0 || submitting) return
    if (options.workflowMode === 'convert' && !ffmpegAvailable) return

    setSubmitting(true)
    try {
      const hasEKeys = Object.keys(ekeyMap).length > 0
      const modeTitle =
        options.workflowMode === 'unlock-only'
          ? '音频解锁'
          : `音频转 ${options.format.toUpperCase()}`

      const batchItems = [...startableItems]
      const payloads = batchItems.map((item) => ({
        toolId: 'audio-process',
        title: `${modeTitle} · ${item.name}`,
        inputPath: item.path,
        options: {
          ...options,
          ekeyMap: hasEKeys ? ekeyMap : undefined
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

  const allCompleted =
    items.length > 0 &&
    runningCount === 0 &&
    completedSummary !== null &&
    completedSummary.count === items.length
  const ekeyTotalCount = Object.keys(ekeyMap).length
  const showEKeyPanel = needsEKeyCount > 0 || ekeyTotalCount > 0
  const canStart =
    startableItems.length > 0 &&
    !submitting &&
    (options.workflowMode === 'unlock-only' || ffmpegAvailable)

  const startBatchRef = useRef(handleStartBatch)
  startBatchRef.current = handleStartBatch

  useEffect(() => {
    if (!isActiveTool) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        (e.metaKey || e.ctrlKey) &&
        e.key === 'Enter' &&
        !commandPaletteOpen &&
        !taskDrawerOpen &&
        canStart
      ) {
        e.preventDefault()
        void startBatchRef.current()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [isActiveTool, canStart, commandPaletteOpen, taskDrawerOpen])

  const commitBitrateDraft = () => {
    const raw = bitrateDraft.trim()
    const val = Number(raw)
    if (raw !== '' && Number.isFinite(val)) {
      const clamped = Math.max(32, Math.min(512, Math.round(val)))
      updateOptions({ bitrateKbps: clamped })
      setBitrateDraft(String(clamped))
    } else {
      setBitrateDraft(String(options.bitrateKbps))
    }
  }

  return (
    <div className="flex h-full flex-col overflow-hidden">
      {/* Sub-header mode switch */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200/80 bg-white/70 px-5 py-2.5 dark:border-slate-800/80 dark:bg-slate-950/60">
        {onlyStandardQueue ? (
          <div className="flex items-center gap-1.5 rounded-xl border border-slate-200 bg-slate-100/80 px-3 py-1.5 text-xs font-medium text-indigo-600 dark:border-slate-800 dark:bg-slate-900 dark:text-indigo-400">
            <Sliders className="h-3.5 w-3.5" />
            <span>普通音频转码</span>
          </div>
        ) : (
          <div className="flex rounded-xl border border-slate-200 bg-slate-100/80 p-0.5 dark:border-slate-800 dark:bg-slate-900">
            <button
              type="button"
              onClick={() => updateOptions({ workflowMode: 'unlock-only' })}
              className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                options.workflowMode === 'unlock-only'
                  ? 'bg-white text-indigo-600 shadow-xs dark:bg-slate-800 dark:text-indigo-400'
                  : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
              }`}
            >
              <Unlock className="h-3.5 w-3.5" />
              <span>仅解锁还原（无损直出）</span>
            </button>
            <button
              type="button"
              onClick={() => updateOptions({ workflowMode: 'convert' })}
              className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                options.workflowMode === 'convert'
                  ? 'bg-white text-indigo-600 shadow-xs dark:bg-slate-800 dark:text-indigo-400'
                  : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
              }`}
            >
              <Sliders className="h-3.5 w-3.5" />
              <span>格式转码（自定义参数）</span>
            </button>
          </div>
        )}

        <div className="flex items-center gap-2">
          {showQueueFilter && (
            <div className="hidden rounded-lg border border-slate-200 bg-slate-50 p-0.5 text-[11px] sm:flex dark:border-slate-800 dark:bg-slate-900">
              {(
                [
                  ['all', `全部 (${items.length})`],
                  ['encrypted', `加密 (${encryptedCount})`],
                  ['standard', `普通 (${standardCount})`]
                ] as Array<[QueueFilter, string]>
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setFilter(key)}
                  className={`rounded-md px-2 py-1 font-medium transition ${
                    filter === key
                      ? 'bg-white text-indigo-600 shadow-xs dark:bg-slate-800 dark:text-indigo-400'
                      : 'text-slate-500 hover:text-slate-800 dark:text-slate-400'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          )}

          <button
            type="button"
            onClick={() => void handleAddFiles()}
            className="flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition hover:border-indigo-300 hover:text-indigo-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>添加音频</span>
          </button>

          <ConfirmClearButton
            count={items.length}
            disabled={runningCount > 0}
            onConfirm={handleClearQueue}
          />
        </div>
      </div>

      {/* Main split workspace */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Left queue + mini player */}
        <div className="flex min-w-0 flex-1 flex-col gap-3 overflow-hidden p-5">
          {clearedSnapshot && (
            <UndoClearBanner
              message={`已清空 ${clearedSnapshot.length} 个音频文件`}
              onUndo={handleUndoClear}
              onDismiss={dismissUndoBanner}
            />
          )}

          {items.length === 0 ? (
            <div className="flex flex-1 items-center justify-center">
              <div className="w-full max-w-xl">
                <FileDropZone
                  title="拖入加密音乐、音频文件或整个音乐文件夹"
                  subtitle="支持网易云 NCM/UC · QQ/Moo QMC/MFLAC/MGG/TM · 酷狗 KGM/VPR · 酷我 KWM · 虾米 XM · 喜马拉雅 X2M/X3M · 以及 MP3/FLAC/WAV/M4A/Opus/OGG/ALAC/AIFF"
                  acceptExtensions={AUDIO_ACCEPT_EXTENSIONS}
                  onFilesAdded={addFiles}
                />
              </div>
            </div>
          ) : (
            <>
              <FileDropZone
                compact
                title="继续拖入更多加密音乐或音频文件加入队列"
                subtitle="100% 本地离线处理 · 支持直接拖入客户端下载目录"
                acceptExtensions={AUDIO_ACCEPT_EXTENSIONS}
                onFilesAdded={addFiles}
              />

              <div className="min-h-0 flex-1 overflow-y-auto rounded-2xl border border-slate-200/80 bg-white dark:border-slate-800 dark:bg-slate-900/60">
                <div className="divide-y divide-slate-200/70 dark:divide-slate-800/70">
                  {filteredItems.map((item) => {
                    const task = item.lastTaskId ? taskMap.get(item.lastTaskId) : undefined
                    const probe = item.probe
                    const isEnc = probe?.isEncrypted ?? item.isEncryptedHint
                    const matchedEKey = findMatchedEKey(item, ekeyMap)
                    const needsEKey = probe?.unlockability === 'needs-ekey' && !matchedEKey
                    const unsupported = probe?.unlockability === 'unsupported-drm'
                    const delta =
                      task?.status === 'completed' &&
                      task.artifact &&
                      !task.artifact.skipped &&
                      task.artifact.outputSize !== undefined
                        ? formatSavedDelta(task.artifact.inputSize, task.artifact.outputSize)
                        : null
                    const isPlayingThis = previewTarget?.itemId === item.id

                    const displayTitle = probe?.tags?.title
                      ? probe.tags.artist
                        ? `${probe.tags.title} - ${probe.tags.artist}`
                        : probe.tags.title
                      : item.name

                    return (
                      <div
                        key={item.id}
                        className={`flex items-center gap-3.5 px-4 py-3 transition hover:bg-slate-50/80 dark:hover:bg-slate-800/40 ${
                          isPlayingThis ? 'bg-indigo-50/40 dark:bg-indigo-950/20' : ''
                        }`}
                      >
                        {/* Cover + play/pause preview button */}
                        <button
                          type="button"
                          disabled={needsEKey || unsupported}
                          onClick={() => handleOpenPreview(item, 'source')}
                          title={
                            needsEKey
                              ? '导入外部 EKey 后即可试听'
                              : isPlayingThis && miniPlayerPlaying
                                ? '点击暂停试听'
                                : '点击试听音频'
                          }
                          className={`group relative flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-xl border bg-indigo-50/80 text-indigo-600 transition hover:border-indigo-400 disabled:cursor-not-allowed disabled:opacity-60 dark:bg-indigo-950/40 dark:text-indigo-400 ${
                            isPlayingThis
                              ? 'border-indigo-500 ring-2 ring-indigo-500/20'
                              : 'border-slate-200/80 dark:border-slate-700'
                          }`}
                        >
                          {probe?.coverDataUrl ? (
                            <img
                              src={probe.coverDataUrl}
                              alt={item.name}
                              className="h-full w-full object-cover"
                            />
                          ) : (
                            <Music className="h-4 w-4" />
                          )}
                          {!needsEKey && !unsupported && (
                            <span
                              className={`absolute inset-0 flex items-center justify-center bg-slate-950/45 text-white transition ${
                                isPlayingThis && miniPlayerPlaying
                                  ? 'opacity-100'
                                  : 'opacity-0 group-hover:opacity-100'
                              }`}
                            >
                              {isPlayingThis && miniPlayerPlaying ? (
                                <Pause className="h-4 w-4" />
                              ) : (
                                <Play className="h-4 w-4 translate-x-0.5" />
                              )}
                            </span>
                          )}
                        </button>

                        {/* Metadata & status */}
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <p className="truncate text-sm font-medium text-slate-900 dark:text-slate-100">
                              {displayTitle}
                            </p>

                            {/* Encryption / Format badge */}
                            {isEnc ? (
                              needsEKey ? (
                                <span
                                  title={probe?.unlockHint}
                                  className="inline-flex shrink-0 items-center gap-1 rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-amber-700 dark:text-amber-300"
                                >
                                  <AlertTriangle className="h-2.5 w-2.5" />
                                  {probe?.encryptedLabel ?? '加密'} · 需外部 EKey
                                </span>
                              ) : unsupported ? (
                                <span
                                  title={probe?.unlockHint}
                                  className="inline-flex shrink-0 items-center gap-1 rounded bg-rose-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-rose-600 dark:text-rose-400"
                                >
                                  {probe?.encryptedLabel ?? '加密'} · 暂不支持
                                </span>
                              ) : (
                                <span className="inline-flex shrink-0 items-center gap-1 rounded bg-indigo-500/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-indigo-700 dark:text-indigo-300">
                                  <Lock className="h-2.5 w-2.5" />
                                  {probe?.encryptedLabel ?? item.ext.replace(/^\./, '').toUpperCase()}
                                  {probe?.detectedContainer
                                    ? ` → ${probe.detectedContainer.toUpperCase()}`
                                    : ''}
                                  {matchedEKey ? ' · 已配密钥' : ''}
                                </span>
                              )
                            ) : (
                              <span className="shrink-0 rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] font-medium text-slate-600 uppercase dark:bg-slate-800 dark:text-slate-300">
                                {(probe?.detectedContainer ?? item.ext.replace(/^\./, '')).toUpperCase()}
                                {probe?.sampleRate ? ` · ${formatSampleRate(probe.sampleRate)}` : ''}
                                {probe?.bitDepth ? ` · ${probe.bitDepth}bit` : ''}
                                {probe?.bitrateKbps ? ` · ${probe.bitrateKbps}k` : ''}
                              </span>
                            )}
                          </div>

                          {/* Subtitle / technical details / task status */}
                          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                            {probe?.tags?.title && (
                              <span className="max-w-44 truncate text-[11px] text-slate-400">
                                {item.name}
                              </span>
                            )}
                            {probe?.durationSec !== undefined && (
                              <span className="font-mono text-[11px]">
                                {formatDuration(probe.durationSec)}
                              </span>
                            )}
                            <span>{formatBytes(item.size)}</span>

                            {task?.status === 'running' || task?.status === 'queued' ? (
                              <span className="flex items-center gap-1 text-indigo-600 dark:text-indigo-400">
                                <Loader2 className="h-3 w-3 animate-spin" />
                                <span>
                                  {task.progress.message ?? '处理中…'}
                                  {task.progress.percent > 0 ? ` (${task.progress.percent}%)` : ''}
                                </span>
                              </span>
                            ) : task?.status === 'completed' && task.artifact ? (
                              task.artifact.skipped ? (
                                <span className="text-amber-600 dark:text-amber-400">
                                  {typeof task.artifact.extra?.skipReason === 'string'
                                    ? task.artifact.extra.skipReason
                                    : '已跳过（目标文件已存在）'}
                                </span>
                              ) : (
                                <>
                                  <span>→</span>
                                  <span className="font-semibold text-slate-700 dark:text-slate-200">
                                    {typeof task.artifact.extra?.outputFormat === 'string'
                                      ? `${task.artifact.extra.outputFormat.toUpperCase()} · `
                                      : ''}
                                    {formatBytes(task.artifact.outputSize)}
                                  </span>
                                  {delta && (
                                    <span
                                      className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                                        delta.positive
                                          ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                                          : 'bg-slate-200/80 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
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
                            ) : needsEKey && probe?.unlockHint ? (
                              <span className="text-amber-600 dark:text-amber-400">
                                {probe.unlockHint}
                              </span>
                            ) : unsupported && probe?.unlockHint ? (
                              <span className="text-rose-500">{probe.unlockHint}</span>
                            ) : (
                              <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-500 dark:bg-slate-800 dark:text-slate-400">
                                {options.workflowMode === 'unlock-only' ? '待解锁' : '待转码'}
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

                        {/* Row actions */}
                        <div className="flex shrink-0 items-center gap-1.5">
                          {task?.status === 'completed' &&
                            !task.artifact?.skipped &&
                            task.outputPath && (
                              <>
                                <button
                                  type="button"
                                  onClick={() => handleOpenPreview(item, 'output')}
                                  title="A/B 对比试听转换结果"
                                  className="rounded-lg px-2 py-1 text-[11px] font-medium text-indigo-600 transition hover:bg-indigo-50 dark:text-indigo-400 dark:hover:bg-indigo-950/40"
                                >
                                  试听对比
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
                                <span className="h-4 w-px bg-slate-200 dark:bg-slate-800" />
                              </>
                            )}
                          <button
                            type="button"
                            disabled={task?.status === 'running' || task?.status === 'queued'}
                            onClick={() => handleRemoveItem(item.id)}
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
            </>
          )}

          {previewTarget && activePreviewTrack && (
            <AudioMiniPlayer
              track={activePreviewTrack}
              activeVariant={
                previewTarget.variant === 'output' && activePreviewTrack.outputPath
                  ? 'output'
                  : 'source'
              }
              isActiveView={isActiveTool}
              togglePlaySignal={togglePlaySignal}
              onPlayingChange={setMiniPlayerPlaying}
              onVariantChange={(variant) =>
                setPreviewTarget((prev) => (prev ? { ...prev, variant } : null))
              }
              onClose={() => setPreviewTarget(null)}
            />
          )}
        </div>

        {/* Right parameter sidebar */}
        <aside className="flex w-84 shrink-0 flex-col border-l border-slate-200/80 bg-white dark:border-slate-800/80 dark:bg-slate-950/80">
          <div className="flex-1 space-y-4 overflow-y-auto p-4">
            {/* FFmpeg missing guide (only in convert mode; unlock-only never needs FFmpeg) */}
            {options.workflowMode === 'convert' && !ffmpegAvailable && (
              <div className="rounded-xl border border-amber-300/80 bg-amber-50/90 p-3.5 text-xs text-amber-900 dark:border-amber-800/80 dark:bg-amber-950/40 dark:text-amber-200">
                <div className="flex items-start gap-2">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
                  <div className="space-y-1.5">
                    <p className="font-semibold">未检测到 FFmpeg 引擎</p>
                    <p className="leading-relaxed text-amber-800/90 dark:text-amber-300/90">
                      格式转码与采样率/码率调节依赖 FFmpeg。「仅解锁还原」模式不受影响，可直接无损剥壳。
                    </p>
                    <div className="flex flex-wrap gap-1.5 pt-1">
                      <button
                        type="button"
                        onClick={setActiveSettings}
                        className="inline-flex items-center gap-1 rounded-lg bg-amber-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-amber-500"
                      >
                        <Settings className="h-3 w-3" />
                        前往设置指定路径
                      </button>
                      <button
                        type="button"
                        disabled={recheckingDeps}
                        onClick={() => void handleRecheckDeps()}
                        className="inline-flex items-center gap-1 rounded-lg border border-amber-300 bg-white px-2.5 py-1 text-[11px] font-medium text-amber-800 hover:bg-amber-100 disabled:opacity-50 dark:border-amber-700 dark:bg-slate-900 dark:text-amber-200"
                      >
                        <RefreshCw className={`h-3 w-3 ${recheckingDeps ? 'animate-spin' : ''}`} />
                        重新探测
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* Smart lossless tip when source stream already matches chosen format */}
            {losslessDirectTip && (
              <div className="flex items-center justify-between gap-2 rounded-xl border border-indigo-200/90 bg-indigo-50/80 px-3 py-2.5 text-[11px] text-indigo-900 dark:border-indigo-900/70 dark:bg-indigo-950/40 dark:text-indigo-200">
                <div className="flex min-w-0 items-start gap-1.5">
                  <Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0 text-indigo-500" />
                  <span className="leading-snug">
                    原文件内嵌已是 <strong>{losslessDirectTip}</strong>，直出可零损耗秒解
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => updateOptions({ workflowMode: 'unlock-only' })}
                  className="shrink-0 rounded-lg bg-indigo-600 px-2.5 py-1 text-[11px] font-semibold text-white transition hover:bg-indigo-500"
                >
                  无损直出
                </button>
              </div>
            )}

            {/* Mode-specific controls */}
            {options.workflowMode === 'unlock-only' ? (
              <div className="space-y-3 rounded-xl border border-slate-200/80 bg-slate-50/70 p-3.5 dark:border-slate-800 dark:bg-slate-900/60">
                <div className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                  无损解密直出设置
                </div>
                <p className="rounded-lg bg-indigo-50/80 px-2.5 py-2 text-[11px] leading-relaxed text-indigo-800 dark:bg-indigo-950/40 dark:text-indigo-300">
                  直接剥离加密壳并还原内嵌 MP3 / FLAC / OGG / M4A，零重新编码、零音质损失，无需 FFmpeg。
                </p>

                {standardCount > 0 && (
                  <p className="rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-[11px] text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-300">
                    队列中有 {standardCount} 个普通音频，仅解锁模式会自动跳过；如需转码请切「格式转码」。
                  </p>
                )}

                <label className="flex cursor-pointer items-center justify-between gap-2 pt-1">
                  <div>
                    <span className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                      回填歌曲元数据
                    </span>
                    <span className="block text-[10px] text-slate-400">
                      自动补齐歌名 / 歌手 / 专辑标签
                    </span>
                  </div>
                  <input
                    type="checkbox"
                    checked={options.preserveMetadata}
                    onChange={(e) => updateOptions({ preserveMetadata: e.target.checked })}
                    className="h-4 w-4 rounded accent-indigo-600"
                  />
                </label>

                <label className="flex cursor-pointer items-center justify-between gap-2">
                  <div>
                    <span className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                      嵌入内嵌专辑封面
                    </span>
                    <span className="block text-[10px] text-slate-400">
                      离线将文件自带封面写入 MP3 / FLAC
                    </span>
                  </div>
                  <input
                    type="checkbox"
                    checked={options.preserveCover}
                    onChange={(e) => updateOptions({ preserveCover: e.target.checked })}
                    className="h-4 w-4 rounded accent-indigo-600"
                  />
                </label>

                <label className="flex cursor-pointer items-center justify-between gap-2">
                  <div>
                    <span className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                      同步复制同名 .lrc 歌词
                    </span>
                    <span className="block text-[10px] text-slate-400">
                      导出到其他目录或重命名时自动随音频同步
                    </span>
                  </div>
                  <input
                    type="checkbox"
                    checked={options.copyLyrics}
                    onChange={(e) => updateOptions({ copyLyrics: e.target.checked })}
                    className="h-4 w-4 rounded accent-indigo-600"
                  />
                </label>
              </div>
            ) : (
              <div className="space-y-3 rounded-xl border border-slate-200/80 bg-slate-50/70 p-3.5 dark:border-slate-800 dark:bg-slate-900/60">
                <div className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                  编码格式与音频参数
                </div>

                {/* Quick scenario presets */}
                <div className="space-y-1.5">
                  <span className="block text-[11px] text-slate-500 dark:text-slate-400">
                    常用场景预设
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    {QUICK_PRESETS.map((preset) => {
                      const active = isPresetActive(options, preset)
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          onClick={() => updateOptions(preset.patch)}
                          className={`rounded-lg border px-2 py-1 text-[11px] font-medium transition ${
                            active
                              ? 'border-indigo-500 bg-indigo-50 text-indigo-700 dark:border-indigo-500 dark:bg-indigo-950/60 dark:text-indigo-300'
                              : 'border-slate-200 bg-white text-slate-600 hover:border-indigo-400 hover:text-indigo-600 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-300 dark:hover:border-indigo-500'
                          }`}
                        >
                          {preset.label}
                        </button>
                      )
                    })}
                  </div>
                </div>

                {/* Output format */}
                <label className="block space-y-1">
                  <span className="block text-[11px] text-slate-500 dark:text-slate-400">
                    目标音频格式
                  </span>
                  <select
                    value={options.format}
                    onChange={(e) =>
                      updateOptions({ format: e.target.value as AudioOutputFormat })
                    }
                    className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-800 outline-none focus:border-indigo-400 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
                  >
                    {FORMAT_OPTIONS.map((f) => (
                      <option key={f.value} value={f.value}>
                        {f.label}
                      </option>
                    ))}
                  </select>
                </label>

                {/* Lossy bitrate / VBR OR Lossless bit-depth / FLAC compression */}
                {!activeFormatMeta.lossless ? (
                  <div className="space-y-2 border-t border-slate-200/70 pt-2.5 dark:border-slate-800">
                    {activeFormatMeta.supportsVbr && (
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] text-slate-500 dark:text-slate-400">
                          码率控制模式
                        </span>
                        <div className="flex rounded-lg border border-slate-200 bg-white p-0.5 text-[11px] dark:border-slate-700 dark:bg-slate-950">
                          <button
                            type="button"
                            onClick={() => updateOptions({ bitrateMode: 'cbr' })}
                            className={`rounded-md px-2 py-0.5 font-medium ${
                              options.bitrateMode === 'cbr'
                                ? 'bg-indigo-600 text-white'
                                : 'text-slate-500'
                            }`}
                          >
                            固定 CBR
                          </button>
                          <button
                            type="button"
                            onClick={() => updateOptions({ bitrateMode: 'vbr' })}
                            className={`rounded-md px-2 py-0.5 font-medium ${
                              options.bitrateMode === 'vbr'
                                ? 'bg-indigo-600 text-white'
                                : 'text-slate-500'
                            }`}
                          >
                            动态 VBR
                          </button>
                        </div>
                      </div>
                    )}

                    {activeFormatMeta.supportsVbr && options.bitrateMode === 'vbr' ? (
                      options.format === 'mp3' ? (
                        <label className="block space-y-1">
                          <span className="block text-[11px] text-slate-500 dark:text-slate-400">
                            MP3 VBR 质量档位
                          </span>
                          <select
                            value={options.mp3VbrQuality}
                            onChange={(e) =>
                              updateOptions({ mp3VbrQuality: Number(e.target.value) })
                            }
                            className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800 outline-none focus:border-indigo-400 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
                          >
                            <option value={0}>V0 · 极致（~245 kbps）</option>
                            <option value={1}>V1 · 极高（~225 kbps）</option>
                            <option value={2}>V2 · 推荐均衡（~190 kbps）</option>
                            <option value={4}>V4 · 便携（~165 kbps）</option>
                            <option value={6}>V6 · 小体积（~115 kbps）</option>
                          </select>
                        </label>
                      ) : (
                        <div className="space-y-1">
                          <div className="flex items-center justify-between text-[11px]">
                            <span className="text-slate-500 dark:text-slate-400">
                              OGG Vorbis 质量等级
                            </span>
                            <span className="font-mono font-semibold text-indigo-600 dark:text-indigo-400">
                              q{options.oggQuality}
                            </span>
                          </div>
                          <input
                            type="range"
                            min={0}
                            max={10}
                            value={options.oggQuality}
                            onChange={(e) =>
                              updateOptions({ oggQuality: Number(e.target.value) })
                            }
                            className="w-full accent-indigo-600"
                          />
                        </div>
                      )
                    ) : (
                      <div className="space-y-2">
                        <div className="flex items-center justify-between text-[11px]">
                          <span className="text-slate-500 dark:text-slate-400">
                            目标码率 (kbps)
                          </span>
                          <input
                            type="number"
                            min={32}
                            max={512}
                            step={16}
                            value={bitrateDraft}
                            onChange={(e) => {
                              const raw = e.target.value
                              setBitrateDraft(raw)
                              const val = Number(raw)
                              if (raw.trim() !== '' && Number.isInteger(val) && val >= 32 && val <= 512) {
                                updateOptions({ bitrateKbps: val })
                              }
                            }}
                            onBlur={commitBitrateDraft}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                commitBitrateDraft()
                              }
                            }}
                            className="w-20 rounded-md border border-slate-200 bg-white px-2 py-0.5 text-right font-mono text-xs text-slate-800 outline-none focus:border-indigo-400 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
                          />
                        </div>
                        <div className="grid grid-cols-6 gap-1">
                          {BITRATE_PRESETS.map((br) => (
                            <button
                              key={br}
                              type="button"
                              onClick={() => updateOptions({ bitrateKbps: br })}
                              className={`rounded-md py-1 font-mono text-[10px] font-medium transition ${
                                options.bitrateKbps === br
                                  ? 'bg-indigo-600 text-white shadow-xs'
                                  : 'border border-slate-200 bg-white text-slate-600 hover:border-indigo-300 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-300'
                              }`}
                            >
                              {br}k
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="space-y-2 border-t border-slate-200/70 pt-2.5 dark:border-slate-800">
                    <label className="block space-y-1">
                      <span className="block text-[11px] text-slate-500 dark:text-slate-400">
                        采样位深 (Bit Depth)
                      </span>
                      <select
                        value={options.bitDepth}
                        onChange={(e) =>
                          updateOptions({ bitDepth: e.target.value as AudioBitDepth })
                        }
                        className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800 outline-none focus:border-indigo-400 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
                      >
                        <option value="original">保持原位深 / 自动</option>
                        <option value="16">16-bit（CD 标准）</option>
                        <option value="24">24-bit（Hi-Res 高解析）</option>
                        {options.format === 'wav' && (
                          <option value="32f">32-bit Float（专业后期浮点）</option>
                        )}
                      </select>
                    </label>

                    {options.format === 'flac' && (
                      <div className="space-y-1">
                        <div className="flex items-center justify-between text-[11px]">
                          <span className="text-slate-500 dark:text-slate-400">
                            FLAC 无损压缩等级
                          </span>
                          <span className="font-mono font-semibold text-indigo-600 dark:text-indigo-400">
                            Level {options.flacCompression}
                          </span>
                        </div>
                        <input
                          type="range"
                          min={0}
                          max={12}
                          value={options.flacCompression}
                          onChange={(e) =>
                            updateOptions({ flacCompression: Number(e.target.value) })
                          }
                          className="w-full accent-indigo-600"
                        />
                        <div className="flex justify-between text-[10px] text-slate-400">
                          <span>0 最快</span>
                          <span>5 均衡</span>
                          <span>12 最小体积</span>
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* Sample Rate */}
                <div className="border-t border-slate-200/70 pt-2.5 dark:border-slate-800">
                  <label className="block space-y-1">
                    <span className="block text-[11px] text-slate-500 dark:text-slate-400">
                      采样率 (Sample Rate)
                    </span>
                    <select
                      value={String(options.sampleRate)}
                      onChange={(e) => {
                        const raw = e.target.value
                        updateOptions({
                          sampleRate: (raw === 'original' ? 'original' : Number(raw)) as AudioSampleRate
                        })
                      }}
                      className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800 outline-none focus:border-indigo-400 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
                    >
                      {SAMPLE_RATE_OPTIONS.map((opt) => (
                        <option key={String(opt.value)} value={String(opt.value)}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                    {sampleRateWarning && (
                      <p className="text-[10px] leading-snug text-amber-600 dark:text-amber-400">
                        {sampleRateWarning}
                      </p>
                    )}
                  </label>
                </div>
              </div>
            )}

            {/* External EKey import — only shown when queue actually needs EKeys or user has keys loaded */}
            {showEKeyPanel && (
              <div className="rounded-xl border border-amber-200/80 bg-amber-50/40 dark:border-amber-900/50 dark:bg-amber-950/20">
                <button
                  type="button"
                  onClick={() => setEkeyPanelOpen((o) => !o)}
                  className="flex w-full items-center justify-between px-3.5 py-2.5 text-left"
                >
                  <div className="flex items-center gap-2">
                    <KeyRound className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400" />
                    <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                      外部 EKey 密钥映射
                    </span>
                    {ekeyTotalCount > 0 && (
                      <span className="rounded-full bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-600 dark:text-emerald-400">
                        {ekeyTotalCount} 条
                      </span>
                    )}
                    {needsEKeyCount > 0 && (
                      <span className="rounded-full bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-amber-700 dark:text-amber-300">
                        待补 {needsEKeyCount}
                      </span>
                    )}
                  </div>
                  {ekeyPanelOpen ? (
                    <ChevronUp className="h-3.5 w-3.5 text-slate-400" />
                  ) : (
                    <ChevronDown className="h-3.5 w-3.5 text-slate-400" />
                  )}
                </button>

                {ekeyPanelOpen && (
                  <div className="space-y-2.5 border-t border-amber-200/60 px-3.5 py-3 dark:border-amber-900/40">
                    <p className="text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">
                      用于解锁新版 QQ 音乐（STag / MusicEx）、酷我 v2、酷狗 v5 等外置密钥文件。支持导入 JSON 或 CSV（每行{' '}
                      <code className="rounded bg-slate-200/70 px-1 dark:bg-slate-800">
                        文件名,EKey
                      </code>
                      ）。
                    </p>

                    <input
                      ref={ekeyFileInputRef}
                      type="file"
                      accept=".json,.csv,.txt"
                      className="hidden"
                      onChange={(e) => void handleEKeyFileSelected(e)}
                    />

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => ekeyFileInputRef.current?.click()}
                        className="flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 transition hover:border-indigo-400 hover:text-indigo-600 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
                      >
                        <Upload className="h-3.5 w-3.5" />
                        <span>导入 JSON / CSV</span>
                      </button>
                      {ekeyTotalCount > 0 && (
                        <button
                          type="button"
                          onClick={() => {
                            setEkeyMap({})
                            setEkeyNotice(null)
                          }}
                          className="rounded-lg px-2 py-1.5 text-xs text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-950/40"
                        >
                          清空
                        </button>
                      )}
                    </div>

                    <textarea
                      rows={2}
                      value={ekeyDraftText}
                      onChange={(e) => setEkeyDraftText(e.target.value)}
                      placeholder={'也可直接粘贴映射，例如：\nsong.mflac,BASE64_EKEY'}
                      className="w-full rounded-lg border border-slate-200 bg-white p-2 font-mono text-[11px] text-slate-700 outline-none focus:border-indigo-400 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
                    />
                    {ekeyDraftText.trim() && (
                      <button
                        type="button"
                        onClick={() => handleImportEKeyText(ekeyDraftText)}
                        className="w-full rounded-lg bg-slate-800 py-1.5 text-xs font-medium text-white hover:bg-indigo-600 dark:bg-slate-700"
                      >
                        解析并载入密钥
                      </button>
                    )}

                    {ekeyNotice && (
                      <p
                        className={`text-[11px] ${
                          ekeyNotice.ok
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : 'text-rose-500'
                        }`}
                      >
                        {ekeyNotice.text}
                      </p>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* Progressive disclosure: secondary options collapsed by default so primary params + footer fit above the fold */}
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
                    <span className="text-[11px] text-slate-400">
                      {options.workflowMode === 'convert'
                        ? '声道 · 标签 · 响度 · 命名'
                        : '命名 · 重名处理'}
                    </span>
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
                  {options.workflowMode === 'convert' && (
                    <>
                      <label className="block space-y-1">
                        <span className="block text-[11px] text-slate-500 dark:text-slate-400">
                          声道布局 (Channels)
                        </span>
                        <select
                          value={String(options.channels)}
                          onChange={(e) => {
                            const raw = e.target.value
                            updateOptions({
                              channels: (raw === 'original' ? 'original' : Number(raw)) as AudioChannels
                            })
                          }}
                          className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800 outline-none focus:border-indigo-400 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
                        >
                          <option value="original">保持原声道</option>
                          <option value="2">立体声 (Stereo · 2.0)</option>
                          <option value="1">单声道 (Mono · 1.0)</option>
                        </select>
                      </label>

                      <div className="space-y-2.5 border-t border-slate-200/70 pt-2.5 dark:border-slate-800">
                        <label className="flex cursor-pointer items-center justify-between gap-2">
                          <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                            保留歌曲元数据标签
                          </span>
                          <input
                            type="checkbox"
                            checked={options.preserveMetadata}
                            onChange={(e) =>
                              updateOptions({ preserveMetadata: e.target.checked })
                            }
                            className="h-4 w-4 rounded accent-indigo-600"
                          />
                        </label>

                        {activeFormatMeta.supportsCover && (
                          <label className="flex cursor-pointer items-center justify-between gap-2">
                            <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                              保留 / 嵌入专辑封面
                            </span>
                            <input
                              type="checkbox"
                              checked={options.preserveCover}
                              onChange={(e) =>
                                updateOptions({ preserveCover: e.target.checked })
                              }
                              className="h-4 w-4 rounded accent-indigo-600"
                            />
                          </label>
                        )}

                        <label className="flex cursor-pointer items-center justify-between gap-2">
                          <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                            同步复制同名 .lrc 歌词
                          </span>
                          <input
                            type="checkbox"
                            checked={options.copyLyrics}
                            onChange={(e) => updateOptions({ copyLyrics: e.target.checked })}
                            className="h-4 w-4 rounded accent-indigo-600"
                          />
                        </label>

                        <label className="flex cursor-pointer items-center justify-between gap-2">
                          <div>
                            <span className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                              音量响度标准化 (EBU R128)
                            </span>
                            <span className="block text-[10px] text-slate-400">
                              统一多首歌曲听感音量（-16 LUFS）
                            </span>
                          </div>
                          <input
                            type="checkbox"
                            checked={options.normalizeLoudness}
                            onChange={(e) =>
                              updateOptions({ normalizeLoudness: e.target.checked })
                            }
                            className="h-4 w-4 rounded accent-indigo-600"
                          />
                        </label>
                      </div>
                    </>
                  )}

                  <label
                    className={`block space-y-1 ${
                      options.workflowMode === 'convert'
                        ? 'border-t border-slate-200/70 pt-2.5 dark:border-slate-800'
                        : ''
                    }`}
                  >
                    <span className="block text-[11px] text-slate-500 dark:text-slate-400">
                      输出命名规则
                    </span>
                    <select
                      value={options.namingPattern}
                      onChange={(e) =>
                        updateOptions({ namingPattern: e.target.value as AudioNamingPattern })
                      }
                      className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800 outline-none focus:border-indigo-400 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
                    >
                      <option value="original">沿用原文件名（默认）</option>
                      <option value="artist-title">歌手 - 歌名（无标签回退原名）</option>
                      <option value="title-artist">歌名 - 歌手（无标签回退原名）</option>
                    </select>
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
          </div>

          <WorkbenchActionFooter
            outputMode={options.outputMode}
            customOutputDir={options.customOutputDir}
            onOutputChange={(patch) => updateOptions(patch)}
            completedSummary={completedSummary}
          >
            <button
              type="button"
              disabled={!canStart}
              onClick={() => void handleStartBatch()}
              className="flex w-full items-center justify-center gap-2 rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {runningCount > 0 && startableItems.length === 0 ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span>正在处理 ({runningCount})…</span>
                </>
              ) : items.length === 0 ? (
                <>
                  {options.workflowMode === 'unlock-only' ? (
                    <Unlock className="h-4 w-4" />
                  ) : (
                    <Play className="h-4 w-4" />
                  )}
                  <span>请先添加音频文件</span>
                </>
              ) : options.workflowMode === 'unlock-only' ? (
                <>
                  <Unlock className="h-4 w-4" />
                  <span>
                    {startableItems.length === 1
                      ? allCompleted
                        ? '重新解锁'
                        : '开始解锁'
                      : allCompleted
                        ? `重新批量解锁 (${startableItems.length})`
                        : `开始批量解锁 (${startableItems.length})`}
                  </span>
                </>
              ) : (
                <>
                  <Play className="h-4 w-4" />
                  <span>
                    {startableItems.length === 1
                      ? allCompleted
                        ? `重新转 ${options.format.toUpperCase()}`
                        : `开始转 ${options.format.toUpperCase()}`
                      : allCompleted
                        ? `重新批量转 ${options.format.toUpperCase()} (${startableItems.length})`
                        : `开始批量转 ${options.format.toUpperCase()} (${startableItems.length})`}
                  </span>
                </>
              )}
            </button>
          </WorkbenchActionFooter>
        </aside>
      </div>
    </div>
  )
}
