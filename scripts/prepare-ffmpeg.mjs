import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { access, chmod, copyFile, mkdir, mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises'
import { createWriteStream } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const ROOT_DIR = resolve(__dirname, '..')

const ARGS = new Set(process.argv.slice(2))
const FORCE = ARGS.has('--force')

function parseFlag(name, fallback) {
  const prefix = `--${name}=`
  for (const arg of process.argv.slice(2)) {
    if (arg.startsWith(prefix)) return arg.slice(prefix.length)
  }
  return fallback
}

const TARGET_PLATFORM = parseFlag('platform', process.platform)
const TARGET_ARCH = parseFlag('arch', process.arch)
const TARGET_KEY = `${TARGET_PLATFORM}-${TARGET_ARCH}`
const ARCHIVE = parseFlag('archive', '')
const OUT_DIR = join(ROOT_DIR, 'resources', 'bin', TARGET_KEY)

const PINNED_SOURCES = {
  'darwin-arm64': {
    ffmpeg: {
      url: 'https://ffmpeg.martin-riedl.de/download/macos/arm64/1795207104_9.1/ffmpeg.zip',
      sha256: '1f66e9a690a7f1c9e60b012379f8869c11818d1797f45b21dbb2f2564ba61ae1',
      fallbackRedirect: 'https://ffmpeg.martin-riedl.de/redirect/latest/macos/arm64/release/ffmpeg.zip'
    },
    ffprobe: {
      url: 'https://ffmpeg.martin-riedl.de/download/macos/arm64/1795207104_9.1/ffprobe.zip',
      sha256: '6ef2df5f575042923a28537ab37adf936f28bf3e7b85de23a1447ed447ec1dbd',
      fallbackRedirect: 'https://ffmpeg.martin-riedl.de/redirect/latest/macos/arm64/release/ffprobe.zip'
    }
  },
  'win32-x64': {
    bundle: {
      url: 'https://github.com/FFmpeg-Builds/FFmpeg-Builds/releases/download/autobuild-2026-12-26-12-40/ffmpeg-n8.1.4-49-gaa9f7a5289-win64-lgpl-8.1.zip',
      sha256: 'a88dcfab06cbd4e652bd06d87d53bb22fda3ec8bf13d4621219c7c887cf7e2e6',
      // The matching build from the rolling release has a different directory name in its ZIP.
      rollingSha256: '5896695b1fa124b8d515500d66d9e230cf1fd6e77ee6fc16c6aec07156f69030',
      latestApi: 'https://api.github.com/repos/FFmpeg-Builds/FFmpeg-Builds/releases/latest'
    }
  }
}

async function fileExists(p) {
  try {
    await access(p)
    return true
  } catch {
    return false
  }
}

function verifyBinaryRuns(binPath) {
  if (TARGET_PLATFORM !== process.platform || TARGET_ARCH !== process.arch) {
    return true // Cross-target fetch cannot execute on host
  }
  const res = spawnSync(binPath, ['-version'], {
    stdio: 'pipe',
    windowsHide: true,
    timeout: 8000
  })
  return res.status === 0
}

async function sha256File(filePath) {
  const data = await readFile(filePath)
  return createHash('sha256').update(data).digest('hex')
}

async function downloadFile(url, destPath) {
  const res = await fetch(url, {
    redirect: 'follow',
    headers: { 'User-Agent': 'TinkerBox-Build/1.0' }
  })
  if (!res.ok || !res.body) {
    throw new Error(`HTTP ${res.status} downloading ${url}`)
  }
  const out = createWriteStream(destPath)
  await pipeline(Readable.fromWeb(res.body), out)
  return res.url
}

async function downloadAndVerify(url, destPath, expectedSha256) {
  const finalUrl = await downloadFile(url, destPath)
  const actual = await sha256File(destPath)
  if (expectedSha256 && actual.toLowerCase() !== expectedSha256.toLowerCase()) {
    throw new Error(
      `SHA-256 mismatch for ${finalUrl}: expected ${expectedSha256}, got ${actual}`
    )
  }
  return { finalUrl, sha256: actual }
}

function extractZip(zipPath, destDir) {
  if (process.platform === 'win32') {
    const tarRes = spawnSync('tar', ['-xf', zipPath, '-C', destDir], {
      stdio: 'inherit',
      windowsHide: true
    })
    if (tarRes.status === 0) return
    const psRes = spawnSync(
      'powershell',
      [
        '-NoProfile',
        '-Command',
        `Expand-Archive -LiteralPath '${zipPath.replace(/'/g, "''")}' -DestinationPath '${destDir.replace(/'/g, "''")}' -Force`
      ],
      { stdio: 'inherit', windowsHide: true }
    )
    if (psRes.status !== 0) {
      throw new Error(`Failed to extract ${zipPath}`)
    }
    return
  }

  const res = spawnSync('unzip', ['-o', '-q', zipPath, '-d', destDir], {
    stdio: 'inherit'
  })
  if (res.status !== 0) {
    throw new Error(`Failed to unzip ${zipPath}`)
  }
}

async function findBinaryRecursive(dir, filename) {
  const entries = await readdir(dir, { withFileTypes: true })
  for (const entry of entries) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      const found = await findBinaryRecursive(full, filename)
      if (found) return found
    } else if (entry.name.toLowerCase() === filename.toLowerCase()) {
      return full
    }
  }
  return null
}

