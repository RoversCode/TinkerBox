import type { AppSettings, DependencyStatus } from '../../core/settings'
import { modelChoices, nativeScale, type UpscaleKind } from './manifest'

export const MODEL_REPOSITORY = 'https://modelscope.cn/models/ChengHee/TinkerBox-Upscale-Models'
export const baseModel = { image: 'upscayl-lite-4x', video: 'nanovsr-644k' }
export const externalAliases: Record<string, string> = {
  'realesrgan-x4plus': 'upscayl-standard-4x',
  'realesrgan-x4plus-anime': 'digital-art-4x'
}

export interface ModelProgress {
  id: string
  received: number
  total: number
  finished?: boolean
}

export interface ManagedModel {
  id: string
  version: string
  bytes: number
  state: 'available' | 'installed' | 'update' | 'damaged'
  installedVersion?: string
  installedBytes: number
  progress?: ModelProgress
}

export interface ModelLibrary {
  directory: string
  entries: ManagedModel[]
}

export function installedModels(library: ModelLibrary): string[] {
  return library.entries.filter((m) => m.state === 'installed' || m.state === 'update').map((m) => m.id)
}

export function currentModel(
  kind: UpscaleKind,
  settings: AppSettings,
  deps: DependencyStatus[],
  library: ModelLibrary
) {
  const choices = modelChoices(kind, deps, installedModels(library))
  const saved = settings.toolOptions[kind + '-upscale']?.model
  const requested = typeof saved === 'string' ? saved : baseModel[kind]
  const alias =
    externalAliases[requested] ?? Object.keys(externalAliases).find((id) => externalAliases[id] === requested)
  const id = choices.includes(requested)
    ? requested
    : alias && choices.includes(alias)
      ? alias
      : (choices[0] ?? baseModel[kind])
  return { id, choices }
}

export function selectModel(
  kind: UpscaleKind,
  id: string,
  settings: AppSettings,
  deps: DependencyStatus[],
  library: ModelLibrary
) {
  if (!currentModel(kind, settings, deps, library).choices.includes(id)) throw new Error('该模型尚不可用')
  const previous = settings.toolOptions[kind + '-upscale']
  const scale = typeof previous?.scale === 'number' ? previous.scale : 2
  return { ...previous, model: id, scale: Math.min(scale, nativeScale(id)) }
}

export function afterRemoval(id: string, settings: AppSettings) {
  const patch: AppSettings['toolOptions'] = {}
  for (const kind of ['image', 'video'] as const) {
    const key = kind + '-upscale'
    const saved = settings.toolOptions[key]
    if (saved?.model === id) patch[key] = { ...saved, model: baseModel[kind] }
  }
  return patch
}
