import { describe, expect, it } from 'vitest'
import { parsePageRange } from '../src/shared/tools/pdf-to-image/page-range'

describe('parsePageRange', () => {
  it('parses single pages, ranges, Chinese commas, and deduplicates sorted pages', () => {
    expect(parsePageRange('5, 1-3， 2，8～10', 12)).toEqual({
      pages: [1, 2, 3, 5, 8, 9, 10]
    })
  })

  it('rejects out-of-range, inverted, empty, and malformed inputs', () => {
    expect(parsePageRange('', 10).error).toBeDefined()
    expect(parsePageRange('0-3', 10).error).toContain('超出')
    expect(parsePageRange('1-15', 10).error).toContain('超出')
    expect(parsePageRange('7-3', 10).error).toContain('起始页不能大于结束页')
    expect(parsePageRange('1, abc', 10).error).toContain('无法识别')
  })
})
