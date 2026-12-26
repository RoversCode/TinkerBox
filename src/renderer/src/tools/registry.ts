import { lazy, type ComponentType } from 'react'

const ImageProcessTool = lazy(() =>
  import('./image-process/ImageProcessTool').then((m) => ({ default: m.ImageProcessTool }))
)

const PdfToImageTool = lazy(() =>
  import('./pdf-to-image/PdfToImageTool').then((m) => ({ default: m.PdfToImageTool }))
)

const AudioProcessTool = lazy(() =>
  import('./audio-process/AudioProcessTool').then((m) => ({ default: m.AudioProcessTool }))
)

const ImageUpscaleTool = lazy(() =>
  import('./upscale/UpscaleTool').then((m) => ({ default: m.ImageUpscaleTool }))
)
const VideoUpscaleTool = lazy(() =>
  import('./upscale/UpscaleTool').then((m) => ({ default: m.VideoUpscaleTool }))
)

export const TOOL_VIEW_REGISTRY: Record<string, ComponentType> = {
  'image-upscale': ImageUpscaleTool,
  'video-upscale': VideoUpscaleTool,
  'image-process': ImageProcessTool,
  'pdf-to-image': PdfToImageTool,
  'audio-process': AudioProcessTool
}
