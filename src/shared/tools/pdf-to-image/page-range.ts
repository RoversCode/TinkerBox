export interface PageRangeParseResult {
  pages: number[]
  error?: string
}

/**
 * Parses a human-friendly page range string (e.g. "1-3, 5, 8-10") into sorted,
 * deduplicated 1-based page numbers within [1, totalPages].
 */
export function parsePageRange(rawInput: string, totalPages: number): PageRangeParseResult {
  if (!Number.isInteger(totalPages) || totalPages < 1) {
    return { pages: [], error: 'PDF 总页数无效' }
  }

  const normalized = rawInput
    .replace(/，/g, ',')
    .replace(/[～~—–]/g, '-')
    .trim()

  if (!normalized) {
    return { pages: [], error: '请输入页码范围，例如 1-3, 5, 8-10' }
  }

  const parts = normalized
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part.length > 0)

  if (parts.length === 0) {
    return { pages: [], error: '请输入有效的页码范围' }
  }

  const pageSet = new Set<number>()

  for (const part of parts) {
    if (/^\d+$/.test(part)) {
      const page = Number(part)
      if (page < 1 || page > totalPages) {
        return {
          pages: [],
          error: `页码 ${page} 超出范围（共 ${totalPages} 页）`
        }
      }
      pageSet.add(page)
      continue
    }

    const rangeMatch = /^(\d+)\s*-\s*(\d+)$/.exec(part)
    if (rangeMatch) {
      const start = Number(rangeMatch[1])
      const end = Number(rangeMatch[2])
      if (start < 1 || end < 1 || start > totalPages || end > totalPages) {
        return {
          pages: [],
          error: `页码范围 ${start}-${end} 超出总页数（共 ${totalPages} 页）`
        }
      }
      if (start > end) {
        return {
          pages: [],
          error: `页码范围 ${start}-${end} 起始页不能大于结束页`
        }
      }
      for (let p = start; p <= end; p++) {
        pageSet.add(p)
      }
      continue
    }

    return {
      pages: [],
      error: `无法识别的页码片段 “${part}”，请使用如 1-3, 5 格式`
    }
  }

  return {
    pages: Array.from(pageSet).sort((a, b) => a - b)
  }
}
