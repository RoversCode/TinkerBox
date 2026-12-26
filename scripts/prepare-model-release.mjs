// A local, explicitly invoked publishing step. Never contact a server or package the signing key.
import { createHash, createPrivateKey, createPublicKey, sign, verify } from 'node:crypto'
import { copyFile, lstat, mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const { values } = parseArgs({
  options: {
    source: { type: 'string' },
    output: { type: 'string' },
    key: { type: 'string' },
    baseline: { type: 'string' }
  }
})
if (!values.source || !values.output || !values.key) {
  throw new Error('Required arguments: --source <model data> --output <new directory> --key <Ed25519 PEM>')
}
const root = fileURLToPath(new URL('..', import.meta.url))
const spec = JSON.parse(await readFile(join(root, 'src/main/tools/upscale/model-files.json'), 'utf8'))
const key = createPrivateKey(await readFile(values.key))
if (key.asymmetricKeyType !== 'ed25519') throw new Error('Expected an Ed25519 key')
const publicKey = createPublicKey(key).export({ type: 'spki', format: 'pem' })
const baseline = JSON.parse(
  await readFile(values.baseline ?? join(root, 'src/main/tools/upscale/model-catalog.json'), 'utf8')
)
if (
  baseline.publicKey !== publicKey ||
  !verify(
    null,
    Buffer.from(JSON.stringify(baseline.payload)),
    publicKey,
    Buffer.from(baseline.signature, 'base64')
  )
) {
  throw new Error('The signing key does not match the verified baseline')
}
for (const entry of baseline.payload.models) {
  if (!Object.hasOwn(spec, entry.id)) throw new Error('Missing existing model ' + entry.id)
}
const output = resolve(values.output)
await mkdir(dirname(output), { recursive: true })
await mkdir(output) // Never mix release files with an existing folder.
const payload = { schema: 1, models: [] }
for (const [id, specEntry] of Object.entries(spec)) {
  const { version } = specEntry
  if (!/^[a-z0-9][a-z0-9.-]{0,99}$/.test(id) || !/^(0|[1-9]\d{0,5})(\.(0|[1-9]\d{0,5})){2}$/.test(version)) {
    throw new Error('Invalid model ID or version: ' + id)
  }
  const files = []
  for (const path of specEntry.files) {
    if (!/^[\w./-]+\.(onnx|bin|param|json|mil)$/.test(path) || path.includes('..')) {
      throw new Error('Unexpected model file: ' + path)
    }
    const input = join(values.source, path)
    if (!(await lstat(input)).isFile()) throw new Error('Not a regular file: ' + path)
    const data = await readFile(input)
    if (!data.length) throw new Error('Empty model file: ' + path)
    const destination = join(output, 'models', id, version, path)
    await mkdir(dirname(destination), { recursive: true })
    await writeFile(destination, data, { flag: 'wx' })
    files.push({ path, bytes: data.length, sha256: createHash('sha256').update(data).digest('hex') })
  }
  const previous = baseline.payload.models.find((m) => m.id === id)
  if (previous) {
    const order = version.localeCompare(previous.version, 'en', { numeric: true })
    if (order < 0 || (order === 0 && JSON.stringify(previous.files) !== JSON.stringify(files))) {
      throw new Error('Changed weights require a higher model version: ' + id)
    }
  }
  payload.models.push({ id, version, files })
}
const signature = sign(null, Buffer.from(JSON.stringify(payload)), key).toString('base64')
await writeFile(
  join(output, 'catalog.json'),
  JSON.stringify({ payload, signature, publicKey }, null, 2) + '\n'
)
await mkdir(join(output, 'LICENSES'))
for (const name of [
  'Real-ESRGAN-LICENSE.txt',
  'Real-ESRGAN-ncnn-LICENSE.txt',
  'NanoVSR-LICENSE.txt',
  'Hofmann-LICENSE.txt'
]) {
  await copyFile(join(root, 'resources/upscale', name), join(output, 'LICENSES', name))
}
await copyFile(join(root, 'docs/model-repository.md'), join(output, 'README.md'))
console.log('Prepared ' + payload.models.length + ' signed model packages in ' + output)
