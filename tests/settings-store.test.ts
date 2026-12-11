import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { SettingsStore } from '../src/main/core/settings-store'

describe('SettingsStore', () => {
  let tempDir: string

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'tw-settings-'))
  })

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true })
  })

  it('recovers cleanly on subsequent updates after a transient write failure', async () => {
    const store = new SettingsStore(tempDir)
    await store.load()

    // Create a directory at settings.json path to force rename/write failure
    const settingsPath = join(tempDir, 'settings.json')
    await mkdir(settingsPath)

    await expect(store.update({ theme: 'dark' })).rejects.toThrow()

    // Clear the blocker; the next update MUST succeed instead of staying poisoned
    await rm(settingsPath, { recursive: true, force: true })

    const updated = await store.update({ theme: 'light', maxConcurrency: 5 })
    expect(updated.theme).toBe('light')
    expect(updated.maxConcurrency).toBe(5)

    const diskContent = JSON.parse(await readFile(settingsPath, 'utf8'))
    expect(diskContent.theme).toBe('light')
    expect(diskContent.maxConcurrency).toBe(5)
  })
})
