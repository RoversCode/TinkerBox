import { readdir, readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

async function listTsFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true })
  const files: string[] = []
  for (const entry of entries) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      files.push(...(await listTsFiles(full)))
    } else if (entry.name.endsWith('.ts')) {
      files.push(full)
    }
  }
  return files
}

describe('Electron protocol registration guard', () => {
  it('calls protocol.registerSchemesAsPrivileged exactly once across src/main', async () => {
    const mainDir = resolve(__dirname, '../src/main')
    const files = await listTsFiles(mainDir)

    let callCount = 0
    for (const file of files) {
      const content = await readFile(file, 'utf8')
      const matches = content.match(/registerSchemesAsPrivileged\s*\(/g)
      if (matches) {
        callCount += matches.length
      }
    }

    expect(callCount).toBe(1)
  })
})
