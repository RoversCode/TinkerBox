import { lazy, type ComponentType } from 'react'

const ImageProcessTool = lazy(() =>
  import('./image-process/ImageProcessTool').then((m) => ({ default: m.ImageProcessTool }))
)

const PdfToImageTool = lazy(() =>
  import('./pdf-to-image/PdfToImageTool').then((m) => ({ default: m.PdfToImageTool }))
)

export const TOOL_VIEW_REGISTRY: Record<string, ComponentType> = {
  'image-process': ImageProcessTool,
  'pdf-to-image': PdfToImageTool
}
