import { createWriteStream } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { pipeline } from 'node:stream/promises'
import type { VideoProbeResult } from '@shared/tools/upscale/manifest'
import { runProcess } from '../../core/process-runner'
import { startProcess } from './video-process'

interface StreamInfo {
  codec_type: string
  codec_name: string
  width: number
  height: number
  avg_frame_rate: string
  r_frame_rate: string
  time_base: string
  sample_aspect_ratio?: string
  duration?: string
  nb_frames?: string
  disposition?: { attached_pic?: number }
  side_data_list?: { rotation?: number }[]
  tags?: { rotate?: string }
  color_transfer?: string
}

interface VideoInfo extends VideoProbeResult {
  timeBase: string
  start: number
  sar: string
  audioCodecs: string[]
}

function ratio(raw: string): number {
  const [num, den] = raw.split('/').map(Number)
  return num > 0 && den > 0 ? num / den : 0
}

export async function probeVideo(path: string, ffprobe: string, signal?: AbortSignal): Promise<VideoInfo> {
  const res = await runProcess(
    ffprobe,
    ['-v', 'error', '-protocol_whitelist', 'file', '-show_streams', '-show_format', '-of', 'json', path],
    { signal, timeoutMs: 30000 }
  )
  if (res.code !== 0) throw new Error('无法读取视频。' + res.stderr.trim().slice(-200))
  const { streams, format } = JSON.parse(res.stdout) as {
    streams: StreamInfo[]
    format: { duration?: string; start_time?: string }
  }
  const video = streams.find((s) => s.codec_type === 'video' && !s.disposition?.attached_pic)
  if (!video?.width || !video.height || !ratio(video.time_base)) throw new Error('未找到可用的视频画面')
  const rotation =
    video.side_data_list?.find((item) => item.rotation !== undefined)?.rotation ??
    Number(video.tags?.rotate || 0)
  const swapped = Math.abs(rotation) % 180 === 90
  const audioCodecs = streams.filter((s) => s.codec_type === 'audio').map((s) => s.codec_name)
  const sar = video.sample_aspect_ratio?.match(/^[1-9]\d*:[1-9]\d*$/)?.[0].split(':') ?? ['1', '1']
  return {
    hdr: ['smpte2084', 'arib-std-b67'].includes(video.color_transfer ?? ''),
    width: swapped ? video.height : video.width,
    height: swapped ? video.width : video.height,
    duration: Number(video.duration || format.duration) || 0,
    fps: ratio(video.avg_frame_rate) || ratio(video.r_frame_rate),
    frames: Number(video.nb_frames) || undefined,
    timeBase: video.time_base,
    start: Number(format.start_time) || 0,
    sar: (swapped ? sar.reverse() : sar).join('/'),
    audioTracks: audioCodecs.length,
    audioCodecs
  }
}

// NCNN and NanoVSR expect SDR RGB. Preserve highlight roll-off for HDR10 and HLG.
export function sdrDecodeArgs(info: VideoProbeResult): string[] {
  return info.hdr
    ? [
        '-vf',
        'zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=tonemap=mobius:desat=2,' +
          'zscale=t=bt709:m=bt709:r=tv,format=yuv444p'
      ]
    : []
}

// A compact frame timing map lets FFmpeg restore VFR timestamps after inference.
// Write it incrementally: neither frame pixels nor the timestamp list accumulate in RAM.
export async function scanTimeline(
  path: string,
  ffprobe: string,
  work: string,
  info: VideoInfo,
  signal: AbortSignal
) {
  const probe = startProcess(
    ffprobe,
    [
      '-v',
      'error',
      '-protocol_whitelist',
      'file',
      '-select_streams',
      'V:0',
      '-show_entries',
      'frame=best_effort_timestamp,duration',
      '-of',
      'compact=p=0:nk=0',
      path
    ],
    work,
    signal
  )
  let count = 0
  let first = 0
  let previous = 0
  let interval = 0
  let lastDuration = 0
  let constant = true
  const [num, den] = info.timeBase.split('/').map(Number)
  async function* entries() {
    const lines = createInterface({ input: probe.child.stdout, crlfDelay: Infinity })
    let block = ''
    for await (const line of lines) {
      if (!line.startsWith('best_effort_timestamp=')) continue
      const pts = Number(line.split('|', 1)[0].slice('best_effort_timestamp='.length))
      if (!Number.isSafeInteger(pts) || (count && pts <= previous)) {
        throw new Error('视频时间戳缺失或不连续，请先转码后重试')
      }
      if (!count) first = pts
      if (count === 1) interval = pts - previous
      if (count > 1 && pts - previous !== interval) constant = false
      previous = pts
      lastDuration = Number(line.match(/(?:^|\|)duration=(\d+)/)?.[1]) || 0
      block += count + ' ' + (pts - first) + ' ' + info.timeBase + '\n'
      if (++count % 1024 === 0) {
        yield block
        block = ''
      }
    }
    if (block) yield block
  }
  try {
    await pipeline(entries(), createWriteStream(join(work, 'timing.txt')), { signal })
    await probe.done
  } finally {
    await probe.stop()
  }
  if (!count) throw new Error('未能读取视频帧')
  lastDuration ||= interval || Math.max(1, Math.round(den / num / (info.fps || 25)))
  const vfr = !constant || (count > 1 && lastDuration !== interval)
  return {
    count,
    vfr,
    lastDuration,
    fps: den + '/' + num * (interval || lastDuration),
    offset: Math.max(0, (first * num) / den - info.start),
    duration: ((previous - first + lastDuration) * num) / den
  }
}
