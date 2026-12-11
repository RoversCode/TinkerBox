import { spawn } from 'node:child_process'

export interface SpawnProcessOptions {
  cwd?: string
  env?: NodeJS.ProcessEnv
  signal?: AbortSignal
  timeoutMs?: number
  onStdoutLine?: (line: string) => void
  onStderrLine?: (line: string) => void
}

export interface SpawnProcessResult {
  code: number | null
  signal: NodeJS.Signals | null
  stdout: string
  stderr: string
}

function feedLines(bufferRef: { value: string }, chunk: string, cb?: (line: string) => void): void {
  if (!cb) return
  bufferRef.value += chunk
  const lines = bufferRef.value.split(/\r?\n/)
  bufferRef.value = lines.pop() ?? ''
  for (const line of lines) {
    cb(line)
  }
}

/**
 * Cross-platform safe subprocess wrapper:
 * - Always sets `shell: false` (prevents injection & whitespace/Unicode escaping bugs)
 * - Always sets `windowsHide: true` (prevents flashing console windows on Windows)
 * - Cleanly terminates child process when `AbortSignal` aborts or timeout fires
 */
export function runProcess(
  binaryPath: string,
  args: string[],
  options: SpawnProcessOptions = {}
): Promise<SpawnProcessResult> {
  return new Promise((resolve, reject) => {
    if (options.signal?.aborted) {
      reject(new Error('任务已取消'))
      return
    }

    const child = spawn(binaryPath, args, {
      cwd: options.cwd,
      env: options.env ?? process.env,
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    })

    let stdout = ''
    let stderr = ''
    const outLineBuf = { value: '' }
    const errLineBuf = { value: '' }
    let settled = false
    let killTimer: NodeJS.Timeout | undefined
    let timeoutTimer: NodeJS.Timeout | undefined

    const cleanup = (): void => {
      if (killTimer) clearTimeout(killTimer)
      if (timeoutTimer) clearTimeout(timeoutTimer)
      options.signal?.removeEventListener('abort', onAbort)
    }

    const terminateChild = (): void => {
      if (child.exitCode !== null || child.killed) return
      try {
        if (process.platform === 'win32') {
          child.kill()
        } else {
          child.kill('SIGTERM')
          killTimer = setTimeout(() => {
            if (child.exitCode === null) {
              try {
                child.kill('SIGKILL')
              } catch {
                // Ignore if already exited
              }
            }
          }, 1500)
        }
      } catch {
        // Ignore termination race
      }
    }

    const onAbort = (): void => {
      terminateChild()
    }

    options.signal?.addEventListener('abort', onAbort, { once: true })

    if (options.timeoutMs && options.timeoutMs > 0) {
      timeoutTimer = setTimeout(() => {
        terminateChild()
        if (!settled) {
          settled = true
          cleanup()
          reject(new Error(`子进程执行超时（>${options.timeoutMs}ms）`))
        }
      }, options.timeoutMs)
    }

    child.stdout?.setEncoding('utf8')
    child.stderr?.setEncoding('utf8')

    child.stdout?.on('data', (chunk: string) => {
      stdout += chunk
      feedLines(outLineBuf, chunk, options.onStdoutLine)
    })

    child.stderr?.on('data', (chunk: string) => {
      stderr += chunk
      feedLines(errLineBuf, chunk, options.onStderrLine)
    })

    child.on('error', (err) => {
      if (settled) return
      settled = true
      cleanup()
      reject(err)
    })

    child.on('close', (code, sig) => {
      if (outLineBuf.value && options.onStdoutLine) {
        options.onStdoutLine(outLineBuf.value)
      }
      if (errLineBuf.value && options.onStderrLine) {
        options.onStderrLine(errLineBuf.value)
      }
      if (settled) return
      settled = true
      cleanup()
      if (options.signal?.aborted) {
        reject(new Error('任务已取消'))
        return
      }
      resolve({ code, signal: sig, stdout, stderr })
    })
  })
}
