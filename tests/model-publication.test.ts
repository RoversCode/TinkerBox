import { spawnSync } from 'node:child_process'
import { createHash, generateKeyPairSync, sign, verify } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, it } from 'vitest'

it('creates a signed allowlisted release from model data only, in a fresh directory', async () => {
  const root = await mkdtemp(join(tmpdir(), 'upscale-release-'))
  try {
    const script = 'scripts/prepare-model-release.mjs'
    const spec = 'src/main/tools/upscale/model-files.json'
    expect(existsSync(script) && existsSync(spec)).toBe(true)
    const source = join(root, 'source')
    const release = join(root, 'release')
    const key = join(root, 'private.pem')
    const { publicKey, privateKey } = generateKeyPairSync('ed25519')
    await writeFile(key, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 })
    const manifest: Record<string, { version: string; files: string[] }> = JSON.parse(
      await readFile(spec, 'utf8')
    )
    expect(Object.keys(manifest).sort()).toEqual([
      'hfa2k-4x',
      'nanovsr-1.7m',
      'nanovsr-5.4m',
      'nomos8ksc-4x',
      'realesr-animevideov3',
      'realesrgan-x4plus',
      'realesrgan-x4plus-anime'
    ])
    for (const entry of Object.values(manifest)) {
      for (const name of entry.files) {
        await mkdir(dirname(join(source, name)), { recursive: true })
        await writeFile(join(source, name), 'model:' + name)
      }
    }
    await writeFile(join(source, 'nanovsr-coreml.node'), 'unrelated')
    await writeFile(join(source, '.env'), 'unrelated')
    const baseline = join(root, 'baseline.json')
    const initial = { schema: 1, models: [] }
    await writeFile(
      baseline,
      JSON.stringify({
        payload: initial,
        publicKey: publicKey.export({ type: 'spki', format: 'pem' }),
        signature: sign(null, Buffer.from(JSON.stringify(initial)), privateKey).toString('base64')
      })
    )
    const stage = (target = release, previous = baseline) =>
      spawnSync(
        process.execPath,
        [script, '--source', source, '--output', target, '--key', key, '--baseline', previous],
        {
          encoding: 'utf8'
        }
      )
    const result = stage()
    expect(result.status, result.stderr).toBe(0)
    const names = await readdir(release, { recursive: true })
    expect(names).toContain('README.md')
    expect(names).toContain('LICENSES')
    expect(names.some((name) => /\.env|\.node|\.pem|\.cjs|\.ts$/.test(name))).toBe(false)
    const { payload, signature } = JSON.parse(await readFile(join(release, 'catalog.json'), 'utf8'))
    expect(
      verify(null, Buffer.from(JSON.stringify(payload)), publicKey, Buffer.from(signature, 'base64'))
    ).toBe(true)
    expect(payload.schema).toBe(1)
    expect(payload.models).toHaveLength(7)
    expect(await readFile(join(release, 'LICENSES', 'Hofmann-LICENSE.txt'), 'utf8')).toContain(
      'Philip Hofmann'
    )
    for (const entry of payload.models) {
      expect(entry.files.map((f: { path: string }) => f.path)).toEqual(manifest[entry.id].files)
      for (const file of entry.files) {
        const data = await readFile(join(release, 'models', entry.id, entry.version, file.path))
        expect(file.bytes).toBe(data.length)
        expect(file.sha256).toBe(createHash('sha256').update(data).digest('hex'))
      }
    }
    expect(stage().status).not.toBe(0)
    expect(stage(join(root, 'wrong-key'), 'src/main/tools/upscale/model-catalog.json').stderr).toContain(
      'signing key'
    )
    await writeFile(join(source, 'nomos8ksc-4x.bin'), 'replacement')
    const next = join(root, 'next')
    expect(stage(next, join(release, 'catalog.json')).stderr).toContain('version')
    expect(existsSync(join(next, 'catalog.json'))).toBe(false)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
