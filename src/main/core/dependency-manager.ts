import { access, constants } from 'node:fs/promises'
import { delimiter, join } from 'node:path'
import type { DependencyStatus } from '@shared/core/settings'
import type { DependencyId } from '@shared/core/tool-manifest'
import { runProcess } from './process-runner'

const ALL_DEPENDENCIES: DependencyId[] = ['ffmpeg', 'ffprobe']

async function isExecutable(filePath: string): Promise<boolean> {
  try {
    await access(filePath, process.platform === 'win32' ? constants.F_OK : constants.X_OK)
    return true
  } catch {
    return false
  }
}

function getBinaryFilename(id: DependencyId, platform: NodeJS.Platform): string {
  return platform === 'win32' ? `${id}.exe` : id
}

function getCommonInstallDirs(platform: NodeJS.Platform, env: NodeJS.ProcessEnv): string[] {
  if (platform === 'darwin') {
    return ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin']
  }
  if (platform === 'win32') {
    const dirs: string[] = []
    const localAppData = env.LOCALAPPDATA
    const userProfile = env.USERPROFILE
    const programData = env.ProgramData ?? 'C:\\ProgramData'
    if (localAppData) {
      dirs.push(join(localAppData, 'Microsoft', 'WinGet', 'Links'))
    }
    if (userProfile) {
      dirs.push(join(userProfile, 'scoop', 'shims'))
    }
    dirs.push(join(programData, 'chocolatey', 'bin'))
    dirs.push('C:\\ffmpeg\\bin')
    return dirs
  }
  return ['/usr/local/bin', '/usr/bin']
}

export interface DependencyManagerOptions {
  resourcesPath?: string
  platform?: NodeJS.Platform
  arch?: string
  env?: NodeJS.ProcessEnv
  getOverrides: () => Record<string, string>
}

export class DependencyManager {
  private readonly cache = new Map<DependencyId, DependencyStatus>()
  private readonly resourcesPath: string
  private readonly platform: NodeJS.Platform
  private readonly arch: string
  private readonly env: NodeJS.ProcessEnv
  private readonly getOverrides: () => Record<string, string>

  constructor(options: DependencyManagerOptions) {
    this.resourcesPath = options.resourcesPath ?? process.resourcesPath ?? ''
    this.platform = options.platform ?? process.platform
    this.arch = options.arch ?? process.arch
    this.env = options.env ?? process.env
    this.getOverrides = options.getOverrides
  }

  async resolveBinary(
    id: DependencyId
  ): Promise<{ path: string; source: DependencyStatus['source'] } | null> {
    const binName = getBinaryFilename(id, this.platform)
    const overrides = this.getOverrides()

    // Tier 1: Explicit user override
    const overridePath = overrides[id]?.trim()
    if (overridePath && (await isExecutable(overridePath))) {
      return { path: overridePath, source: 'override' }
    }

    // Tier 2: App bundled directory (resources/bin/<platform>-<arch>/)
    if (this.resourcesPath) {
      const bundledPath = join(this.resourcesPath, 'bin', `${this.platform}-${this.arch}`, binName)
      if (await isExecutable(bundledPath)) {
        return { path: bundledPath, source: 'bundled' }
      }
    }

    // Tier 3: Platform common install directories (solves macOS GUI PATH missing /opt/homebrew/bin)
    for (const dir of getCommonInstallDirs(this.platform, this.env)) {
      const candidate = join(dir, binName)
      if (await isExecutable(candidate)) {
        return { path: candidate, source: 'common-path' }
      }
    }

    // Tier 4: Environment PATH
    const rawPath = this.env.PATH ?? this.env.Path ?? ''
    for (const dir of rawPath.split(delimiter).filter(Boolean)) {
      const candidate = join(dir, binName)
      if (await isExecutable(candidate)) {
        return { path: candidate, source: 'env-path' }
      }
    }

    return null
  }

  async checkOne(id: DependencyId, forceRefresh = false): Promise<DependencyStatus> {
    if (!forceRefresh && this.cache.has(id)) {
      return this.cache.get(id)!
    }

    const resolved = await this.resolveBinary(id)
    if (!resolved) {
      const status: DependencyStatus = {
        id,
        available: false,
        error: `未在本机检测到 ${id}（可在设置页手动指定路径）`
      }
      this.cache.set(id, status)
      return status
    }

    try {
      const res = await runProcess(resolved.path, ['-version'], { timeoutMs: 5000 })
      const firstLine = (res.stdout || res.stderr).split(/\r?\n/).find((l) => l.trim().length > 0)
      const status: DependencyStatus = {
        id,
        available: res.code === 0,
        path: resolved.path,
        source: resolved.source,
        version: firstLine?.trim(),
        error: res.code === 0 ? undefined : `退出码 ${res.code}`
      }
      this.cache.set(id, status)
      return status
    } catch (err) {
      const status: DependencyStatus = {
        id,
        available: false,
        path: resolved.path,
        source: resolved.source,
        error: err instanceof Error ? err.message : String(err)
      }
      this.cache.set(id, status)
      return status
    }
  }

  async checkAll(forceRefresh = false): Promise<DependencyStatus[]> {
    return Promise.all(ALL_DEPENDENCIES.map((id) => this.checkOne(id, forceRefresh)))
  }

  invalidate(id?: DependencyId): void {
    if (id) {
      this.cache.delete(id)
    } else {
      this.cache.clear()
    }
  }
}
