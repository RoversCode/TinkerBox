// Only used by developers/builds. Runtime inference never downloads anything.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmod, copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const { values } = parseArgs({
  options: {
    platform: { type: 'string', default: process.platform },
    arch: { type: 'string', default: process.arch },
    archive: { type: 'string' },
    'model-output': { type: 'string' },
    force: { type: 'boolean' }
  }
})
const key = values.platform + '-' + values.arch
const root = fileURLToPath(new URL('..', import.meta.url))
const out = join(root, 'resources', 'bin', key)
const releases = {
  'darwin-arm64': {
    os: 'macos',
    asset: '63494474',
    archive: 'e0ad05580abfeb25f8d8fb55aaf7bedf552c375b5b4d9bd3c8d59764d2cc333a',
    contents: 'ec1e0709c3d172a8dcec5fef7b30c3edfbdd7c8b4a0a51d0e74ecd445c0f8466',
    engine: 'bd1ecba34f0a5597fd59930483b36f9e49d963f4299c5d3dffc134afa32837a7',
    binaries: ['realesrgan-ncnn-vulkan']
  },
  'win32-x64': {
    os: 'windows',
    asset: '63494469',
    archive: 'abc02804e17982a3be33675e4d471e91ea374e65b70167abc09e31acb412802d',
    contents: '79d9450bd30e67d4113d63a2ffffb3ffaa4232da3a85e93ec12e49210fa66093',
    engine: '19cc6b187e966e939988d854b14c5ea16ba89d26030222d872bb0900b447926d',
    binaries: ['realesrgan-ncnn-vulkan.exe', 'vcomp140.dll']
  }
}
const release = releases[key]
const models = [
  'realesr-animevideov3-x2',
  'realesr-animevideov3-x3',
  'realesr-animevideov3-x4',
  'realesrgan-x4plus-anime',
  'realesrgan-x4plus'
]
const files = [
  ...models.flatMap((m) => ['models/' + m + '.bin', 'models/' + m + '.param']),
  ...(release?.binaries ?? [])
]

async function verify(dir, engineOnly = false) {
  const hash = createHash('sha256')
  for (const name of engineOnly ? release.binaries : files)
    hash.update(name).update(await readFile(join(dir, name)))
  return hash.digest('hex') === (engineOnly ? release.engine : release.contents)
}

async function installBasicModel() {
  await mkdir(join(out, 'models'), { recursive: true })
  for (const [name, expected] of Object.entries({
    'upscayl-lite-4x.bin': '85ee266b632a765a725425ba6a5620c088c8aa2939a03063b2d83b3462724cc1',
    'upscayl-lite-4x.param': '22174924330297357434ad21ed0af7f4b820008d2a502b492754d130d4142714'
  })) {
    const data = await readFile(join(root, 'resources/basic-models', name))
    if (createHash('sha256').update(data).digest('hex') !== expected) {
      throw new Error('Basic model SHA-256 mismatch: ' + name)
    }
    await writeFile(join(out, 'models', name), data)
  }
}

async function download() {
  const urls = [
    'https://github.com/xinntao/Real-ESRGAN/releases/download/v0.2.5.0/realesrgan-ncnn-vulkan-20220424-' +
      release.os +
      '.zip',
    'https://api.github.com/repos/xinntao/Real-ESRGAN/releases/assets/' + release.asset
  ]
  for (const url of urls) {
    try {
      const res = await fetch(url, {
        headers: { Accept: 'application/octet-stream', 'User-Agent': 'TinkerBox-Build' }
      })
      if (!res.ok) throw new Error('HTTP ' + res.status)
      return Buffer.from(await res.arrayBuffer())
    } catch (error) {
      console.warn('[prepare:upscale] ' + error.message)
    }
  }
  throw new Error('Unable to download Real-ESRGAN. Use --archive=<local zip> with ' + urls[0])
}

async function install() {
  const modelOutput = values['model-output']
  if (!modelOutput && !values.archive && !values.force && (await verify(out, true).catch(() => false))) return
  const archive = values.archive ? await readFile(resolve(values.archive)) : await download()
  if (createHash('sha256').update(archive).digest('hex') !== release.archive) {
    throw new Error('Real-ESRGAN archive SHA-256 mismatch for ' + key)
  }
  const staging = await mkdtemp(join(tmpdir(), 'tinkerbox-sr-install-'))
  try {
    const zip = join(staging, 'upscale.zip')
    await writeFile(zip, archive)
    if (process.platform === 'win32') {
      execFileSync('tar', ['-xf', zip, '-C', staging, ...files], { windowsHide: true })
    } else {
      execFileSync('unzip', ['-q', zip, ...files, '-d', staging])
    }
    if (!(await verify(staging))) throw new Error('Real-ESRGAN file SHA-256 mismatch')
    await mkdir(out, { recursive: true })
    for (const name of release.binaries) await copyFile(join(staging, name), join(out, name))
    // Full models are for the separate publisher workflow only.
    if (modelOutput) {
      await mkdir(join(modelOutput, 'models'), { recursive: true })
      for (const name of files.filter((name) => name.startsWith('models/'))) {
        await copyFile(join(staging, name), join(modelOutput, name))
      }
    }
  } finally {
    await rm(staging, { recursive: true, force: true })
  }
}

if (!release) {
  console.warn('[prepare:upscale] No bundled release for ' + key)
} else {
  await install()
  await installBasicModel()
  if (key === 'darwin-arm64') {
    await chmod(join(out, release.binaries[0]), 0o755)
    await import('./prepare-coreml.mjs')
  }
  console.log('[prepare:upscale] Verified offline Real-ESRGAN assets for ' + key)
}
