import { useEffect, useRef, useState } from 'react'
import { Loader2, Music, Pause, Play, Volume2, VolumeX, X } from 'lucide-react'
import { useWorkbenchStore } from '@renderer/stores/workbench-store'
import { formatDuration } from '@renderer/utils/format'

export interface AudioPreviewTrack {
  itemId: string
  title: string
  subtitle?: string
  coverDataUrl?: string
  sourcePath: string
  outputPath?: string
  sourceLabel: string
  outputLabel?: string
  isEncrypted?: boolean
  ekey?: string
}

interface AudioMiniPlayerProps {
  track: AudioPreviewTrack
  activeVariant: 'source' | 'output'
  onVariantChange: (variant: 'source' | 'output') => void
  onClose: () => void
  isActiveView?: boolean
  togglePlaySignal?: number
  onPlayingChange?: (playing: boolean) => void
}

export function AudioMiniPlayer({
  track,
  activeVariant,
  onVariantChange,
  onClose,
  isActiveView = true,
  togglePlaySignal = 0,
  onPlayingChange
}: AudioMiniPlayerProps) {
  const audioRef = useRef<HTMLAudioElement | null>(null)
  const prevItemIdRef = useRef<string>(track.itemId)
  const lastToggleSignalRef = useRef<number>(togglePlaySignal)
  const isActiveViewRef = useRef<boolean>(isActiveView)
  isActiveViewRef.current = isActiveView
  const pendingSeekRef = useRef<number | null>(null)
  const shouldAutoPlayRef = useRef(true)
  const commandPaletteOpen = useWorkbenchStore((s) => s.commandPaletteOpen)
  const taskDrawerOpen = useWorkbenchStore((s) => s.taskDrawerOpen)

  const [loading, setLoading] = useState(true)
  const [playableUrl, setPlayableUrl] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [playing, setPlaying] = useState(false)
  const [currentTime, setCurrentTime] = useState(0)
  const [duration, setDuration] = useState(0)
  const [muted, setMuted] = useState(false)
  const [volume, setVolume] = useState(0.85)

  const targetPath =
    activeVariant === 'output' && track.outputPath ? track.outputPath : track.sourcePath

  useEffect(() => {
    let cancelled = false

    // Switching to a different track resets playback & seek state so newly clicked tracks always auto-play cleanly
    if (prevItemIdRef.current !== track.itemId) {
      prevItemIdRef.current = track.itemId
      shouldAutoPlayRef.current = true
      pendingSeekRef.current = null
      setCurrentTime(0)
      setDuration(0)
    }

    // Stop previous track immediately while preparing the new preview stream
    audioRef.current?.pause()
    setPlaying(false)
    setPlayableUrl(null)
    setLoading(true)
    setError(null)

    void window.workbench
      .prepareAudioPreview({
        filePath: targetPath,
        ekey: activeVariant === 'source' ? track.ekey : undefined
      })
      .then((res) => {
        if (cancelled) return
        setPlayableUrl(res.playableUrl)
        setLoading(false)
      })
      .catch((err) => {
        if (cancelled) return
        pendingSeekRef.current = null
        setPlayableUrl(null)
        setPlaying(false)
        setLoading(false)
        setError(err instanceof Error ? err.message : String(err))
      })

    return () => {
      cancelled = true
    }
  }, [track.itemId, targetPath, activeVariant, track.ekey])

  useEffect(() => {
    const el = audioRef.current
    if (!el) return
    el.volume = muted ? 0 : volume
  }, [muted, volume])

  useEffect(() => {
    onPlayingChange?.(playing)
  }, [playing, onPlayingChange])

  // Pause immediately and cancel pending autoplay when user navigates away from the audio tool
  useEffect(() => {
    if (!isActiveView) {
      shouldAutoPlayRef.current = false
      audioRef.current?.pause()
    }
  }, [isActiveView])

  useEffect(() => {
    const audioEl = audioRef.current
    return () => {
      audioEl?.pause()
      onPlayingChange?.(false)
    }
  }, [onPlayingChange])

  const handleSwitchVariant = (next: 'source' | 'output') => {
    if (next === activeVariant) return
    const el = audioRef.current
    if (el) {
      pendingSeekRef.current = el.currentTime
      shouldAutoPlayRef.current = !el.paused
    }
    onVariantChange(next)
  }

  const handleTogglePlay = () => {
    const el = audioRef.current
    if (!el || !playableUrl) return
    if (el.paused) {
      shouldAutoPlayRef.current = true
      void el.play().catch(() => undefined)
    } else {
      shouldAutoPlayRef.current = false
      el.pause()
    }
  }

  // Allow clicking the active row's cover in the queue to toggle play/pause cleanly
  useEffect(() => {
    if (togglePlaySignal === lastToggleSignalRef.current) return
    lastToggleSignalRef.current = togglePlaySignal
    const el = audioRef.current
    if (!el || !playableUrl) {
      shouldAutoPlayRef.current = !shouldAutoPlayRef.current
      return
    }
    if (el.paused) {
      shouldAutoPlayRef.current = true
      void el.play().catch(() => undefined)
    } else {
      shouldAutoPlayRef.current = false
      el.pause()
    }
  }, [togglePlaySignal, playableUrl])

  // Spacebar shortcut toggles playback only while this tool view is visible, unobstructed, and focus is outside interactive controls
  useEffect(() => {
    if (!isActiveView || commandPaletteOpen || taskDrawerOpen) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code !== 'Space' || e.metaKey || e.ctrlKey || e.altKey) return
      const target = e.target as HTMLElement | null
      const tag = target?.tagName
      if (
        tag === 'INPUT' ||
        tag === 'TEXTAREA' ||
        tag === 'SELECT' ||
        tag === 'BUTTON' ||
        tag === 'A' ||
        target?.isContentEditable
      ) {
        return
      }
      const el = audioRef.current
      if (!el || !playableUrl) return
      e.preventDefault()
      if (el.paused) {
        shouldAutoPlayRef.current = true
        void el.play().catch(() => undefined)
      } else {
        shouldAutoPlayRef.current = false
        el.pause()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [playableUrl, isActiveView, commandPaletteOpen, taskDrawerOpen])

  const handleLoadedMetadata = () => {
    const el = audioRef.current
    if (!el) return
    const dur = Number.isFinite(el.duration) ? el.duration : 0
    setDuration(dur)

    if (pendingSeekRef.current !== null && dur > 0) {
      el.currentTime = Math.min(pendingSeekRef.current, Math.max(0, dur - 0.1))
      pendingSeekRef.current = null
    }
    if (shouldAutoPlayRef.current && isActiveViewRef.current) {
      void el.play().catch(() => undefined)
    }
  }

  return (
    <div className="shrink-0 rounded-2xl border border-slate-200/90 bg-white/95 px-4 py-3 shadow-lg backdrop-blur-sm dark:border-slate-700/90 dark:bg-slate-900/95">
      <audio
        ref={audioRef}
        src={playableUrl ?? undefined}
        preload="metadata"
        onLoadedMetadata={handleLoadedMetadata}
        onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onEnded={() => setPlaying(false)}
        onError={() => {
          setPlaying(false)
          setError('浏览器无法解码该音频流，请尝试先转换格式后播放')
        }}
      />

      <div className="flex items-center gap-3">
        {/* Cover */}
        <div className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-slate-200 bg-indigo-50 text-indigo-600 dark:border-slate-700 dark:bg-indigo-950/60 dark:text-indigo-400">
          {track.coverDataUrl ? (
            <img src={track.coverDataUrl} alt={track.title} className="h-full w-full object-cover" />
          ) : (
            <Music className="h-4 w-4" />
          )}
        </div>

        {/* Play / Pause */}
        <button
          type="button"
          disabled={loading || !playableUrl}
          onClick={handleTogglePlay}
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-indigo-600 text-white shadow-xs transition hover:bg-indigo-500 disabled:opacity-50"
          title={playing ? '暂停' : '播放'}
        >
          {loading ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : playing ? (
            <Pause className="h-4 w-4" />
          ) : (
            <Play className="h-4 w-4 translate-x-0.5" />
          )}
        </button>

        {/* Track title + seek bar */}
        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <p className="truncate text-xs font-semibold text-slate-900 dark:text-slate-100">
                {track.title}
              </p>
              {error ? (
                <p className="truncate text-[11px] text-rose-500">{error}</p>
              ) : (
                <p className="truncate text-[11px] text-slate-500 dark:text-slate-400">
                  {activeVariant === 'output' && track.outputLabel
                    ? `试听转换结果 · ${track.outputLabel}`
                    : track.isEncrypted && !track.outputPath
                      ? `临时试听（尚未导出） · ${track.sourceLabel}`
                      : `试听原曲 · ${track.sourceLabel}`}
                </p>
              )}
            </div>

            {/* A/B Switcher when output exists */}
            {track.outputPath && (
              <div className="flex shrink-0 rounded-lg border border-slate-200 bg-slate-100 p-0.5 text-[11px] dark:border-slate-700 dark:bg-slate-800">
                <button
                  type="button"
                  onClick={() => handleSwitchVariant('source')}
                  className={`rounded-md px-2 py-0.5 font-medium transition ${
                    activeVariant === 'source'
                      ? 'bg-white text-indigo-600 shadow-xs dark:bg-slate-700 dark:text-indigo-300'
                      : 'text-slate-500 hover:text-slate-800 dark:text-slate-400'
                  }`}
                >
                  原曲
                </button>
                <button
                  type="button"
                  onClick={() => handleSwitchVariant('output')}
                  className={`rounded-md px-2 py-0.5 font-medium transition ${
                    activeVariant === 'output'
                      ? 'bg-white text-emerald-600 shadow-xs dark:bg-slate-700 dark:text-emerald-300'
                      : 'text-slate-500 hover:text-slate-800 dark:text-slate-400'
                  }`}
                >
                  转换后
                </button>
              </div>
            )}
          </div>

          <div className="mt-1.5 flex items-center gap-2">
            <span className="w-10 shrink-0 font-mono text-[10px] text-slate-500 dark:text-slate-400">
              {formatDuration(currentTime)}
            </span>
            <input
              type="range"
              min={0}
              max={duration || 0}
              step={0.1}
              value={Math.min(currentTime, duration || 0)}
              disabled={!playableUrl || duration <= 0}
              onChange={(e) => {
                const nextTime = Number(e.target.value)
                setCurrentTime(nextTime)
                if (audioRef.current) {
                  audioRef.current.currentTime = nextTime
                }
              }}
              className="h-1 flex-1 cursor-pointer accent-indigo-600 disabled:cursor-not-allowed"
            />
            <span className="w-10 shrink-0 text-right font-mono text-[10px] text-slate-500 dark:text-slate-400">
              {formatDuration(duration)}
            </span>
          </div>
        </div>

        {/* Volume */}
        <div className="hidden shrink-0 items-center gap-1.5 sm:flex">
          <button
            type="button"
            onClick={() => setMuted((m) => !m)}
            className="rounded-lg p-1.5 text-slate-500 transition hover:bg-slate-100 hover:text-slate-800 dark:hover:bg-slate-800 dark:hover:text-slate-200"
            title={muted ? '取消静音' : '静音'}
          >
            {muted ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
          </button>
          <input
            type="range"
            min={0}
            max={1}
            step={0.05}
            value={muted ? 0 : volume}
            onChange={(e) => {
              const v = Number(e.target.value)
              setVolume(v)
              if (v > 0 && muted) setMuted(false)
            }}
            className="h-1 w-16 cursor-pointer accent-indigo-600"
          />
        </div>

        <button
          type="button"
          onClick={onClose}
          title="关闭试听条"
          className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800"
        >
          <X className="h-4 w-4" />
        </button>
      </div>
    </div>
  )
}
