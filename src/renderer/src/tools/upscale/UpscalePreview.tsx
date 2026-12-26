import { useEffect, useRef, useState } from 'react'
import { ChevronsLeftRight, ExternalLink, ZoomIn, ZoomOut } from 'lucide-react'
import type { DroppedFileInfo, TaskRecord } from '@shared/core/task-types'
import type { UpscaleOptions, VideoUpscaleOptions, VideoProbeResult } from '@shared/tools/upscale/manifest'
import { useWorkbenchStore } from '@renderer/stores/workbench-store'
import { formatDuration } from '@renderer/utils/format'

function CompareImage({ before, after }: { before: string; after?: string }) {
  const [split, setSplit] = useState(50)
  const [zoom, setZoom] = useState(false)
  const [failed, setFailed] = useState(false)
  const viewport = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const box = viewport.current
    if (zoom && box) {
      box.scrollLeft = (box.scrollWidth - box.clientWidth) / 2
      box.scrollTop = (box.scrollHeight - box.clientHeight) / 2
    }
  }, [zoom])
  if (failed) return <UnavailablePreview />
  return (
    <div className="group relative h-full overflow-hidden">
      <div ref={viewport} className="checkerboard-bg absolute inset-0 overflow-auto">
        <div className={zoom ? 'grid min-h-full min-w-full w-max place-items-center' : 'contents'}>
          <div className={zoom ? 'relative w-max' : 'relative h-full'}>
            <img
              src={after ?? before}
              draggable={false}
              alt={after ? '超分结果' : '原图'}
              onError={() => setFailed(true)}
              style={after ? { clipPath: 'inset(0 0 0 ' + split + '%)' } : undefined}
              className={zoom ? 'max-w-none' : 'h-full w-full object-contain'}
            />
            {after && (
              <>
                <img
                  src={before}
                  draggable={false}
                  alt="原图"
                  className="absolute inset-0 h-full w-full object-contain"
                  style={{ clipPath: 'inset(0 ' + (100 - split) + '% 0 0)' }}
                />
                <span
                  className="pointer-events-none absolute inset-y-0 w-0.5 bg-white shadow-md"
                  style={{ left: split + '%' }}
                >
                  <ChevronsLeftRight className="absolute top-1/2 h-7 w-7 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-indigo-600 p-1 text-white shadow-md" />
                </span>
                <input
                  aria-label="拖动对比原图和超分结果"
                  type="range"
                  min="0"
                  max="100"
                  value={split}
                  onChange={(e) => setSplit(Number(e.target.value))}
                  className="absolute inset-0 h-full w-full cursor-ew-resize opacity-0"
                />
              </>
            )}
          </div>
        </div>
      </div>
      {after && (
        <>
          <span className="pointer-events-none absolute bottom-3 left-3 rounded bg-black/65 px-2 py-1 text-[11px] text-white">
            原图
          </span>
          <span className="pointer-events-none absolute right-3 bottom-3 rounded bg-black/65 px-2 py-1 text-[11px] text-white">
            超分
          </span>
        </>
      )}
      <button
        type="button"
        className="absolute top-3 right-3 flex items-center gap-1 rounded-lg bg-black/60 px-2 py-1 text-xs text-white hover:bg-black/80"
        onClick={() => setZoom(!zoom)}
      >
        {zoom ? <ZoomOut size={14} /> : <ZoomIn size={14} />}
        {zoom ? '适应窗口' : '实际像素'}
      </button>
    </div>
  )
}

function UnavailablePreview() {
  return (
    <div className="grid h-full place-items-center p-4 text-center text-xs text-slate-400">
      此格式无法在窗口内预览，可用系统应用打开
    </div>
  )
}

