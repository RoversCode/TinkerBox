import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import spec from '../src/main/tools/upscale/model-files.json'
import embedded from '../src/main/tools/upscale/model-catalog.json'

const photo = 'realesrgan-x4plus'
const video = 'nanovsr-1.7m'
const pair = generateKeyPairSync('ed25519')
const modelData = (path: string, version: string) => Buffer.from(version + ':data:' + path)
function signed(version = '1.0.0', key = pair, invalidPath = false) {
  const models = Object.entries(spec).map(([id, entry]) => ({
    id,
    version,
    files: entry.files.map((path) => {
      const bytes = modelData(path, version)
      return {
        path: invalidPath ? '../nanovsr-coreml.node' : path,
        bytes: bytes.length,
        sha256: createHash('sha256').update(bytes).digest('hex')
      }
    })
  }))
  const payload = { schema: 1, models }
  return {
    payload,
    signature: sign(null, Buffer.from(JSON.stringify(payload)), key.privateKey).toString('base64'),
    publicKey: key.publicKey.export({ format: 'pem', type: 'spki' }).toString()
  }
}

describe('Model manager', () => {
  let root: string
  let directory: string
  let touched: string[]
  let remote: ReturnType<typeof signed>
  let corrupt: boolean
  let busy: boolean
  const get = async (url: string) => {
    const parsed = new URL(url)
    expect(parsed.origin).toBe('https://modelscope.cn')
    expect(parsed.pathname).toMatch(/^\/models\/ChengHee\/TinkerBox-Upscale-Models\/resolve\/master\//)
    touched.push(parsed.pathname)
    if (parsed.pathname.endsWith('catalog.json')) return new Response(JSON.stringify(remote))
    const [, version, file] = parsed.pathname.match(/\/models\/[^/]+\/(\d+\.\d+\.\d+)\/(.+)$/)!
    const data = modelData(file, version)
    if (corrupt) data[0] ^= 1
    return new Response(data)
  }
  async function setup(options: Record<string, unknown> = {}) {
    expect(existsSync('src/main/tools/upscale/model-manager.ts')).toBe(true)
    const { ModelManager } = await import('../src/main/tools/upscale/model-manager')
    return new ModelManager({
      directory,
      catalog: signed(),
      coreML: false,
      request: get,
      isBusy: () => busy,
      ...options
    })
  }
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'sr-manager-'))
    directory = join(root, 'models')
    touched = []
    remote = signed('1.1.0')
    corrupt = false
    busy = false
  })
  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  it('shows the verified built-in catalog offline and keeps optional weights out of the installer', async () => {
    const manager = await setup({ catalog: embedded })
    const initial = await manager.list()
    expect(initial.entries).toHaveLength(7)
    expect(initial.entries.every((m) => m.state === 'available' && m.bytes > 1000000)).toBe(true)
    expect(await manager.resolve(photo)).toBeUndefined()
    expect(touched).toHaveLength(0)
  })

  it('keeps existing installations usable when an app release adds catalog entries', async () => {
    const previous = signed()
    previous.payload.models = previous.payload.models.filter((m) => m.id === photo)
    previous.signature = sign(null, Buffer.from(JSON.stringify(previous.payload)), pair.privateKey).toString(
      'base64'
    )
    const folder = join(directory, photo)
    await mkdir(folder, { recursive: true })
    await writeFile(join(folder, '.tinkerbox-model.json'), JSON.stringify(previous))
    for (const file of previous.payload.models[0].files) {
      await writeFile(join(folder, file.path), modelData(file.path, '1.0.0'))
    }
    const manager = await setup()
    expect(await manager.resolve(photo)).toBe(folder)
    remote = previous
    await expect(manager.check()).rejects.toThrow(/版本|清单/)
    expect(await manager.resolve(photo)).toBe(folder)
  })

  it('recovers an interrupted replacement and cleans old staging data on next launch', async () => {
    const initial = await setup()
    await initial.install(video)
    const dir = (await initial.resolve(video))!
    await rename(dir, join(directory, '.previous-' + video))
    const staging = join(directory, '.download-ef555375-fb74-4fea-99ce-18a037966a0f')
    await mkdir(staging)
    await writeFile(join(staging, '.tinkerbox-model.json'), JSON.stringify(signed()))
    const again = await setup()
    expect(await again.resolve(video)).toBe(dir)
    expect(await readdir(directory)).toEqual([video])
  })

  it('downloads only data for this machine and can repair, reopen and remove a model offline', async () => {
    const progress: number[] = []
    const manager = await setup({
      onProgress: ({ received }: { received: number }) => progress.push(received)
    })
    await manager.install(video)
    const folder = (await manager.resolve(video))!
    expect(folder.startsWith(directory)).toBe(true)
    expect(touched).toHaveLength(1)
    const file = join(folder, video + '.onnx')
    const data = await readFile(file)
    expect(data).toEqual(modelData(video + '.onnx', '1.0.0'))
    expect(progress.at(-1)).toBe(data.length)
    const again = await setup()
    expect(await again.resolve(video)).toBe(folder)
    await writeFile(file, Buffer.alloc(data.length))
    expect((await again.list()).entries.find((e) => e.id === video)?.state).toBe('damaged')
    await expect(again.resolve(video)).rejects.toThrow(/修复|校验/)
    await again.install(video)
    expect(await readFile(file)).toEqual(data)
    await again.remove(video)
    expect(existsSync(file)).toBe(false)
    expect(touched).toHaveLength(2)
  })

  it('uses the Core ML model data only on compatible systems', async () => {
    const manager = await setup({ coreML: true })
    await manager.install(video)
    expect(touched).toHaveLength(6)
    expect(touched.some((path) => path.endsWith('/weights/weight.bin'))).toBe(true)
    expect(touched.some((path) => path.endsWith('.node'))).toBe(false)
  })

  it('notifies a reopened window when a download finishes or fails', async () => {
    const events: Array<{ id: string; finished?: boolean }> = []
    const manager = await setup({
      onProgress: (event: { id: string; finished?: boolean }) => events.push(event)
    })
    await manager.install(photo)
    expect(events.at(-1)).toMatchObject({ id: photo, finished: true })
    corrupt = true
    await expect(manager.install(video)).rejects.toThrow(/校验/)
    expect(events.at(-1)).toMatchObject({ id: video, finished: true })
  })

  it('protects the existing model if a user queues a job while an update downloads', async () => {
    let turnBusy = false
    const manager = await setup({
      request: async (url: string) => {
        const response = await get(url)
        if (turnBusy && url.endsWith('.bin')) busy = true
        return response
      }
    })
    await manager.install(photo)
    await manager.check()
    turnBusy = true
    await expect(manager.install(photo)).rejects.toThrow(/使用/)
    const folder = (await manager.resolve(photo))!
    expect(await readFile(join(folder, photo + '.bin'))).toEqual(modelData(photo + '.bin', '1.0.0'))
    expect((await readdir(directory)).some((name) => name.startsWith('.download-'))).toBe(false)
  })

  it('preserves v1 during a failed update, persists a checked version, and prevents a rollback', async () => {
    const manager = await setup()
    await manager.install(photo)
    const before = (await manager.resolve(photo))!
    expect((await manager.check()).entries.find((e) => e.id === photo)).toMatchObject({
      state: 'update',
      version: '1.1.0',
      installedVersion: '1.0.0'
    })
    corrupt = true
    await expect(manager.install(photo)).rejects.toThrow(/校验/)
    expect(await readFile(join(before, photo + '.bin'))).toEqual(modelData(photo + '.bin', '1.0.0'))
    corrupt = false
    const again = await setup()
    await again.install(photo)
    expect((await again.list()).entries.find((e) => e.id === photo)).toMatchObject({
      state: 'installed',
      installedVersion: '1.1.0'
    })
    expect(await readFile(join((await again.resolve(photo))!, photo + '.bin'))).toEqual(
      modelData(photo + '.bin', '1.1.0')
    )
    remote = signed()
    await expect(again.check()).rejects.toThrow(/版本/)
    expect(await again.resolve(photo)).toBeTruthy()
  })

  it('rejects cross-signed, tampered, oversized and unsafe manifests', async () => {
    const manager = await setup()
    remote.signature = 'f'.repeat(88)
    await expect(manager.check()).rejects.toThrow(/签名/)
    remote = signed('1.1.0', generateKeyPairSync('ed25519'))
    await expect(manager.check()).rejects.toThrow(/签名/)
    remote = signed('1.2.0', pair, true)
    await expect(manager.check()).rejects.toThrow(/文件|清单/)
    const huge = await setup({ request: async () => new Response('x'.repeat(1024 * 1024)) })
    await expect(huge.check()).rejects.toThrow(/大小|上限|过大/)
    expect((await manager.list()).entries[0].version).toBe('1.0.0')
  })

  it('blocks traversal, bundled/external removal, in-use changes and unowned folders', async () => {
    const manager = await setup()
    for (const id of ['../evil', 'nanovsr-644k', 'upscayl-lite-4x', 'high-fidelity-4x', 'constructor']) {
      await expect(manager.install(id)).rejects.toThrow()
      await expect(manager.remove(id)).rejects.toThrow()
    }
    expect(touched).toHaveLength(0)
    await manager.install(video)
    busy = true
    await expect(manager.remove(video)).rejects.toThrow(/使用/)
    await expect(manager.install(video)).rejects.toThrow(/使用/)
    busy = false
    const external = join(directory, photo)
    await mkdir(external)
    await writeFile(join(external, 'personal'), 'mine')
    await expect(manager.remove(photo)).rejects.toThrow()
    await expect(manager.install(photo)).rejects.toThrow()
    expect(await readFile(join(external, 'personal'), 'utf8')).toBe('mine')
  })

  it('does not follow a link to an external model directory', async () => {
    const manager = await setup()
    await manager.install(photo)
    const folder = (await manager.resolve(photo))!
    const elsewhere = join(root, 'outside')
    await rename(folder, elsewhere)
    await symlink(elsewhere, folder, 'junction')
    await expect(manager.remove(photo)).rejects.toThrow()
    await expect(manager.install(photo)).rejects.toThrow()
    expect(existsSync(join(elsewhere, photo + '.bin'))).toBe(true)
  })

  it('does not remove files a user placed next to installed weights', async () => {
    const manager = await setup()
    await manager.install(photo)
    const folder = (await manager.resolve(photo))!
    const extra = join(folder, 'my-notes.txt')
    await writeFile(extra, 'personal')
    await expect(manager.remove(photo)).rejects.toThrow(/其他文件/)
    await expect(manager.install(photo)).rejects.toThrow(/其他文件/)
    expect(await readFile(extra, 'utf8')).toBe('personal')
  })

  it('cancels an active download, prevents duplicates and cleans all incomplete data', async () => {
    let entered!: () => void
    const started = new Promise<void>((resolve) => {
      entered = resolve
    })
    const manager = await setup({
      request: async (_: string, { signal }: { signal: AbortSignal }) => {
        entered()
        return new Promise((_resolve, reject) =>
          signal.addEventListener('abort', () => reject(signal.reason))
        )
      }
    })
    const installation = manager.install(photo)
    await started
    await expect(manager.install(photo)).rejects.toThrow(/进行|下载/)
    expect(manager.cancel(photo)).toBe(true)
    await expect(installation).rejects.toThrow(/取消/)
    expect((await readdir(directory)).filter((x) => x.includes(photo))).toHaveLength(0)
    expect(await manager.resolve(photo)).toBeUndefined()
  })
})
