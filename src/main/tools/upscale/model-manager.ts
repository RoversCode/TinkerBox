import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, renameSync } from 'node:fs'
import { lstat, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { release } from 'node:os'
import { join, relative, sep } from 'node:path'
import type { ManagedModel, ModelLibrary, ModelProgress } from '@shared/tools/upscale/library'
import { writeBufferAtomically } from '../../core/output-resolver'
import {
  compareVersions,
  isManagedId,
  readCatalog,
  requireCompatibleVersions,
  type Catalog,
  type ModelFile,
  type ModelRelease
} from './catalog'
import { fetchCatalog, fetchFile, type Request } from './model-download'
import embedded from './model-catalog.json'

interface Options {
  directory: string
  isBusy?: (id: string) => boolean
  onProgress?: (progress: ModelProgress) => void
  request?: Request
  catalog?: typeof embedded
  coreML?: boolean
}

const receipt = '.tinkerbox-model.json'
const clear = (path: string) => rm(path, { recursive: true, force: true, maxRetries: 3 })
const sum = (files: ModelFile[]) => files.reduce((s, f) => s + f.bytes, 0)
const info = (path: string) =>
  lstat(path).catch((e: NodeJS.ErrnoException) => {
    if (e.code !== 'ENOENT') throw e
    return undefined
  })

// All writes live below an application-owned root, separate from Upscayl and custom folders.
export class ModelManager {
  readonly directory: string
  private readonly request: Request
  private readonly coreML: boolean
  private readonly pinnedKey: string
  private readonly fingerprints = new Map<string, string>()
  private readonly active = new Map<
    string,
    { controller: AbortController; progress?: ModelProgress; done: Promise<void> }
  >()
  private readonly stop = new AbortController()
  private checking?: Promise<ModelLibrary>
  private initializing?: Promise<void>
  private catalog: Catalog

  constructor(private readonly options: Options) {
    this.directory = options.directory
    this.request = options.request ?? fetch
    this.coreML =
      options.coreML ??
      (process.platform === 'darwin' && process.arch === 'arm64' && parseInt(release(), 10) >= 23)
    const initial = options.catalog ?? embedded
    this.pinnedKey = initial.publicKey
    this.catalog = readCatalog(initial, this.pinnedKey)
  }

  private async localCatalog(path: string) {
    const stat = await info(path)
    if (!stat?.isFile() || stat.size > 128 * 1024) throw new Error('未找到可信模型清单')
    return readCatalog(JSON.parse(await readFile(path, 'utf8')), this.pinnedKey)
  }

  private async initialize() {
    await mkdir(this.directory, { recursive: true })
    if (!(await lstat(this.directory)).isDirectory()) throw new Error('模型目录不能是链接')
    try {
      const saved = await this.localCatalog(join(this.directory, 'catalog.json'))
      requireCompatibleVersions(saved, this.catalog)
      this.catalog = saved
    } catch {
      // Missing, outdated or corrupt cache: use the verified packaged copy offline.
    }
    for (const dir of await readdir(this.directory, { withFileTypes: true })) {
      if (!dir.isDirectory()) continue
      const path = join(this.directory, dir.name)
      if (/^\.(?:download|removed)-[a-f0-9-]{36}$/.test(dir.name)) {
        if (await this.owned(path)) await clear(path)
      } else if (dir.name.startsWith('.previous-')) {
        const id = dir.name.slice('.previous-'.length)
        if (!isManagedId(id) || !(await this.owned(path))) continue
        const target = join(this.directory, id)
        if (!(await info(target))) await rename(path, target)
        else if (await this.owned(target)) await clear(path)
      }
    }
  }

  private async ready() {
    this.stop.signal.throwIfAborted()
    this.initializing ??= this.initialize().catch((e) => {
      this.initializing = undefined
      throw e
    })
    await this.initializing
  }

  private files(entry: ModelRelease) {
    return entry.files.filter((f) => this.coreML || !f.path.includes('.mlmodelc/'))
  }

  private async owned(folder: string) {
    const stat = await info(folder)
    if (!stat?.isDirectory()) return undefined
    return this.localCatalog(join(folder, receipt)).catch(() => undefined)
  }

  // Verify once per file identity, and recheck after any change. Never follow links inside a model.
  private async verify(folder: string, file: ModelFile) {
    const parts = file.path.split('/')
    let path = folder
    for (const part of parts.slice(0, -1)) {
      path = join(path, part)
      if (!(await info(path))?.isDirectory()) return false
    }
    path = join(folder, file.path)
    const stat = await info(path)
    if (!stat?.isFile() || stat.size !== file.bytes) return false
    const key = [stat.ino, stat.ctimeMs, stat.mtimeMs, stat.size, file.sha256].join(':')
    if (this.fingerprints.get(path) !== key) {
      const hash = createHash('sha256')
      for await (const chunk of createReadStream(path)) hash.update(chunk)
      if (hash.digest('hex') !== file.sha256) return false
      this.fingerprints.set(path, key)
    }
    return true
  }

  private async status(entry: ModelRelease): Promise<ManagedModel> {
    const { id, version } = entry
    const folder = join(this.directory, id)
    const result: ManagedModel = {
      id,
      version,
      bytes: sum(this.files(entry)),
      installedBytes: 0,
      state: 'available',
      progress: this.active.get(id)?.progress
    }
    if (!(await info(folder))) return result
    const previous = (await this.owned(folder))?.payload.models.find((m) => m.id === id)
    result.state = 'damaged'
    if (previous) {
      result.installedVersion = previous.version
      const files = this.files(previous)
      result.installedBytes = sum(files)
      const valid = await Promise.all(files.map((f) => this.verify(folder, f).catch(() => false)))
      if (valid.every(Boolean)) {
        result.state = compareVersions(previous.version, version) < 0 ? 'update' : 'installed'
      }
    }
    return result
  }

  async list(): Promise<ModelLibrary> {
    await this.ready()
    // A publisher can add models without invalidating older receipts or older clients.
    const known = this.catalog.payload.models.filter((m) => isManagedId(m.id))
    return { directory: this.directory, entries: await Promise.all(known.map((m) => this.status(m))) }
  }

  async resolve(id: string): Promise<string | undefined> {
    if (!isManagedId(id)) return
    await this.ready()
    const model = await this.status(this.catalog.payload.models.find((m) => m.id === id)!)
    if (model.state === 'damaged') throw new Error('模型校验失败，请在模型管理中修复 ' + id)
    if (model.state !== 'available') return join(this.directory, id)
  }

  check() {
    this.checking ??= this.refresh().finally(() => {
      this.checking = undefined
    })
    return this.checking
  }

  private async refresh() {
    await this.ready()
    const latest = readCatalog(await fetchCatalog(this.request, this.stop.signal), this.pinnedKey)
    requireCompatibleVersions(latest, this.catalog)
    await writeBufferAtomically(
      join(this.directory, 'catalog.json'),
      Buffer.from(JSON.stringify(latest)),
      this.stop.signal
    )
    this.catalog = latest
    return this.list()
  }

  private assertIdle(id: string) {
    if (this.options.isBusy?.(id)) throw new Error('队列中有任务正在使用该模型，请等待任务结束')
  }

  private mutate(id: string, action: (signal: AbortSignal) => Promise<void>): Promise<void> {
    if (!isManagedId(id)) return Promise.reject(new Error('只能管理从模型中心下载的模型'))
    if (this.active.has(id)) return Promise.reject(new Error('该模型已有操作正在进行'))
    const controller = new AbortController()
    const done = this.ready()
      .then(() => {
        this.assertIdle(id)
        controller.signal.throwIfAborted()
        return action(controller.signal)
      })
      .finally(() => {
        const progress = this.active.get(id)?.progress
        this.active.delete(id)
        if (progress) this.options.onProgress?.({ ...progress, finished: true })
      })
    this.active.set(id, { controller, done })
    return done
  }

  private async existing(folder: string, id: string) {
    if (!(await info(folder))) return undefined
    const owned = await this.owned(folder)
    const model = owned?.payload.models.find((m) => m.id === id)
    if (!model) throw new Error('目标目录已有其他文件，无法覆盖或删除。请检查模型目录')
    const expected = new Set([receipt, ...model.files.map((f) => f.path)])
    for (const child of await readdir(folder, { withFileTypes: true, recursive: true })) {
      const name = relative(folder, join(child.parentPath, child.name)).split(sep).join('/')
      if (child.isDirectory() && model.files.some((f) => f.path.startsWith(name + '/'))) continue
      if (child.isFile() && (expected.has(name) || ['.DS_Store', 'Thumbs.db'].includes(child.name))) continue
      throw new Error('模型目录包含其他文件，请先移出 ' + name + ' 再操作')
    }
    return owned
  }

  install(id: string) {
    return this.mutate(id, async (signal) => {
      const catalog = this.catalog
      const entry = catalog.payload.models.find((m) => m.id === id)!
      const folder = join(this.directory, id)
      const existing = await this.existing(folder, id)
      if (existing) requireCompatibleVersions(catalog, existing)
      const staging = join(this.directory, '.download-' + randomUUID())
      const previous = join(this.directory, '.previous-' + id)
      const files = this.files(entry)
      const total = sum(files)
      let received = 0
      let last = 0
      const report = (bytes: number) => {
        received += bytes
        const progress = { id, received, total }
        this.active.get(id)!.progress = progress
        if (received === total || Date.now() - last >= 100) {
          last = Date.now()
          this.options.onProgress?.(progress)
        }
      }
      await mkdir(staging)
      try {
        await writeFile(join(staging, receipt), JSON.stringify(catalog), { flag: 'wx' })
        report(0)
        for (const file of files) {
          signal.throwIfAborted()
          await fetchFile(this.request, entry, file, staging, signal, report)
        }
        if (await this.existing(previous, id)) await clear(previous)
        const replacing = await this.existing(folder, id)
        signal.throwIfAborted()
        this.assertIdle(id)
        // A task cannot start between the final busy check and these same-volume renames.
        if (replacing) renameSync(folder, previous)
        try {
          renameSync(staging, folder)
        } catch (error) {
          if (replacing) renameSync(previous, folder)
          throw error
        }
        if (replacing) await clear(previous)
      } catch (error) {
        await clear(staging)
        signal.throwIfAborted()
        if ((error as NodeJS.ErrnoException).code === 'ENOSPC')
          throw new Error('磁盘空间不足，请释放空间后重试')
        throw error
      }
    })
  }

  cancel(id: string) {
    const task = this.active.get(id)
    if (!task || task.controller.signal.aborted) return false
    task.controller.abort(new Error('已取消下载'))
    return true
  }

  remove(id: string) {
    return this.mutate(id, async (signal) => {
      const folder = join(this.directory, id)
      if (!(await this.existing(folder, id))) return
      const deleting = join(this.directory, '.removed-' + randomUUID())
      signal.throwIfAborted()
      this.assertIdle(id)
      renameSync(folder, deleting)
      await clear(deleting)
    })
  }

  async shutdown() {
    this.stop.abort()
    for (const id of this.active.keys()) this.cancel(id)
    await Promise.allSettled([this.checking, ...Array.from(this.active.values(), (task) => task.done)])
  }
}