function finalizeMacBinary(binPath) {
  if (process.platform !== 'darwin') return
  const res = spawnSync('codesign', ['--force', '--sign', '-', binPath], {
    stdio: 'pipe'
  })
  if (res.status !== 0) {
    console.warn(`[prepare:ffmpeg] Warning: ad-hoc codesign failed for ${binPath}`)
  }
}

async function fetchMacArm64(workDir) {
  const cfg = PINNED_SOURCES['darwin-arm64']
  for (const name of ['ffmpeg', 'ffprobe']) {
    const spec = cfg[name]
    const zipPath = join(workDir, `${name}.zip`)
    const extractDir = join(workDir, `extract-${name}`)
    await mkdir(extractDir, { recursive: true })

    try {
      console.log(`[prepare:ffmpeg] Downloading pinned ${name} for darwin-arm64...`)
      await downloadAndVerify(spec.url, zipPath, spec.sha256)
    } catch (pinnedErr) {
      console.warn(
        `[prepare:ffmpeg] Pinned ${name} unavailable (${pinnedErr.message}); falling back to latest release...`
      )
      const finalUrl = await downloadFile(spec.fallbackRedirect, zipPath)
      const shaRes = await fetch(`${finalUrl}.sha256`, {
        headers: { 'User-Agent': 'TinkerBox-Build/1.0' }
      })
      if (shaRes.ok) {
        const expected = (await shaRes.text()).trim().split(/\s+/)[0]
        const actual = await sha256File(zipPath)
        if (expected && actual.toLowerCase() !== expected.toLowerCase()) {
          throw new Error(`SHA-256 mismatch for ${finalUrl}: expected ${expected}, got ${actual}`)
        }
      }
    }

    extractZip(zipPath, extractDir)
    const found = await findBinaryRecursive(extractDir, name)
    if (!found) {
      throw new Error(`Could not locate ${name} binary inside archive`)
    }
    const targetPath = join(OUT_DIR, name)
    await copyFile(found, targetPath)
    await chmod(targetPath, 0o755)
    finalizeMacBinary(targetPath)
    if (!verifyBinaryRuns(targetPath)) {
      throw new Error(`Extracted binary failed health check: ${targetPath}`)
    }
    const info = await stat(targetPath)
    console.log(
      `[prepare:ffmpeg] Ready: ${targetPath} (${(info.size / 1024 / 1024).toFixed(1)} MB)`
    )
  }
}

