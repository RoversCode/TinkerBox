import { randomBytes } from 'node:crypto'
import { access, mkdir, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { basename, dirname, extname, join, resolve } from 'node:path'
import type { ConflictPolicy, OutputLocationMode } from '@shared/core/task-types'

const WINDOWS_RESERVED_NAMES = new Set([
  'CON',
  'PRN',
  'AUX',
  'NUL',
  'COM1',
  'COM2',
  'COM3',
  'COM4',
  'COM5',
  'COM6',
  'COM7',
  'COM8',
  'COM9',
  'LPT1',
  'LPT2',
  'LPT3',
  'LPT4',
  'LPT5',
  'LPT6',
  'LPT7',
  'LPT8',
  'LPT9'
])

// Process-wide in-flight output path reservation table to prevent concurrent tasks
// from resolving the same target path before either finishes writing to disk.
const reservedTargetPaths = new Set<string>()
let reservationMutex: Promise<void> = Promise.resolve()

function normalizeReservationKey(filePath: string): string {
  const abs = resolve(filePath)
  return process.platform === 'linux' ? abs : abs.toLowerCase()
}

function withReservationLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = reservationMutex.catch(() => undefined).then(fn)
  reservationMutex = run.then(
    () => undefined,
    () => undefined
  )
  return run
}

/**
 * Sanitizes a single path segment (filename or folder name) so it is safe on both macOS and Windows.
 */
export function sanitizeFilenameSegment(rawName: string, fallback = 'output'): string {
  const cleaned = rawName
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/g, '')

  if (!cleaned || cleaned === '.' || cleaned === '..') {
    return fallback
  }

  const stem = cleaned.split('.')[0].toUpperCase()
  if (WINDOWS_RESERVED_NAMES.has(stem)) {
    return `_${cleaned}`
  }

  return cleaned
}

export async function fileExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath)
    return true
  } catch {
    return false
  }
}

export interface ResolveOutputDirOptions {
  inputPath: string
  outputMode: OutputLocationMode
  customOutputDir?: string
  subfolderName?: string
}

export async function resolveAndEnsureOutputDir(opts: ResolveOutputDirOptions): Promise<string> {
  const baseDir =
    opts.outputMode === 'custom-dir' && opts.customOutputDir && opts.customOutputDir.trim().length > 0
      ? resolve(opts.customOutputDir.trim())
      : dirname(resolve(opts.inputPath))

  const finalDir = opts.subfolderName
    ? join(baseDir, sanitizeFilenameSegment(opts.subfolderName, 'export'))
    : baseDir

  await mkdir(finalDir, { recursive: true })
  return finalDir
}

export interface ResolveTargetPathOptions {
  outputDir: string
  baseName: string
  extension: string // with or without leading dot
  conflictPolicy: ConflictPolicy
  inputPath?: string
}

export interface ResolvedTargetPath {
  targetPath: string
  skipped: boolean
}

export interface ReservedTargetPath extends ResolvedTargetPath {
  release: () => void
}

async function isPathTaken(candidate: string): Promise<boolean> {
  const key = normalizeReservationKey(candidate)
  if (reservedTargetPaths.has(key)) return true
  return fileExists(candidate)
}

/**
 * Atomically resolves and reserves an output target path inside this process so
 * concurrent tasks never clobber each other under `auto-rename` or `skip`.
 * Callers MUST invoke `release()` in a `finally` block after writing completes or fails.
 */
