import { describe, expect, it } from 'vitest'
import {
  formatShortDirLabel,
  getOpenFolderLabel,
  getRevealFileLabel
} from '../src/shared/core/platform-labels'

describe('platform reveal/open labels and short dir formatting', () => {
  it('returns OS-native labels for reveal file and open folder actions', () => {
    expect(getRevealFileLabel('darwin')).toBe('在访达中显示')
    expect(getRevealFileLabel('win32')).toBe('在资源管理器中显示')
    expect(getRevealFileLabel('linux')).toBe('在文件夹中显示')
    expect(getRevealFileLabel(undefined)).toBe('在文件夹中显示')

    expect(getOpenFolderLabel('darwin')).toBe('在访达中打开')
    expect(getOpenFolderLabel('win32')).toBe('在资源管理器中打开')
    expect(getOpenFolderLabel('linux')).toBe('打开文件夹')
    expect(getOpenFolderLabel(undefined)).toBe('打开文件夹')
  })

  it('shortens long POSIX and Windows directory paths cleanly', () => {
    expect(formatShortDirLabel('')).toBe('源文件同目录')
    expect(formatShortDirLabel('   ')).toBe('源文件同目录')
    expect(formatShortDirLabel('/')).toBe('/')
    expect(formatShortDirLabel('///')).toBe('/')
    expect(formatShortDirLabel('C:\\')).toBe('C:\\')
    expect(formatShortDirLabel('D:/')).toBe('D:/')
    expect(formatShortDirLabel('/Users/ljj')).toBe('/Users/ljj')
    expect(formatShortDirLabel('/Users/ljj/Music/NetEase/')).toBe('…/Music/NetEase')
    expect(formatShortDirLabel('C:\\Users\\Alice\\Desktop\\Exports\\')).toBe('…/Desktop/Exports')
  })
})
