import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const rootDir = resolve(__dirname, '..')
const electronDir = join(rootDir, 'node_modules', 'electron')
const installScript = join(electronDir, 'install.js')

if (process.env.ELECTRON_SKIP_BINARY_DOWNLOAD) {
  process.exit(0)
}

if (!existsSync(electronDir) || !existsSync(installScript)) {
  process.exit(0)
}

// Delegate directly to Electron's authoritative install.js (its own isInstalled()
// validates dist/version, target platform path.txt, and ELECTRON_OVERRIDE_DIST_PATH).
const result = spawnSync(process.execPath, [installScript], {
  cwd: electronDir,
  stdio: 'inherit'
})

if (result.error) {
  console.error('[prepare:electron] Failed to run electron/install.js:', result.error)
  process.exit(1)
}

if (result.signal) {
  console.error(`[prepare:electron] electron/install.js terminated by signal: ${result.signal}`)
  process.exit(1)
}

process.exit(result.status ?? 1)
