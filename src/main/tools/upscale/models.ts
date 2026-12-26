import { readdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { ModelName } from '@shared/tools/upscale/manifest'

// Never concatenate a renderer-provided model name into a filesystem path.
// Only advertise complete NCNN pairs in trusted install / user-selected directories.
export async function findModels(binary: string, extraDir?: string): Promise<Map<string, string>> {
  const bin = dirname(binary)
  const dirs = [join(bin, 'models'), join(bin, '..', 'models'), extraDir]
  const models = new Map<string, string>()
  for (const dir of dirs) {
    if (!dir) continue
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
    const files = new Set(entries.filter((entry) => entry.isFile()).map((entry) => entry.name))
    for (const file of files) {
      if (!file.endsWith('.param')) continue
      const name = file.slice(0, -6)
      if (!ModelName.safeParse(name).success || !files.has(name + '.bin')) continue
      if (!models.has(name)) models.set(name, dir)
    }
  }
  return models
}

export const ANIME_VIDEO = 'realesr-animevideov3'

// The portable CLI selects AnimeVideo weights with -s, the other models by full name.
export async function findPortableModels(binary: string, extraDir?: string) {
  const models = await findModels(binary, extraDir)
  const variants = [2, 3, 4].map((scale) => ANIME_VIDEO + '-x' + scale)
  const folder = models.get(variants[0])
  if (folder && variants.every((name) => models.get(name) === folder)) {
    variants.forEach((name) => models.delete(name))
    models.set(ANIME_VIDEO, folder)
  }
  return models
}
