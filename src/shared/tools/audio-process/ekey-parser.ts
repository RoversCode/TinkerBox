export interface ParsedEKeyImport {
  entries: Record<string, string>
  count: number
  error?: string
}

/**
 * Parses externally supplied EKey mapping files or pasted text:
 * - JSON object: { "song.mflac": "BASE64_EKEY", "audioHash": "BASE64_EKEY" }
 * - JSON array:  [ { "file"|"filename"|"name"|"hash": "...", "ekey"|"key": "..." } ]
 * - CSV/TSV/KV:  one entry per line (`filename,ekey` or `filename\tekey` or `filename=ekey`)
 */
export function parseEKeyImportText(rawText: string): ParsedEKeyImport {
  const trimmed = rawText.trim()
  if (!trimmed) {
    return { entries: {}, count: 0, error: '导入内容为空' }
  }

  const entries: Record<string, string> = {}

  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const parsed: unknown = JSON.parse(trimmed)
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (!item || typeof item !== 'object') continue
          const rec = item as Record<string, unknown>
          const rawName =
            rec.file ?? rec.filename ?? rec.name ?? rec.mediaFileName ?? rec.hash ?? rec.audioHash
          const rawKey = rec.ekey ?? rec.key ?? rec.value
          if (typeof rawName === 'string' && typeof rawKey === 'string') {
            const k = rawName.trim()
            const v = rawKey.trim()
            if (k && v) entries[k] = v
          }
        }
      } else if (parsed && typeof parsed === 'object') {
        for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
          if (typeof v === 'string' && k.trim() && v.trim()) {
            entries[k.trim()] = v.trim()
          }
        }
      }
      const count = Object.keys(entries).length
      return count > 0
        ? { entries, count }
        : { entries: {}, count: 0, error: 'JSON 中未解析到有效的 文件名/Hash → EKey 映射' }
    } catch {
      return { entries: {}, count: 0, error: 'JSON 格式解析失败，请检查语法' }
    }
  }

  // Fallback: line-by-line CSV / TSV / key=value
  const lines = trimmed.split(/\r?\n/)
  for (const rawLine of lines) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue

    let sepIdx = line.indexOf('\t')
    if (sepIdx === -1) sepIdx = line.indexOf(',')
    if (sepIdx === -1) sepIdx = line.indexOf('=')
    if (sepIdx <= 0) continue

    const left = line
      .slice(0, sepIdx)
      .trim()
      .replace(/^["']|["']$/g, '')
    const right = line
      .slice(sepIdx + 1)
      .trim()
      .replace(/^["']|["']$/g, '')

    // Skip CSV header row
    if (
      (left.toLowerCase() === 'file' ||
        left.toLowerCase() === 'filename' ||
        left.toLowerCase() === 'name') &&
      (right.toLowerCase() === 'ekey' || right.toLowerCase() === 'key')
    ) {
      continue
    }

    if (left && right) {
      entries[left] = right
    }
  }

  const count = Object.keys(entries).length
  if (count === 0) {
    return {
      entries: {},
      count: 0,
      error: '未识别到有效映射，支持 JSON 对象或每行「文件名,EKey」格式'
    }
  }

  return { entries, count }
}
