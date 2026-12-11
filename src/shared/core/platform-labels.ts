export function getRevealFileLabel(platform?: string): string {
  if (platform === 'darwin') return '在访达中显示'
  if (platform === 'win32') return '在资源管理器中显示'
  return '在文件夹中显示'
}

export function getOpenFolderLabel(platform?: string): string {
  if (platform === 'darwin') return '在访达中打开'
  if (platform === 'win32') return '在资源管理器中打开'
  return '打开文件夹'
}

export function formatShortDirLabel(dirPath: string): string {
  const raw = dirPath.trim()
  if (!raw) return '源文件同目录'
  if (/^[\\/]+$/.test(raw)) {
    return raw.includes('\\') ? '\\' : '/'
  }
  const trimmed = raw.replace(/[\\/]+$/, '')
  if (/^[A-Za-z]:$/.test(trimmed)) {
    return `${trimmed}${raw.includes('/') ? '/' : '\\'}`
  }
  const parts = trimmed.split(/[\\/]/).filter(Boolean)
  if (parts.length <= 2) return trimmed
  return `…/${parts.slice(-2).join('/')}`
}
