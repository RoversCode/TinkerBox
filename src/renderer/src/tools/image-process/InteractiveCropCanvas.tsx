import { useEffect, useRef, useState } from 'react'
import { FlipHorizontal2, FlipVertical2, RotateCcw, RotateCw, Undo2 } from 'lucide-react'
import type { ImageCropRegion, ImageTransform } from '@shared/tools/image-process/manifest'

export type AspectPreset = 'free' | '1:1' | '4:3' | '16:9' | '9:16' | '3:2' | '2:3'

const ASPECT_RATIOS: Record<AspectPreset, number | null> = {
  free: null,
  '1:1': 1,
  '4:3': 4 / 3,
  '16:9': 16 / 9,
  '9:16': 9 / 16,
  '3:2': 3 / 2,
  '2:3': 2 / 3
}

type DragHandle = 'move' | 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w'

interface InteractiveCropCanvasProps {
  imageUrl: string
  transform: ImageTransform
  onTransformChange: (next: ImageTransform) => void
  onTransformedDimsChange?: (dims: { width: number; height: number }) => void
}

function clampCropToBounds(
  crop: ImageCropRegion,
  maxW: number,
  maxH: number
): ImageCropRegion {
  const minSize = Math.min(16, maxW, maxH)
  const width = Math.max(minSize, Math.min(maxW, Math.round(crop.width)))
  const height = Math.max(minSize, Math.min(maxH, Math.round(crop.height)))
  const left = Math.max(0, Math.min(maxW - width, Math.round(crop.left)))
  const top = Math.max(0, Math.min(maxH - height, Math.round(crop.top)))
  return { left, top, width, height }
}

function fitCropForAspect(
  maxW: number,
  maxH: number,
  ratio: number | null
): ImageCropRegion {
  if (!ratio) {
    return { left: 0, top: 0, width: maxW, height: maxH }
  }
  let width = maxW
  let height = Math.round(width / ratio)
  if (height > maxH) {
    height = maxH
    width = Math.round(height * ratio)
  }
  width = Math.max(1, Math.min(maxW, width))
  height = Math.max(1, Math.min(maxH, height))
  return {
    left: Math.floor((maxW - width) / 2),
    top: Math.floor((maxH - height) / 2),
    width,
    height
  }
}

