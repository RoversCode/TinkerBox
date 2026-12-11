import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const rootDir = resolve(__dirname, '..')
const pdfjsPkgDir = join(rootDir, 'node_modules', 'pdfjs-dist')
const targetDir = join(rootDir, 'src', 'renderer', 'public', 'pdfjs')

if (!existsSync(pdfjsPkgDir)) {
  console.log('[prepare:pdfjs] pdfjs-dist not installed yet; skipping asset copy.')
  process.exit(0)
}

rmSync(targetDir, { recursive: true, force: true })
mkdirSync(targetDir, { recursive: true })

const assetDirs = ['cmaps', 'standard_fonts', 'wasm']
for (const dirName of assetDirs) {
  const src = join(pdfjsPkgDir, dirName)
  if (existsSync(src)) {
    cpSync(src, join(targetDir, dirName), { recursive: true })
  }
}

const workerCandidates = [
  join(pdfjsPkgDir, 'build', 'pdf.worker.min.mjs'),
  join(pdfjsPkgDir, 'build', 'pdf.worker.mjs')
]

const workerSrc = workerCandidates.find((candidate) => existsSync(candidate))
if (!workerSrc) {
  console.error('[prepare:pdfjs] Could not locate pdf.worker.mjs inside pdfjs-dist/build')
  process.exit(1)
}

cpSync(workerSrc, join(targetDir, 'pdf.worker.min.mjs'))
console.log(`[prepare:pdfjs] Copied pdfjs-dist offline assets to ${targetDir}`)
