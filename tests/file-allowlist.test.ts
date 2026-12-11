import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { SessionFileAllowlist } from '../src/main/core/file-allowlist'

describe('SessionFileAllowlist', () => {
  let tempDir: string

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'tw-allowlist-'))
  })

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true })
  })

  it('registers filtered files inside nested folders and blocks unregistered files', async () => {
    const subDir = join(tempDir, 'nested')
    await mkdir(subDir, { recursive: true })
    const pngPath = join(subDir, 'sample.png')
    const txtPath = join(subDir, 'notes.txt')
    const dotPath = join(subDir, '.hidden.png')
    const secretPath = join(tempDir, 'unregistered.png')

    await Promise.all([
      writeFile(pngPath, 'png-bytes'),
      writeFile(txtPath, 'text'),
      writeFile(dotPath, 'hidden'),
      writeFile(secretPath, 'secret')
    ])

    const allowlist = new SessionFileAllowlist()
    const registered = await allowlist.registerPaths([subDir], ['.png', '.jpg'])

    expect(registered).toHaveLength(1)
    expect(registered[0].name).toBe('sample.png')
    expect(await allowlist.isAllowed(pngPath)).toBe(true)
    expect(await allowlist.isAllowed(txtPath)).toBe(false)
    expect(await allowlist.isAllowed(dotPath)).toBe(false)
    expect(await allowlist.isAllowed(secretPath)).toBe(false)
  })
})
