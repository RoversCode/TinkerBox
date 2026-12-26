import { execFileSync } from 'node:child_process'
import { mkdir, rm } from 'node:fs/promises'
import { release } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const out = join(root, 'resources/bin/darwin-arm64')
const binding = join(out, 'nanovsr-coreml.node')
if (process.platform === 'darwin' && process.arch === 'arm64' && parseInt(release(), 10) >= 23) {
  await mkdir(out, { recursive: true })
  const run = (args) => execFileSync('xcrun', args, { cwd: root, stdio: 'inherit' })
  try {
    run(['coremlcompiler', 'compile', 'resources/coreml/nanovsr-644k.mlpackage', out])
    run([
      'clang++',
      '-std=c++17',
      '-O3',
      '-arch',
      'arm64',
      '-mmacosx-version-min=14.0',
      '-fobjc-arc',
      '-bundle',
      '-undefined',
      'dynamic_lookup',
      '-Inode_modules/node-api-headers/include',
      '-framework',
      'Foundation',
      '-framework',
      'CoreML',
      'scripts/nanovsr-coreml.mm',
      '-o',
      binding
    ])
    console.log('[prepare:coreml] NanoVSR acceleration ready')
  } catch (error) {
    await rm(binding, { force: true })
    console.warn(
      '[prepare:coreml] Xcode build unavailable. Using the portable ONNX backend.',
      error.message
    )
    if (process.env.TEST_COREML === '1') throw error
  }
}
