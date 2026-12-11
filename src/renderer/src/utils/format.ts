export function formatBytes(bytes?: number): string {
  if (bytes === undefined || Number.isNaN(bytes)) return '-'
  if (bytes < 1024) return `${bytes} B`
  const units = ['KB', 'MB', 'GB']
  let value = bytes / 1024
  let idx = 0
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024
    idx++
  }
  return `${value >= 100 ? value.toFixed(0) : value >= 10 ? value.toFixed(1) : value.toFixed(2)} ${units[idx]}`
}

export function formatSavedDelta(inputSize?: number, outputSize?: number): {
  label: string
  positive: boolean
} {
  if (!inputSize || outputSize === undefined) {
    return { label: '-', positive: true }
  }
  const diff = inputSize - outputSize
  const pct = (diff / inputSize) * 100
  if (diff >= 0) {
    return { label: `-${pct.toFixed(1)}%`, positive: true }
  }
  return { label: `+${Math.abs(pct).toFixed(1)}%`, positive: false }
}

export function formatTimeAgo(timestamp?: number): string {
  if (!timestamp) return ''
  const diffSec = Math.max(0, Math.floor((Date.now() - timestamp) / 1000))
  if (diffSec < 10) return '刚刚'
  if (diffSec < 60) return `${diffSec} 秒前`
  const diffMin = Math.floor(diffSec / 60)
  if (diffMin < 60) return `${diffMin} 分钟前`
  const diffHour = Math.floor(diffMin / 60)
  if (diffHour < 24) return `${diffHour} 小时前`
  return new Date(timestamp).toLocaleDateString('zh-CN')
}

export function basenameOf(filePath: string): string {
  const parts = filePath.split(/[\\/]/)
  return parts[parts.length - 1] || filePath
}

export function formatDuration(seconds?: number): string {
  if (seconds === undefined || !Number.isFinite(seconds) || seconds < 0) return '--:--'
  const total = Math.round(seconds)
  const hours = Math.floor(total / 3600)
  const mins = Math.floor((total % 3600) / 60)
  const secs = total % 60
  if (hours > 0) {
    return `${hours}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
}

export function formatSampleRate(hz?: number): string {
  if (!hz || !Number.isFinite(hz)) return ''
  if (hz >= 1000) {
    const khz = hz / 1000
    return `${Number.isInteger(khz) ? khz : khz.toFixed(1)} kHz`
  }
  return `${hz} Hz`
}

export {
  formatShortDirLabel,
  getOpenFolderLabel,
  getRevealFileLabel
} from '@shared/core/platform-labels'
