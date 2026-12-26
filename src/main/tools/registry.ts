import type { BackendToolHandler } from '../core/tool-handler'
import { audioProcessHandler } from './audio-process/handler'
import { imageProcessHandler } from './image-process/handler'
import { upscaleHandler, type ResolveModel } from './upscale/handler'

const HANDLERS = new Map<string, BackendToolHandler>([
  [imageProcessHandler.toolId, imageProcessHandler],
  [audioProcessHandler.toolId, audioProcessHandler]
])

export function getBackendToolHandler(
  toolId: string, modelsDir?: string, resourcesPath?: string, resolveModel?: ResolveModel
): BackendToolHandler | undefined {
  if (toolId === 'image-upscale') return upscaleHandler('image', modelsDir, resourcesPath, resolveModel)
  if (toolId === 'video-upscale') return upscaleHandler('video', modelsDir, resourcesPath, resolveModel)
  return HANDLERS.get(toolId)
}
