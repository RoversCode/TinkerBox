import type { BackendToolHandler } from '../../core/tool-handler'
import { processImageFile } from './engine'

export const imageProcessHandler: BackendToolHandler = {
  toolId: 'image-process',
  execute: (inputPath, options, ctx) => processImageFile(inputPath, options, ctx)
}