export function InteractiveCropCanvas({
  imageUrl,
  transform,
  onTransformChange,
  onTransformedDimsChange
}: InteractiveCropCanvasProps) {
  const [imgEl, setImgEl] = useState<HTMLImageElement | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [aspect, setAspect] = useState<AspectPreset>('free')
  const [stageBox, setStageBox] = useState({ width: 0, height: 0 })

  const stageContainerRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const dragStateRef = useRef<{
    handle: DragHandle
    startClientX: number
    startClientY: number
    startCrop: ImageCropRegion
    scaleX: number
    scaleY: number
    maxW: number
    maxH: number
  } | null>(null)

  useEffect(() => {
    let active = true
    setLoadError(null)
    const img = new Image()
    img.onload = () => {
      if (!active) return
      setImgEl(img)
    }
    img.onerror = () => {
      if (!active) return
      setImgEl(null)
      setLoadError('无法加载图片预览')
    }
    img.src = imageUrl
    return () => {
      active = false
    }
  }, [imageUrl])

  const rotatedSwaps = transform.rotateDegrees === 90 || transform.rotateDegrees === 270
  const postW = imgEl ? (rotatedSwaps ? imgEl.naturalHeight : imgEl.naturalWidth) : 0
  const postH = imgEl ? (rotatedSwaps ? imgEl.naturalWidth : imgEl.naturalHeight) : 0

  useEffect(() => {
    if (postW > 0 && postH > 0) {
      onTransformedDimsChange?.({ width: postW, height: postH })
    }
  }, [postW, postH, onTransformedDimsChange])

  // Ensure crop always exists and stays within transformed bounds
  useEffect(() => {
    if (postW <= 0 || postH <= 0) return
    if (!transform.crop) {
      onTransformChange({
        ...transform,
        crop: fitCropForAspect(postW, postH, ASPECT_RATIOS[aspect])
      })
      return
    }
    const clamped = clampCropToBounds(transform.crop, postW, postH)
    if (
      clamped.left !== transform.crop.left ||
      clamped.top !== transform.crop.top ||
      clamped.width !== transform.crop.width ||
      clamped.height !== transform.crop.height
    ) {
      onTransformChange({ ...transform, crop: clamped })
    }
  }, [postW, postH]) // eslint-disable-line react-hooks/exhaustive-deps

  // Track stage container size for fitting canvas smoothly
  useEffect(() => {
    const el = stageContainerRef.current
    if (!el) return
    const observer = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect
      if (rect) {
        setStageBox({ width: rect.width, height: rect.height })
      }
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  // Compute fitted display CSS dimensions preserving aspect ratio
  const pad = 28
  const availW = Math.max(120, stageBox.width - pad * 2)
  const availH = Math.max(120, stageBox.height - pad * 2)
  const fitScale = postW > 0 && postH > 0 ? Math.min(availW / postW, availH / postH, 1) : 1
  const displayW = Math.max(1, Math.round(postW * fitScale))
  const displayH = Math.max(1, Math.round(postH * fitScale))

  // Render preview canvas with EXACT same transform order as backend sharp pipeline:
  // rotate(rotateDegrees) -> flipHorizontal (flop) -> flipVertical (flip)
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || !imgEl || postW <= 0 || postH <= 0) return

    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    const renderW = Math.max(1, Math.round(displayW * dpr))
    const renderH = Math.max(1, Math.round(displayH * dpr))
    canvas.width = renderW
    canvas.height = renderH

    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.clearRect(0, 0, renderW, renderH)
    ctx.save()

    const scale = renderW / postW
    ctx.translate(renderW / 2, renderH / 2)
    ctx.scale(
      transform.flipHorizontal ? -scale : scale,
      transform.flipVertical ? -scale : scale
    )
    ctx.rotate((transform.rotateDegrees * Math.PI) / 180)
    ctx.drawImage(
      imgEl,
      -imgEl.naturalWidth / 2,
      -imgEl.naturalHeight / 2,
      imgEl.naturalWidth,
      imgEl.naturalHeight
    )
    ctx.restore()
  }, [
    imgEl,
    postW,
    postH,
    displayW,
    displayH,
    transform.rotateDegrees,
    transform.flipHorizontal,
    transform.flipVertical
  ])

  const activeCrop: ImageCropRegion =
    transform.crop ?? { left: 0, top: 0, width: Math.max(1, postW), height: Math.max(1, postH) }

  // Global pointer drag handling for smooth crop box movement & resizing
  useEffect(() => {
    const onPointerMove = (e: PointerEvent) => {
      const drag = dragStateRef.current
      if (!drag) return

      const dx = (e.clientX - drag.startClientX) * drag.scaleX
      const dy = (e.clientY - drag.startClientY) * drag.scaleY
      const ratio = ASPECT_RATIOS[aspect]
      const minSize = Math.min(16, drag.maxW, drag.maxH)
      const s = drag.startCrop

      if (drag.handle === 'move') {
        const nextLeft = Math.max(0, Math.min(drag.maxW - s.width, Math.round(s.left + dx)))
        const nextTop = Math.max(0, Math.min(drag.maxH - s.height, Math.round(s.top + dy)))
        onTransformChange({
          ...transform,
          crop: { left: nextLeft, top: nextTop, width: s.width, height: s.height }
        })
        return
      }

      let left = s.left
      let top = s.top
      let right = s.left + s.width
      let bottom = s.top + s.height

      if (drag.handle.includes('w')) left = Math.max(0, Math.min(right - minSize, s.left + dx))
      if (drag.handle.includes('e')) right = Math.min(drag.maxW, Math.max(left + minSize, s.left + s.width + dx))
      if (drag.handle.includes('n')) top = Math.max(0, Math.min(bottom - minSize, s.top + dy))
      if (drag.handle.includes('s')) bottom = Math.min(drag.maxH, Math.max(top + minSize, s.top + s.height + dy))

      let width = right - left
      let height = bottom - top

      if (ratio) {
        if (drag.handle === 'n' || drag.handle === 's') {
          width = height * ratio
          const centerX = s.left + s.width / 2
          left = centerX - width / 2
          if (left < 0) {
            left = 0
            width = Math.min(width, drag.maxW)
            height = width / ratio
          }
          if (left + width > drag.maxW) {
            width = drag.maxW - left
            height = width / ratio
          }
          if (drag.handle === 'n') top = bottom - height
        } else {
          height = width / ratio
          if (drag.handle.includes('n')) {
            top = bottom - height
            if (top < 0) {
              top = 0
              height = bottom
              width = height * ratio
              if (drag.handle.includes('w')) left = right - width
            }
          } else {
            if (top + height > drag.maxH) {
              height = drag.maxH - top
              width = height * ratio
              if (drag.handle.includes('w')) left = right - width
            }
          }
        }
      }

      onTransformChange({
        ...transform,
        crop: clampCropToBounds({ left, top, width, height }, drag.maxW, drag.maxH)
      })
    }

    const onPointerUp = () => {
      dragStateRef.current = null
    }

    window.addEventListener('pointermove', onPointerMove)
    window.addEventListener('pointerup', onPointerUp)
    return () => {
      window.removeEventListener('pointermove', onPointerMove)
      window.removeEventListener('pointerup', onPointerUp)
    }
  }, [aspect, onTransformChange, transform])

  const beginDrag = (handle: DragHandle, e: React.PointerEvent) => {
    e.preventDefault()
    e.stopPropagation()
    if (postW <= 0 || postH <= 0) return
    dragStateRef.current = {
      handle,
      startClientX: e.clientX,
      startClientY: e.clientY,
      startCrop: { ...activeCrop },
      scaleX: postW / displayW,
      scaleY: postH / displayH,
      maxW: postW,
      maxH: postH
    }
  }

  const handleAspectSelect = (nextAspect: AspectPreset) => {
    setAspect(nextAspect)
    if (postW > 0 && postH > 0) {
      onTransformChange({
        ...transform,
        crop: fitCropForAspect(postW, postH, ASPECT_RATIOS[nextAspect])
      })
    }
  }

  const rotateBy = (delta: 90 | -90) => {
    const nextDeg = ((transform.rotateDegrees + delta + 360) % 360) as 0 | 90 | 180 | 270
    const nextW = nextDeg === 90 || nextDeg === 270 ? (imgEl?.naturalHeight ?? 0) : (imgEl?.naturalWidth ?? 0)
    const nextH = nextDeg === 90 || nextDeg === 270 ? (imgEl?.naturalWidth ?? 0) : (imgEl?.naturalHeight ?? 0)
    onTransformChange({
      ...transform,
      rotateDegrees: nextDeg,
      crop: nextW > 0 && nextH > 0 ? fitCropForAspect(nextW, nextH, ASPECT_RATIOS[aspect]) : null
    })
  }

  const handleNumericCrop = (field: keyof ImageCropRegion, value: number) => {
    if (Number.isNaN(value) || postW <= 0 || postH <= 0) return
    const next = { ...activeCrop, [field]: value }
    onTransformChange({
      ...transform,
      crop: clampCropToBounds(next, postW, postH)
    })
  }

  const handleReset = () => {
    setAspect('free')
    const w = imgEl?.naturalWidth ?? 0
    const h = imgEl?.naturalHeight ?? 0
    onTransformChange({
      rotateDegrees: 0,
      flipHorizontal: false,
      flipVertical: false,
      crop: w > 0 && h > 0 ? { left: 0, top: 0, width: w, height: h } : null
    })
  }

  const boxLeftPx = postW > 0 ? (activeCrop.left / postW) * displayW : 0
  const boxTopPx = postH > 0 ? (activeCrop.top / postH) * displayH : 0
  const boxWidthPx = postW > 0 ? (activeCrop.width / postW) * displayW : 0
  const boxHeightPx = postH > 0 ? (activeCrop.height / postH) * displayH : 0

  const isModified =
    aspect !== 'free' ||
    transform.rotateDegrees !== 0 ||
    transform.flipHorizontal ||
    transform.flipVertical ||
    (postW > 0 &&
      postH > 0 &&
      transform.crop !== null &&
      (transform.crop.left !== 0 ||
        transform.crop.top !== 0 ||
        transform.crop.width !== postW ||
        transform.crop.height !== postH))

  return (
    <div className="flex h-full flex-col gap-3">
      {/* Toolbar: Aspect ratios + Rotate/Flip */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200/80 bg-white px-3 py-2 dark:border-slate-800 dark:bg-slate-900/70">
        <div className="flex flex-wrap items-center gap-1">
          {(['free', '1:1', '4:3', '16:9', '9:16', '3:2', '2:3'] as AspectPreset[]).map((preset) => (
            <button
              key={preset}
              type="button"
              onClick={() => handleAspectSelect(preset)}
              className={`rounded-md px-2 py-1 text-xs font-medium transition ${
                aspect === preset
                  ? 'bg-indigo-600 text-white'
                  : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
              }`}
            >
              {preset === 'free' ? '自由' : preset}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => rotateBy(-90)}
            title="向左旋转 90°"
            className="rounded-md p-1.5 text-slate-600 transition hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
          >
            <RotateCcw className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => rotateBy(90)}
            title="向右旋转 90°"
            className="rounded-md p-1.5 text-slate-600 transition hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
          >
            <RotateCw className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() =>
              onTransformChange({ ...transform, flipHorizontal: !transform.flipHorizontal })
            }
            title="水平翻转"
            className={`rounded-md p-1.5 transition ${
              transform.flipHorizontal
                ? 'bg-indigo-600/15 text-indigo-600 dark:text-indigo-400'
                : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
            }`}
          >
            <FlipHorizontal2 className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() =>
              onTransformChange({ ...transform, flipVertical: !transform.flipVertical })
            }
            title="垂直翻转"
            className={`rounded-md p-1.5 transition ${
              transform.flipVertical
                ? 'bg-indigo-600/15 text-indigo-600 dark:text-indigo-400'
                : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
            }`}
          >
            <FlipVertical2 className="h-4 w-4" />
          </button>
          {isModified && (
            <button
              type="button"
              onClick={handleReset}
              title="重置裁切与旋转"
              className="ml-1 flex items-center gap-1 rounded-md px-2 py-1 text-xs text-slate-500 transition hover:bg-slate-100 hover:text-slate-800 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-200"
            >
              <Undo2 className="h-3.5 w-3.5" />
              <span>重置</span>
            </button>
          )}
        </div>
      </div>

      {/* Interactive Crop Stage */}
      <div
        ref={stageContainerRef}
        className="checkerboard-bg relative flex min-h-72 flex-1 items-center justify-center overflow-hidden rounded-2xl border border-slate-200/80 bg-slate-100 dark:border-slate-800 dark:bg-slate-900"
      >
        {loadError ? (
          <p className="text-sm text-rose-500">{loadError}</p>
        ) : !imgEl ? (
          <p className="text-xs text-slate-400">正在加载图片…</p>
        ) : (
          <div
            className="relative select-none"
            style={{ width: `${displayW}px`, height: `${displayH}px` }}
          >
            <canvas
              ref={canvasRef}
              style={{ width: `${displayW}px`, height: `${displayH}px` }}
              className="block rounded-xs shadow-sm"
            />

            {/* Dim outer masks */}
            <div
              className="pointer-events-none absolute top-0 left-0 right-0 bg-slate-950/55"
              style={{ height: `${boxTopPx}px` }}
            />
            <div
              className="pointer-events-none absolute bottom-0 left-0 right-0 bg-slate-950/55"
              style={{ height: `${Math.max(0, displayH - boxTopPx - boxHeightPx)}px` }}
            />
            <div
              className="pointer-events-none absolute left-0 bg-slate-950/55"
              style={{ top: `${boxTopPx}px`, width: `${boxLeftPx}px`, height: `${boxHeightPx}px` }}
            />
            <div
              className="pointer-events-none absolute right-0 bg-slate-950/55"
              style={{
                top: `${boxTopPx}px`,
                width: `${Math.max(0, displayW - boxLeftPx - boxWidthPx)}px`,
                height: `${boxHeightPx}px`
              }}
            />

            {/* Active crop selection box */}
            <div
              onPointerDown={(e) => beginDrag('move', e)}
              style={{
                left: `${boxLeftPx}px`,
                top: `${boxTopPx}px`,
                width: `${boxWidthPx}px`,
                height: `${boxHeightPx}px`
              }}
              className="absolute cursor-move border-2 border-indigo-400 shadow-[0_0_0_1px_rgba(255,255,255,0.6)]"
            >
              {/* Rule of thirds grid */}
              <div className="pointer-events-none absolute inset-0 grid grid-cols-3 grid-rows-3">
                <div className="border-r border-b border-white/30" />
                <div className="border-r border-b border-white/30" />
                <div className="border-b border-white/30" />
                <div className="border-r border-b border-white/30" />
                <div className="border-r border-b border-white/30" />
                <div className="border-b border-white/30" />
                <div className="border-r border-white/30" />
                <div className="border-r border-white/30" />
                <div />
              </div>

              {/* Dimensions badge */}
              <div className="pointer-events-none absolute -top-6 left-0 rounded bg-slate-900/85 px-1.5 py-0.5 font-mono text-[10px] font-medium text-white shadow">
                {activeCrop.width} × {activeCrop.height} px
              </div>

              {/* 8 Resize handles */}
              {(
                [
                  ['nw', '-top-1.5 -left-1.5 cursor-nwse-resize'],
                  ['n', '-top-1.5 left-1/2 -translate-x-1/2 cursor-ns-resize'],
                  ['ne', '-top-1.5 -right-1.5 cursor-nesw-resize'],
                  ['e', 'top-1/2 -right-1.5 -translate-y-1/2 cursor-ew-resize'],
                  ['se', '-bottom-1.5 -right-1.5 cursor-nwse-resize'],
                  ['s', '-bottom-1.5 left-1/2 -translate-x-1/2 cursor-ns-resize'],
                  ['sw', '-bottom-1.5 -left-1.5 cursor-nesw-resize'],
                  ['w', 'top-1/2 -left-1.5 -translate-y-1/2 cursor-ew-resize']
                ] as Array<[DragHandle, string]>
              ).map(([handle, posClass]) => (
                <div
                  key={handle}
                  onPointerDown={(e) => beginDrag(handle, e)}
                  className={`absolute h-3 w-3 rounded-full border-2 border-indigo-600 bg-white shadow ${posClass}`}
                />
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Exact numeric crop inputs */}
      <div className="grid grid-cols-4 gap-2 rounded-xl border border-slate-200/80 bg-white px-3 py-2.5 dark:border-slate-800 dark:bg-slate-900/70">
        {(
          [
            ['left', 'X (左)'],
            ['top', 'Y (上)'],
            ['width', '宽度 (px)'],
            ['height', '高度 (px)']
          ] as Array<[keyof ImageCropRegion, string]>
        ).map(([field, label]) => (
          <label key={field} className="space-y-1">
            <span className="block text-[11px] text-slate-500 dark:text-slate-400">{label}</span>
            <input
              type="number"
              min={field === 'width' || field === 'height' ? 1 : 0}
              max={field === 'left' || field === 'width' ? postW : postH}
              value={activeCrop[field]}
              onChange={(e) => handleNumericCrop(field, Number(e.target.value))}
              className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 font-mono text-xs text-slate-800 outline-none focus:border-indigo-400 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
            />
          </label>
        ))}
      </div>
    </div>
  )
}
