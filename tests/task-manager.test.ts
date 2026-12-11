import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { TaskManager } from '../src/main/core/task-manager'

describe('TaskManager', () => {
  let tempDir: string

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'tw-task-mgr-'))
  })

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true })
  })

  it('enforces bounded concurrency across queued tasks', async () => {
    let active = 0
    let peak = 0

    const manager = new TaskManager({
      maxConcurrency: 2,
      progressThrottleMs: 10,
      resolveHandler: () => ({
        toolId: 'mock',
        execute: async (inputPath, _opts, ctx) => {
          active++
          peak = Math.max(peak, active)
          ctx.reportProgress({ percent: 50, message: 'half' })
          await new Promise((r) => setTimeout(r, 40))
          active--
          return { outputPath: inputPath, outputDir: tempDir }
        }
      }),
      allowOutputPath: async () => undefined,
      resolveBinary: async () => null
    })

    const tasks = manager.enqueue(
      Array.from({ length: 5 }, (_, idx) => ({
        toolId: 'mock',
        title: `Task ${idx}`,
        inputPath: `/fake/${idx}`,
        options: {}
      }))
    )

    expect(tasks).toHaveLength(5)

    // Wait for all 5 tasks to complete
    await new Promise<void>((resolve) => {
      const check = setInterval(() => {
        const all = manager.listTasks()
        if (all.every((t) => t.status === 'completed')) {
          clearInterval(check)
          resolve()
        }
      }, 20)
    })

    expect(peak).toBeLessThanOrEqual(2)
    expect(peak).toBe(2)
    await manager.shutdown()
  })

  it('cancels running tasks and cleans up registered temp files', async () => {
    const tmpFile = join(tempDir, 'inflight.part.tmp')
    await writeFile(tmpFile, 'partial')

    let startedResolve!: () => void
    const started = new Promise<void>((r) => {
      startedResolve = r
    })

    const manager = new TaskManager({
      maxConcurrency: 1,
      resolveHandler: () => ({
        toolId: 'slow',
        execute: async (_input, _opts, ctx) => {
          ctx.registerTempPath(tmpFile)
          startedResolve()
          await new Promise<void>((_res, rej) => {
            ctx.signal.addEventListener('abort', () => rej(new Error('任务已取消')))
          })
          return { outputPath: tmpFile, outputDir: tempDir }
        }
      }),
      allowOutputPath: async () => undefined,
      resolveBinary: async () => null
    })

    const [created] = manager.enqueue([
      { toolId: 'slow', title: 'Slow job', inputPath: '/fake/a', options: {} }
    ])

    await started
    const cancelled = await manager.cancel(created.id)
    expect(cancelled).toBe(true)

    await new Promise((r) => setTimeout(r, 40))
    const finalTask = manager.getTask(created.id)
    expect(finalTask?.status).toBe('cancelled')
    expect(await readdir(tempDir)).toEqual([])
    await manager.shutdown()
  })
})
