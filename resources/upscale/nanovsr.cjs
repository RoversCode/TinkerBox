// Isolate the native ONNX runtime and its GPU allocations from Electron's UI process.
// stdin and stdout are packed RGB24. Only the progress channel uses text.
const { join } = require('node:path')
const { once } = require('node:events')
const { existsSync } = require('node:fs')
const { release } = require('node:os')
const width = Number(process.argv[3])
const height = Number(process.argv[4])
const model = process.argv[5]
const frameSize = width * height * 3
const scale = 4
const windowSize = 7
const context = 2
const stride = windowSize - context * 2

// Neighbouring tiles share context but only write their central region.
// Use equal input sizes to reuse the GPU execution plan, including at the edges.
function partitions(size) {
  const pad = 32
  const limit = 256
  if (size <= limit) return [{ start: 0, input: 0, length: size, span: size }]
  const count = Math.ceil(size / (limit - pad * 2))
  const step = Math.ceil(size / count)
  const span = Math.min(size, step + pad * 2)
  return Array.from({ length: count }, (_, i) => {
    const start = i * step
    const input = Math.min(Math.max(0, start - pad), size - span)
    return { start, input, span, length: Math.min(step, size - start) }
  })
}

const xs = partitions(width)
const ys = partitions(height)

async function render(predict, frames, count) {
  const output = Array.from({ length: count }, () => Buffer.allocUnsafe(frameSize * scale * scale))
  for (const y of ys) {
    for (const x of xs) {
      const patch = Buffer.allocUnsafe(windowSize * y.span * x.span * 3)
      let offset = 0
      for (const frame of frames) {
        for (let row = y.input; row < y.input + y.span; row++) {
          const start = (row * width + x.input) * 3
          offset += frame.copy(patch, offset, start, start + x.span * 3)
        }
      }
      const data = await predict(patch, x.span, y.span)
      const tileWidth = x.span * scale
      const tileHeight = y.span * scale
      if (data.length !== stride * tileWidth * tileHeight * 3) throw new Error('视频超分结果尺寸异常')
      for (let i = 0; i < count; i++) {
        for (let row = 0; row < y.length * scale; row++) {
          const from =
            ((i * tileHeight + (y.start - y.input) * scale + row) * tileWidth +
              (x.start - x.input) * scale) *
            3
          const to = ((y.start * scale + row) * width + x.start) * scale * 3
          data.copy(output[i], to, from, from + x.length * scale * 3)
        }
      }
    }
  }
  return output
}

async function* readFrames() {
  let frame = Buffer.allocUnsafe(frameSize)
  let filled = 0
  for await (const chunk of process.stdin) {
    let pos = 0
    while (pos < chunk.length) {
      const copied = chunk.copy(frame, filled, pos, pos + frameSize - filled)
      pos += copied
      filled += copied
      if (filled === frameSize) {
        yield frame
        frame = Buffer.allocUnsafe(frameSize)
        filled = 0
      }
    }
  }
  if (filled) throw new Error('视频帧数据不完整')
}

async function main() {
  if (!['nanovsr-644k', 'nanovsr-1.7m', 'nanovsr-5.4m'].includes(model)) throw new Error('未知时序模型')
  const native = process.argv[6]
  // Only model data can come from a download. Load all executable code from the app.
  const weights = process.argv[7]
  let coreml
  if (
    native &&
    process.platform === 'darwin' &&
    Number.parseInt(release()) >= 23 &&
    existsSync(join(native, 'nanovsr-coreml.node'))
  ) {
    try {
      const binding = require(join(native, 'nanovsr-coreml.node'))
      binding.load(join(weights || native, model + '.mlmodelc'))
      coreml = binding
    } catch (error) {
      process.stderr.write('Core ML disabled: ' + error.message + '\n')
    }
  }
  const file = join(weights || __dirname, model + '.onnx')
  const provider = process.platform === 'win32' ? 'dml' : 'webgpu'
  let ort, session, gpu
  const load = (gpu) =>
    ort.InferenceSession.create(file, {
      executionProviders: gpu ? [provider, 'cpu'] : ['cpu'],
      intraOpNumThreads: 4,
      logSeverityLevel: 3,
      enableMemPattern: false
    })
  async function predict(patch, w, h) {
    if (coreml) {
      try {
        const values = coreml.predict(patch, w, h)
        if (!written) process.stderr.write('engine=coreml\n')
        return values
      } catch (error) {
        coreml = null
        process.stderr.write('Core ML disabled: ' + error.message + '\n')
      }
    }
    ort ??= require(process.argv[2])
    gpu ??= ort.listSupportedBackends().some((b) => b.name === provider && b.bundled)
    const tensor = new ort.Tensor('uint8', patch, [windowSize, h, w, 3])
    let out
    try {
      session ??= await load(gpu)
      out = (await session.run({ frames: tensor })).out
    } catch (error) {
      if (!gpu) throw error
      await session?.release()
      gpu = false
      session = await load(false)
      out = (await session.run({ frames: tensor })).out
    }
    const result = Buffer.from(out.data.buffer, out.data.byteOffset, out.data.byteLength)
    out.dispose()
    tensor.dispose()
    return result
  }
  let written = 0
  const pending = []
  async function flush(count) {
    const result = await render(predict, pending, count)
    for (const frame of result) {
      if (!process.stdout.write(frame)) await once(process.stdout, 'drain')
    }
    written += count
    process.stderr.write('frames=' + written + '\n')
    pending.splice(0, count)
  }
  try {
    for await (const frame of readFrames()) {
      if (!pending.length) pending.push(...Array(context).fill(frame))
      pending.push(frame)
      if (pending.length === windowSize) await flush(stride)
    }
    // Repeat boundary frames only for inference, never emit padding.
    let remaining = pending.length - context
    while (remaining > 0) {
      while (pending.length < windowSize) pending.push(pending[pending.length - 1])
      const count = Math.min(stride, remaining)
      await flush(count)
      remaining -= count
    }
  } finally {
    await session?.release()
  }
}

main().catch((err) => {
  process.stderr.write(String(err) + '\n')
  process.exitCode = 1
  process.stdin.destroy()
})
