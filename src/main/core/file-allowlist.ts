import { lstat, readdir, realpath, stat } from 'node:fs/promises'
import { basename, extname, join, resolve } from 'node:path'
import type { DroppedFileInfo } from '@shared/core/task-types'

const MAX_DIRECTORY_DEPTH = 3
const MAX_FILES_PER_DROP = 2000

export class SessionFileAllowlist {
  private readonly allowedPaths = new Set<string>()
  private readonly caseInsensitive: boolean

  constructor(platform: NodeJS.Platform = process.platform) {
    this.caseInsensitive = platform === 'win32' || platform === 'darwin'
  }

  private normalizeKey(filePath: string): string {
    const resolved = resolve(filePath)
    return this.caseInsensitive ? resolved.toLowerCase() : resolved
  }

  async allow(filePath: string): Promise<string | null> {
    if (!filePath || typeof filePath !== 'string') return null
    const resolved = resolve(filePath)
    try {
      const canonical = await realpath(resolved)
      this.allowedPaths.add(this.normalizeKey(resolved))
      this.allowedPaths.add(this.normalizeKey(canonical))
      return canonical
    } catch {
      return null
    }
  }

  allowPathSyncKey(filePath: string): void {
    if (!filePath) return
    this.allowedPaths.add(this.normalizeKey(filePath))
  }

  async isAllowed(filePath: string): Promise<boolean> {
    if (!filePath || typeof filePath !== 'string') return false
    const resolved = resolve(filePath)
    if (this.allowedPaths.has(this.normalizeKey(resolved))) {
      return true
    }
    try {
      const canonical = await realpath(resolved)
      return this.allowedPaths.has(this.normalizeKey(canonical))
    } catch {
      return false
    }
  }

  /**
   * Resolves dropped paths (including nested directories up to MAX_DIRECTORY_DEPTH),
   * filters by optional accepted extensions, registers every real file into the allowlist,
   * and returns structured metadata.
   */
  async registerPaths(rawPaths: string[], acceptExtensions?: string[]): Promise<DroppedFileInfo[]> {
    const allowedExtSet =
      acceptExtensions && acceptExtensions.length > 0
        ? new Set(
            acceptExtensions.map((ext) => {
              const lower = ext.trim().toLowerCase()
              return lower.startsWith('.') ? lower : `.${lower}`
            })
          )
        : null

    const results: DroppedFileInfo[] = []
    const seenKeys = new Set<string>()

    const visit = async (candidatePath: string, depth: number): Promise<void> => {
      if (results.length >= MAX_FILES_PER_DROP) return
      if (!candidatePath) return

      const resolved = resolve(candidatePath)
      let fileStat
      try {
        // Avoid following symlink cycles during directory traversal
        const lInfo = await lstat(resolved)
        if (lInfo.isSymbolicLink() && depth > 0) return
        fileStat = await stat(resolved)
      } catch {
        return
      }

      if (fileStat.isDirectory()) {
        if (depth >= MAX_DIRECTORY_DEPTH) return
        let entries
        try {
          entries = await readdir(resolved, { withFileTypes: true })
        } catch {
          return
        }
        entries.sort((a, b) => a.name.localeCompare(b.name))
        for (const entry of entries) {
          if (results.length >= MAX_FILES_PER_DROP) break
          if (entry.name.startsWith('.')) continue
          await visit(join(resolved, entry.name), depth + 1)
        }
        return
      }

      if (!fileStat.isFile()) return

      const ext = extname(resolved).toLowerCase()
      if (allowedExtSet && !allowedExtSet.has(ext)) return

      const canonical = await this.allow(resolved)
      if (!canonical) return

      const dedupKey = this.normalizeKey(canonical)
      if (seenKeys.has(dedupKey)) return
      seenKeys.add(dedupKey)

      results.push({
        path: canonical,
        name: basename(canonical),
        ext,
        size: fileStat.size
      })
    }

    for (const rawPath of rawPaths) {
      if (results.length >= MAX_FILES_PER_DROP) break
      await visit(rawPath, 0)
    }

    return results
  }

  size(): number {
    return this.allowedPaths.size
  }

  clear(): void {
    this.allowedPaths.clear()
  }
}
