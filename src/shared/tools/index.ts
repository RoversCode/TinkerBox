import type { ToolManifest, ToolManifestDTO } from '../core/tool-manifest'
import { audioProcessManifest } from './audio-process/manifest'
import { imageProcessManifest } from './image-process/manifest'
import { pdfToImageManifest } from './pdf-to-image/manifest'
import { imageUpscaleManifest, videoUpscaleManifest } from './upscale/manifest'

export const TOOL_MANIFESTS: ToolManifest[] = [
  imageProcessManifest,
  imageUpscaleManifest,
  videoUpscaleManifest,
  pdfToImageManifest,
  audioProcessManifest
]

export function getToolManifest(toolId: string): ToolManifest | undefined {
  return TOOL_MANIFESTS.find((tool) => tool.id === toolId)
}

export function serializeManifest(manifest: ToolManifest): ToolManifestDTO {
  return {
    id: manifest.id,
    name: manifest.name,
    shortName: manifest.shortName,
    description: manifest.description,
    category: manifest.category,
    icon: manifest.icon,
    keywords: manifest.keywords,
    executionMode: manifest.executionMode,
    acceptExtensions: manifest.acceptExtensions,
    requiredDeps: manifest.requiredDeps
  }
}

export function matchToolsByExtensions(extensions: string[]): ToolManifest[] {
  const normalized = new Set(
    extensions
      .map((ext) => ext.trim().toLowerCase())
      .filter((ext) => ext.length > 0)
      .map((ext) => (ext.startsWith('.') ? ext : `.${ext}`))
  )
  if (normalized.size === 0) return []

  return TOOL_MANIFESTS.filter((tool) => {
    if (!tool.acceptExtensions || tool.acceptExtensions.length === 0) return false
    return tool.acceptExtensions.some((ext) => normalized.has(ext.toLowerCase()))
  })
}
