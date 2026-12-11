import { mkdir, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import {
  AppSettingsSchema,
  createDefaultSettings,
  type AppSettings,
  type AppSettingsPatch
} from '@shared/core/settings'
import { writeBufferAtomically } from './output-resolver'

export class SettingsStore {
  private readonly filePath: string
  private current: AppSettings = createDefaultSettings()
  private loaded = false
  private saveQueue: Promise<void> = Promise.resolve()

  constructor(userDataDir: string) {
    this.filePath = join(userDataDir, 'settings.json')
  }

  async load(): Promise<AppSettings> {
    if (this.loaded) return this.current
    try {
      const raw = await readFile(this.filePath, 'utf8')
      const parsed = JSON.parse(raw)
      const result = AppSettingsSchema.safeParse(parsed)
      this.current = result.success ? result.data : createDefaultSettings()
    } catch {
      this.current = createDefaultSettings()
    }
    this.loaded = true
    return this.current
  }

  getSnapshot(): AppSettings {
    return this.current
  }

  async update(patch: AppSettingsPatch): Promise<AppSettings> {
    await this.load()

    const mergedRaw = {
      ...this.current,
      ...patch,
      binaryOverrides: patch.binaryOverrides
        ? { ...this.current.binaryOverrides, ...patch.binaryOverrides }
        : this.current.binaryOverrides,
      toolOptions: patch.toolOptions
        ? { ...this.current.toolOptions, ...patch.toolOptions }
        : this.current.toolOptions
    }

    const validated = AppSettingsSchema.parse(mergedRaw)
    this.current = validated

    const payload = Buffer.from(`${JSON.stringify(validated, null, 2)}\n`, 'utf8')
    const writeOp = this.saveQueue
      .catch(() => undefined)
      .then(async () => {
        await mkdir(dirname(this.filePath), { recursive: true })
        await writeBufferAtomically(this.filePath, payload)
      })
    this.saveQueue = writeOp.catch(() => undefined)
    await writeOp

    return this.current
  }
}
