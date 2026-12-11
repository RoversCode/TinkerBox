import type { BackendToolHandler } from '../core/tool-handler'
import { audioProcessHandler } from './audio-process/handler'
import { imageProcessHandler } from './image-process/handler'

const HANDLERS = new Map<string, BackendToolHandler>([
  [imageProcessHandler.toolId, imageProcessHandler],
  [audioProcessHandler.toolId, audioProcessHandler]
])

export function getBackendToolHandler(toolId: string): BackendToolHandler | undefined {
  return HANDLERS.get(toolId)
}