export async function reserveTargetFilePath(
  opts: ResolveTargetPathOptions
): Promise<ReservedTargetPath> {
  return withReservationLock(async () => {
    const safeBase = sanitizeFilenameSegment(opts.baseName, 'output')
    const normExt = opts.extension.startsWith('.')
      ? opts.extension.toLowerCase()
      : `.${opts.extension.toLowerCase()}`
    const dir = resolve(opts.outputDir)

    const reserve = (targetPath: string): ReservedTargetPath => {
      const key = normalizeReservationKey(targetPath)
      reservedTargetPaths.add(key)
      let released = false
      return {
        targetPath,
        skipped: false,
        release: () => {
          if (released) return
          released = true
          reservedTargetPaths.delete(key)
        }
      }
    }

    const candidate = join(dir, `${safeBase}${normExt}`)
    const taken = await isPathTaken(candidate)

    if (!taken) {
      return reserve(candidate)
    }

    if (opts.conflictPolicy === 'skip') {
      return { targetPath: candidate, skipped: true, release: () => undefined }
    }

    if (opts.conflictPolicy === 'overwrite') {
      // If another in-flight task reserved this exact target, still avoid silent dual-write
      // collision on the same key by returning a no-op release if already tracked.
      const key = normalizeReservationKey(candidate)
      if (reservedTargetPaths.has(key)) {
        return { targetPath: candidate, skipped: false, release: () => undefined }
      }
      return reserve(candidate)
    }

    // Default: auto-rename -> "name (1).ext", "name (2).ext", ...
    for (let index = 1; index <= 9999; index++) {
      const nextCandidate = join(dir, `${safeBase} (${index})${normExt}`)
      if (!(await isPathTaken(nextCandidate))) {
        return reserve(nextCandidate)
      }
    }

    const stamp = randomBytes(4).toString('hex')
    return reserve(join(dir, `${safeBase}_${stamp}${normExt}`))
  })
}

export async function resolveTargetFilePath(
  opts: ResolveTargetPathOptions
): Promise<ResolvedTargetPath> {
  const reserved = await reserveTargetFilePath(opts)
  reserved.release()
  return { targetPath: reserved.targetPath, skipped: reserved.skipped }
}

export function buildTempPartPath(targetPath: string): string {
  const shortId = randomBytes(4).toString('hex')
  return `${targetPath}.part.${shortId}.tmp`
}

export function getStemWithoutExt(filePath: string): string {
  const name = basename(filePath)
  const ext = extname(name)
  return ext ? name.slice(0, -ext.length) : name
}

export async function renameWithWinRetry(tempPath: string, targetPath: string): Promise<void> {
  const retryableWinCodes = new Set(['EPERM', 'EEXIST', 'EACCES', 'EBUSY'])
  const delays = [40, 80, 150]

  for (let attempt = 0; attempt <= delays.length; attempt++) {
    try {
      await rename(tempPath, targetPath)
      return
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code
      if (process.platform !== 'win32' || !code || !retryableWinCodes.has(code)) {
        throw err
      }
      if (attempt === delays.length) {
        await safeUnlink(targetPath)
        await rename(tempPath, targetPath)
        return
      }
      await new Promise((r) => setTimeout(r, delays[attempt]))
    }
  }
}

/**
 * Runs a writer against a same-volume temporary `.part.<id>.tmp` file and atomically renames it
 * to `targetPath` on success. If the writer throws or `signal` aborts, removes the temp file.
 */
export async function writeAtomically<T>(
  targetPath: string,
  writer: (tempPath: string) => Promise<T>,
  signal?: AbortSignal,
  registerTempPath?: (tempPath: string) => () => void
): Promise<{ result: T; size: number }> {
  await mkdir(dirname(targetPath), { recursive: true })
  const tempPath = buildTempPartPath(targetPath)
  const unregister = registerTempPath ? registerTempPath(tempPath) : undefined

  try {
    if (signal?.aborted) {
      throw new Error('任务已取消')
    }

    const result = await writer(tempPath)

    if (signal?.aborted) {
      await safeUnlink(tempPath)
      throw new Error('任务已取消')
    }

    await renameWithWinRetry(tempPath, targetPath)

    const info = await stat(targetPath)
    return { result, size: info.size }
  } catch (err) {
    await safeUnlink(tempPath)
    throw err
  } finally {
    unregister?.()
  }
}

export async function writeBufferAtomically(
  targetPath: string,
  data: Buffer | Uint8Array,
  signal?: AbortSignal,
  registerTempPath?: (tempPath: string) => () => void
): Promise<number> {
  const { size } = await writeAtomically(
    targetPath,
    async (tempPath) => {
      await writeFile(tempPath, data)
    },
    signal,
    registerTempPath
  )
  return size
}

export async function safeUnlink(filePath: string): Promise<void> {
  try {
    await unlink(filePath)
  } catch {
    // Ignore already removed / non-existent files
  }
}
