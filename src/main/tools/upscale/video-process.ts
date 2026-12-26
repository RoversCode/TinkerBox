import { spawn } from 'node:child_process'

// The decoder and encoder stay alive across batches. Always reap both before removing files.
export function startProcess(
  binary: string,
  args: string[],
  cwd: string,
  signal: AbortSignal,
  options: { env?: NodeJS.ProcessEnv; onProgress?: (frames: number) => void } = {}
) {
  signal.throwIfAborted()
  const child = spawn(binary, args, {
    cwd,
    env: options.env,
    shell: false,
    windowsHide: true,
    stdio: 'pipe'
  })
  let tail = ''
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (chunk) => {
    tail = (tail + chunk).slice(-1500)
    if (options.onProgress) {
      for (const match of String(chunk).matchAll(/frames=(\d+)\n/g)) options.onProgress(Number(match[1]))
    }
  })
  const kill = () => {
    if (child.exitCode === null && !child.signalCode) child.kill('SIGKILL')
  }
  signal.addEventListener('abort', kill, { once: true })
  const done = new Promise<void>((resolve, reject) => {
    child.once('error', reject)
    child.once('close', (code) => {
      signal.removeEventListener('abort', kill)
      if (signal.aborted) reject(new Error('任务已取消'))
      else if (code !== 0) reject(new Error(tail.trim() || '视频子进程异常退出 ' + code))
      else resolve()
    })
  })
  // A child can fail before its consumer has drained the pipe.
  void done.catch(() => undefined)
  return {
    child,
    done,
    diagnostic: () =>
      tail
        .split(/\r?\n/)
        .filter((line) => !/^(frames|engine)=/.test(line))
        .join('\n')
        .trim(),
    stop: async () => {
      kill()
      await done.catch(() => undefined)
    }
  }
}
