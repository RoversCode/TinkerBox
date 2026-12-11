import type { BackendToolHandler } from '../../core/tool-handler'
import { processAudioFile } from './engine'

export const audioProcessHandler: BackendToolHandler = {
  toolId: 'audio-process',
  execute: (inputPath, options, ctx) => processAudioFile(inputPath, options, ctx)
}