function VideoPlayer({
  file,
  before,
  after,
  options,
  busy
}: {
  file: DroppedFileInfo
  before: string
  after?: string
  options: VideoUpscaleOptions
  busy: boolean
}) {
  const [original, setOriginal] = useState(false)
  const [failed, setFailed] = useState(false)
  const [previewId, setPreviewId] = useState('')
  const [creating, setCreating] = useState(false)
  const [error, setError] = useState('')
  const preview = useWorkbenchStore((s) => s.tasks.find((item) => item.id === previewId))
  const processing = preview?.status === 'running' || preview?.status === 'queued'
  const pair = preview?.artifact?.extra
  const changed =
    pair &&
    (pair.model !== options.model ||
      pair.scale !== options.scale ||
      pair.quality !== options.quality ||
      pair.stabilize !== options.stabilize)
  const player = useRef<HTMLVideoElement>(null)
  const time = useRef(0)
  const active = useWorkbenchStore((s) => s.activeView === 'tool' && s.activeToolId === 'video-upscale')
  useEffect(() => {
    if (!active) player.current?.pause()
  }, [active])
  async function tryFrame() {
    setError('')
    setCreating(true)
    if (player.current) {
      time.current = player.current.currentTime
      player.current.pause()
    }
    try {
      const [trial] = await window.workbench.enqueueTasks([
        {
          toolId: 'video-upscale',
          title: '预览当前帧 · ' + file.name,
          inputPath: file.path,
          options: { ...options, previewAt: time.current }
        }
      ])
      setPreviewId(trial.id)
    } catch (e) {
      setError(String(e))
    } finally {
      setCreating(false)
    }
  }
  const buttonClass =
    'rounded-md bg-slate-800/95 px-2.5 py-1.5 text-xs text-white shadow-sm hover:bg-indigo-600 disabled:opacity-50'
  return (
    <div className="relative h-full bg-slate-950">
      {pair ? (
        <CompareImage
          before={window.workbench.getLocalMediaUrl(String(pair.beforePath))}
          after={window.workbench.getLocalMediaUrl(String(pair.afterPath))}
        />
      ) : failed ? (
        <div className="grid h-full place-items-center px-6 text-center text-xs leading-relaxed text-slate-300">
          播放器无法解码此格式，可预览首帧或直接超分。
        </div>
      ) : (
        <video
          ref={player}
          controls
          preload="metadata"
          className="h-full w-full object-contain"
          src={original || !after ? before : after}
          onError={() => setFailed(true)}
          onLoadedMetadata={(e) => {
            e.currentTarget.currentTime = time.current
          }}
        />
      )}
      {!busy && (
        <div className="absolute top-3 left-3 flex flex-wrap items-center gap-1.5">
          {processing ? (
            <button
              type="button"
              className={buttonClass}
              onClick={() => void window.workbench.cancelTask(preview.id)}
            >
              {preview.status === 'queued' ? '等待预览' : '正在试算'} · 取消
            </button>
          ) : (
            <>
              {pair && (
                <button type="button" className={buttonClass} onClick={() => setPreviewId('')}>
                  返回视频
                </button>
              )}
              {(!pair || changed) && (
                <button
                  type="button"
                  disabled={creating}
                  className={buttonClass}
                  onClick={() => void tryFrame()}
                >
                  {pair ? '用新设置预览' : failed ? '预览首帧' : '预览当前帧'}
                </button>
              )}
            </>
          )}
        </div>
      )}
      {(preview?.error || error) && (
        <p className="absolute top-14 inset-x-3 rounded bg-rose-950/90 p-2 text-xs break-all text-rose-100">
          {preview?.error || error}
        </p>
      )}
      {after && !pair && (
        <button
          type="button"
          className={'absolute top-3 right-3 ' + buttonClass}
          onClick={() => {
            time.current = player.current?.currentTime ?? time.current
            setFailed(false)
            setOriginal(!original)
          }}
        >
          {original ? '切换到超分视频' : '同一位置看原片'}
        </button>
      )}
    </div>
  )
}

export function UpscalePreview({
  file,
  task,
  options,
  busy
}: {
  file: DroppedFileInfo
  task?: TaskRecord
  options: UpscaleOptions
  busy: boolean
}) {
  const image = 'format' in options
  const [info, setInfo] = useState<{ width: number; height: number } | VideoProbeResult>()
  const [error, setError] = useState('')
  useEffect(() => {
    let stale = false
    const probe = image ? window.workbench.probeImage : window.workbench.probeVideo
    void probe(file.path)
      .then((result) => {
        if (!stale) setInfo(result)
      })
      .catch((e) => {
        if (!stale) setError(String(e).split('Error: ').pop() ?? '无法读取文件')
      })
    return () => {
      stale = true
    }
  }, [file.path, image])
  const output = task?.artifact?.skipped ? undefined : task?.outputPath
  const before = window.workbench.getLocalMediaUrl(file.path)
  const after = output ? window.workbench.getLocalMediaUrl(output) : undefined
  const factor = Number(task?.artifact?.extra?.scale) || options.scale
  return (
    <section className="flex min-h-40 flex-1 flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs dark:border-slate-800 dark:bg-slate-900">
      <div className="flex items-center justify-between gap-2 px-3.5 py-2.5 text-xs">
        <span className="min-w-0 truncate font-semibold" title={file.path}>
          {file.name}
        </span>
        <button
          type="button"
          onClick={() => void window.workbench.openPath(output ?? file.path)}
          className="flex shrink-0 items-center gap-1 text-indigo-600 dark:text-indigo-400"
        >
          <ExternalLink size={13} />
          打开{output ? '结果' : '原文件'}
        </button>
      </div>
      <div className="min-h-0 flex-1 bg-slate-100 dark:bg-slate-950">
        {image ? (
          <CompareImage key={task?.id + String(after)} before={before} after={after} />
        ) : (
          <VideoPlayer
            key={task?.id + String(after)}
            file={file}
            options={options}
            busy={busy}
            before={before}
            after={after}
          />
        )}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-1 px-3.5 py-2.5 text-[11px] tabular-nums text-slate-500 dark:text-slate-400">
        {error ? (
          <span className="text-amber-600 dark:text-amber-400">{error}</span>
        ) : info ? (
          <>
            <span>
              {info.width} × {info.height} →{' '}
              <b className="text-indigo-600 dark:text-indigo-400">
                {info.width * factor} × {info.height * factor}
              </b>{' '}
              · {output ? '已导出' : '预计'}
            </span>
            {'duration' in info && (
              <span>
                {formatDuration(info.duration)} · {Number(info.fps.toFixed(2))} fps ·{' '}
                {info.audioTracks ? info.audioTracks + ' 条音轨' : '无音轨'}
              </span>
            )}
            {'hdr' in info && info.hdr && (
              <span className="text-amber-600 dark:text-amber-400">HDR → SDR · BT.709</span>
            )}
            {after && image && <span>拖动分隔线查看细节</span>}
          </>
        ) : (
          '正在读取媒体信息…'
        )}
      </div>
    </section>
  )
}