async function fetchWinX64(workDir) {
  const spec = PINNED_SOURCES['win32-x64'].bundle
  const zipPath = join(workDir, 'ffmpeg-win64-lgpl.zip')
  const extractDir = join(workDir, 'extract-win64')
  await mkdir(extractDir, { recursive: true })

  if (ARCHIVE) {
    await copyFile(resolve(ARCHIVE), zipPath)
    const actual = await sha256File(zipPath)
    if (![spec.sha256, spec.rollingSha256].includes(actual)) {
      throw new Error('Windows FFmpeg SHA-256 mismatch')
    }
  } else {
    try {
      console.log('[prepare:ffmpeg] Downloading pinned BtbN LGPL FFmpeg bundle for win32-x64...')
      await downloadAndVerify(spec.url, zipPath, spec.sha256)
    } catch (pinnedErr) {
      console.warn(
        `[prepare:ffmpeg] Pinned BtbN archive unavailable (${pinnedErr.message}); querying latest release...`
      )
      const apiRes = await fetch(spec.latestApi, {
        headers: { 'User-Agent': 'TinkerBox-Build/1.0', Accept: 'application/vnd.github+json' }
      })
      if (!apiRes.ok) {
        throw new Error(`Failed to query BtbN releases API: HTTP ${apiRes.status}`)
      }
      const release = await apiRes.json()
      const assets = Array.isArray(release.assets) ? release.assets : []
      const asset =
        assets.find(
          (a) =>
            typeof a.name === 'string' &&
            a.name.includes('win64-lgpl') &&
            !a.name.includes('shared') &&
            a.name.endsWith('.zip') &&
            a.name.includes('n8.1')
        ) ??
        assets.find(
          (a) =>
            typeof a.name === 'string' &&
            a.name.includes('win64-lgpl') &&
            !a.name.includes('shared') &&
            a.name.endsWith('.zip')
        )

      if (!asset?.browser_download_url) {
        throw new Error('Could not find win64-lgpl zip asset in BtbN latest release')
      }
      const expectedSha =
        typeof asset.digest === 'string' && asset.digest.startsWith('sha256:')
          ? asset.digest.slice('sha256:'.length)
          : undefined
      if (!expectedSha) throw new Error('Missing official Windows FFmpeg SHA-256')
      await downloadAndVerify(asset.browser_download_url, zipPath, expectedSha)
    }
  }

  extractZip(zipPath, extractDir)

  for (const name of ['ffmpeg.exe', 'ffprobe.exe']) {
    const found = await findBinaryRecursive(extractDir, name)
    if (!found) {
      throw new Error(`Could not locate ${name} inside BtbN LGPL archive`)
    }
    const targetPath = join(OUT_DIR, name)
    await copyFile(found, targetPath)
    if (!verifyBinaryRuns(targetPath)) {
      throw new Error(`Extracted binary failed health check: ${targetPath}`)
    }
    const info = await stat(targetPath)
    console.log(
      `[prepare:ffmpeg] Ready: ${targetPath} (${(info.size / 1024 / 1024).toFixed(1)} MB)`
    )
  }
}

async function main() {
  if (!PINNED_SOURCES[TARGET_KEY]) {
    console.warn(
      `[prepare:ffmpeg] No bundled FFmpeg profile defined for ${TARGET_KEY}; skipping (app will probe system PATH).`
    )
    return
  }

  const ext = TARGET_PLATFORM === 'win32' ? '.exe' : ''
  const ffmpegTarget = join(OUT_DIR, `ffmpeg${ext}`)
  const ffprobeTarget = join(OUT_DIR, `ffprobe${ext}`)

  if (
    !FORCE && !ARCHIVE &&
    (await fileExists(ffmpegTarget)) &&
    (await fileExists(ffprobeTarget)) &&
    verifyBinaryRuns(ffmpegTarget) &&
    verifyBinaryRuns(ffprobeTarget)
  ) {
    console.log(`[prepare:ffmpeg] Bundled binaries already ready in ${OUT_DIR}`)
    return
  }

  await mkdir(OUT_DIR, { recursive: true })
  const workDir = await mkdtemp(join(tmpdir(), 'tinkerbox-ffmpeg-'))
  try {
    if (TARGET_KEY === 'darwin-arm64') {
      await fetchMacArm64(workDir)
    } else if (TARGET_KEY === 'win32-x64') {
      await fetchWinX64(workDir)
    }
  } finally {
    await rm(workDir, { recursive: true, force: true })
  }
}

main().catch((err) => {
  console.error('[prepare:ffmpeg] Error:', err instanceof Error ? err.message : err)
  process.exit(1)
})
