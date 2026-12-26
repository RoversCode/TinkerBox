import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'

const worker = resolve('resources/upscale/nanovsr.cjs')
const native = resolve('resources/bin/darwin-arm64')
const optional = process.env.TEST_MODEL_DIR
const testNative =
  process.platform === 'darwin' &&
  process.arch === 'arm64' &&
  (existsSync(resolve(native, 'nanovsr-coreml.node')) || process.env.TEST_COREML === '1')

// Seven input frames require two look-ahead windows and a one-frame tail.
function processClip(model: string, frames: Buffer, coreml = false, modelDir?: string) {
  const result = spawnSync(
    process.execPath,
    [
      worker,
      require.resolve('onnxruntime-node'),
      '96',
      '64',
      model,
      coreml ? native : '',
      ...(modelDir ? [modelDir] : [])
    ],
    { input: frames, maxBuffer: 8 * 1024 * 1024, timeout: 45000 }
  )
  expect(result.status, String(result.stderr)).toBe(0)
  expect(result.stdout.length).toBe(frames.length * 16)
  expect(String(result.stderr)).toContain('frames=7')
  if (coreml) expect(String(result.stderr)).toContain('engine=coreml')
  return result.stdout
}

const bytes = 96 * 64 * 3
const clip = Buffer.alloc(bytes * 7)
for (let i = 0; i < clip.length; i++) clip[i] = ((i % bytes) * 23 + Math.floor(i / bytes) * 13) % 240

describe('NanoVSR', () => {
  it('actually uses temporal context and respects the centre frame sequence', () => {
    const original = processClip('nanovsr-644k', clip)
    const changed = Buffer.from(clip)
    changed.fill(0, 4 * bytes, 5 * bytes)
    const output = processClip('nanovsr-644k', changed)
    expect(
      original
        .subarray(3 * bytes * 16, 4 * bytes * 16)
        .equals(output.subarray(3 * bytes * 16, 4 * bytes * 16))
    ).toBe(false)
    expect(output.subarray(4 * bytes * 16, 5 * bytes * 16).every((v) => v < 60)).toBe(true)
  }, 90000)

  it('uses the managed weights directory when supplied, even if a bundled file has the same name', () => {
    const result = spawnSync(
      process.execPath,
      [
        worker,
        require.resolve('onnxruntime-node'),
        '96',
        '64',
        'nanovsr-644k',
        '',
        resolve('missing-weights')
      ],
      { input: clip, maxBuffer: 8 * 1024 * 1024, timeout: 45000 }
    )
    expect(result.status).not.toBe(0)
    expect(String(result.stderr)).toContain('missing-weights')
  })

  it.skipIf(!testNative).each(['nanovsr-644k', ...(optional ? ['nanovsr-1.7m', 'nanovsr-5.4m'] : [])])(
    'runs %s on Core ML close to the portable reference',
    (model) => {
      const dir = model === 'nanovsr-644k' ? undefined : optional
      const reference = processClip(model, clip, false, dir)
      const output = processClip(model, clip, true, dir)
      let delta = 0
      let count = 0
      for (let frame = 0; frame < 7; frame++) {
        for (let y = 64; y < 192; y++) {
          for (let x = 64; x < 320; x++) {
            const offset = (frame * 256 * 384 + y * 384 + x) * 3
            delta += Math.abs(reference[offset] - output[offset])
            count++
          }
        }
      }
      expect(delta / count).toBeLessThan(1)
    },
    90000
  )
})
