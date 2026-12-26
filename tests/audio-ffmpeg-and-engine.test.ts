import { createCipheriv } from 'node:crypto'
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AudioProcessOptionsSchema } from '../src/shared/tools/audio-process/manifest'
import { DependencyManager } from '../src/main/core/dependency-manager'
import { runProcess } from '../src/main/core/process-runner'
import type { TaskExecutionContext } from '../src/main/core/tool-handler'
import { buildNcmKeyStream } from '../src/main/tools/audio-process/decryptors/ncm'
import { processAudioFile, resolveAudioBaseName } from '../src/main/tools/audio-process/engine'
import {
  AUDIO_FORMAT_SPECS,
  buildFfmpegTranscodeArgs,
  parseFfmpegProgressLine,
  resolveLibvorbisCbrSetting,
  resolveSafeSampleRate
} from '../src/main/tools/audio-process/ffmpeg-transcoder'
import {
  cleanupAudioPreviewCache,
  prepareAudioPreviewFile
} from '../src/main/tools/audio-process/preview-cache'
import { probeWithFfprobe } from '../src/main/tools/audio-process/probe'

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
)

const NCM_CORE_KEY = Buffer.from([
  0x68, 0x7a, 0x48, 0x52, 0x41, 0x6d, 0x73, 0x6f, 0x35, 0x6b, 0x49, 0x6e, 0x62, 0x61, 0x78, 0x57
])
const NCM_META_KEY = Buffer.from([
  0x23, 0x31, 0x34, 0x6c, 0x6a, 0x6b, 0x5f, 0x21, 0x5c, 0x5d, 0x26, 0x30, 0x55, 0x3c, 0x27, 0x28
])

function aes128EcbEncrypt(plain: Buffer, key: Buffer): Buffer {
  const cipher = createCipheriv('aes-128-ecb', key, null)
  cipher.setAutoPadding(true)
  return Buffer.concat([cipher.update(plain), cipher.final()])
}

function wrapInSyntheticNcm(audioPlain: Buffer, meta: Record<string, unknown>, cover: Buffer): Buffer {
  const rawCore = Buffer.from('integration-test-ncm-key', 'ascii')
  const keyEnc = aes128EcbEncrypt(
    Buffer.concat([Buffer.from('neteasecloudmusic', 'ascii'), rawCore]),
    NCM_CORE_KEY
  )
  for (let i = 0; i < keyEnc.length; i++) keyEnc[i] ^= 0x64
  const keyLen = Buffer.alloc(4)
  keyLen.writeUInt32LE(keyEnc.length, 0)

  const jsonPlain = Buffer.from(`music:${JSON.stringify(meta)}`, 'utf8')
  const metaEnc = aes128EcbEncrypt(jsonPlain, NCM_META_KEY)
  const metaBody = Buffer.from(`163 key(Don't modify):${metaEnc.toString('base64')}`, 'utf8')
  for (let i = 0; i < metaBody.length; i++) metaBody[i] ^= 0x63
  const metaLen = Buffer.alloc(4)
  metaLen.writeUInt32LE(metaBody.length, 0)

  const frameHeader = Buffer.alloc(8)
  frameHeader.writeUInt32LE(cover.length, 0)
  frameHeader.writeUInt32LE(cover.length, 4)

  const keyStream = buildNcmKeyStream(rawCore)
  const encAudio = Buffer.from(audioPlain)
  for (let i = 0; i < encAudio.length; i++) encAudio[i] ^= keyStream[i & 0xff]

  return Buffer.concat([
    Buffer.from('CTENFDAM', 'ascii'),
    Buffer.alloc(2),
    keyLen,
    keyEnc,
    metaLen,
    metaBody,
    Buffer.alloc(5),
    frameHeader,
    cover,
    encAudio
  ])
}

function createMockCtx(
  resolveBinary: TaskExecutionContext['resolveBinary'] = async () => null
): TaskExecutionContext {
  const controller = new AbortController()
  return {
    taskId: 'audio-test-task',
    signal: controller.signal,
    reportProgress: () => undefined,
    registerTempPath: () => () => undefined,
    allowOutputPath: async () => undefined,
    resolveBinary
  }
}

describe('audio FFmpeg arg builder & progress parser', () => {
  it('always specifies explicit -f <muxer> for every output format to support .part.*.tmp files', () => {
    for (const [format, spec] of Object.entries(AUDIO_FORMAT_SPECS)) {
      const options = AudioProcessOptionsSchema.parse({
        workflowMode: 'convert',
        format
      })
      const args = buildFfmpegTranscodeArgs({
        inputPath: '/tmp/in.flac',
        outputTempPath: `/tmp/out${spec.extension}.part.1234.tmp`,
        options
      })
      const fIdx = args.lastIndexOf('-f')
      expect(fIdx).toBeGreaterThan(-1)
      expect(args[fIdx + 1]).toBe(spec.muxer)
      expect(args[args.length - 1]).toBe(`/tmp/out${spec.extension}.part.1234.tmp`)
    }
  })

  it('clamps incompatible sample rates for MP3 (>48kHz), AAC (>96kHz), OGG CBR (>48kHz), Opus, and loudnorm', () => {
    expect(resolveSafeSampleRate('mp3', 'original', 96000)).toBe(48000)
    expect(resolveSafeSampleRate('mp3', 192000, 44100)).toBe(48000)
    expect(resolveSafeSampleRate('mp3', 'original', 44100)).toBeUndefined()
    expect(resolveSafeSampleRate('aac', 192000, 44100)).toBe(96000)
    expect(resolveSafeSampleRate('aac', 'original', 192000)).toBe(96000)
    expect(resolveSafeSampleRate('aac', 'original', 48000)).toBeUndefined()
    expect(resolveSafeSampleRate('ogg', 'original', 96000, { bitrateMode: 'cbr' })).toBe(48000)
    expect(resolveSafeSampleRate('ogg', 'original', 96000, { bitrateMode: 'vbr' })).toBeUndefined()
    expect(resolveSafeSampleRate('opus', 'original', 44100)).toBe(48000)
    expect(resolveSafeSampleRate('opus', 44100, 44100)).toBe(48000)
    expect(resolveSafeSampleRate('opus', 16000, 48000)).toBe(16000)
    expect(resolveSafeSampleRate('flac', 96000, 44100)).toBe(96000)

    // loudnorm always upsamples internally to 192 kHz, so `-ar` MUST be explicit when sampleRate is 'original'
    expect(resolveSafeSampleRate('aac', 'original', 44100, { normalizeLoudness: true })).toBe(44100)
    expect(resolveSafeSampleRate('flac', 'original', 44100, { normalizeLoudness: true })).toBe(44100)
    expect(resolveSafeSampleRate('mp3', 'original', 44100, { normalizeLoudness: true })).toBe(44100)
    expect(resolveSafeSampleRate('wav', 'original', undefined, { normalizeLoudness: true })).toBe(48000)
  })

  it('clamps libvorbis CBR safely and falls back to native vorbis/mjpeg cover/AIFF id3v2 when needed', () => {
    expect(resolveLibvorbisCbrSetting(320, 48000, 1)).toEqual({ mode: 'abr', bitrateKbps: 192 })
    expect(resolveLibvorbisCbrSetting(32, 48000, 2)).toEqual({ mode: 'abr', bitrateKbps: 64 })
    expect(resolveLibvorbisCbrSetting(512, 44100, 2)).toEqual({ mode: 'abr', bitrateKbps: 320 })
    expect(resolveLibvorbisCbrSetting(320, 16000, 2).mode).toBe('vbr')

    // Native vorbis fallback when libvorbis is absent from FFmpeg build
    const nativeOggArgs = buildFfmpegTranscodeArgs({
      inputPath: '/tmp/in.wav',
      outputTempPath: '/tmp/out.ogg.tmp',
      options: AudioProcessOptionsSchema.parse({
        workflowMode: 'convert',
        format: 'ogg',
        channels: 1
      }),
      availableEncoders: new Set(['vorbis', 'aac', 'flac', 'libmp3lame'])
    })
    expect(nativeOggArgs).toContain('vorbis')
    expect(nativeOggArgs).toContain('-strict')
    expect(nativeOggArgs[nativeOggArgs.indexOf('-ac') + 1]).toBe('2')

    // AIFF with preserveMetadata=false + preserveCover=true MUST still pass -write_id3v2 1
    const aiffArgs = buildFfmpegTranscodeArgs({
      inputPath: '/tmp/in.flac',
      outputTempPath: '/tmp/out.aiff.tmp',
      options: AudioProcessOptionsSchema.parse({
        workflowMode: 'convert',
        format: 'aiff',
        preserveMetadata: false,
        preserveCover: true
      }),
      sourceHasAttachedPic: true
    })
    expect(aiffArgs).toContain('-write_id3v2')
    expect(aiffArgs).toContain('attached_pic')

    // External WebP cover MUST transcode to mjpeg instead of -c:v copy
    const webpCoverArgs = buildFfmpegTranscodeArgs({
      inputPath: '/tmp/in.flac',
      outputTempPath: '/tmp/out.mp3.tmp',
      options: AudioProcessOptionsSchema.parse({
        workflowMode: 'convert',
        format: 'mp3',
        preserveCover: true
      }),
      coverImagePath: '/tmp/cover.webp',
      coverImageMime: 'image/webp'
    })
    expect(webpCoverArgs[webpCoverArgs.indexOf('-c:v') + 1]).toBe('mjpeg')
  })

  it('strips video/cover streams (-vn) for WAV, OGG, and Opus while mapping attached_pic for MP3/FLAC/AAC', () => {
    for (const fmt of ['wav', 'ogg', 'opus'] as const) {
      const args = buildFfmpegTranscodeArgs({
        inputPath: '/tmp/in.flac',
        outputTempPath: '/tmp/out.tmp',
        options: AudioProcessOptionsSchema.parse({
          workflowMode: 'convert',
          format: fmt,
          preserveCover: true
        }),
        sourceHasAttachedPic: true,
        coverImagePath: '/tmp/cover.png'
      })
      expect(args).toContain('-vn')
      expect(args).not.toContain('attached_pic')
    }

    const mp3Args = buildFfmpegTranscodeArgs({
      inputPath: '/tmp/in.flac',
      outputTempPath: '/tmp/out.tmp',
      options: AudioProcessOptionsSchema.parse({
        workflowMode: 'convert',
        format: 'mp3',
        preserveCover: true,
        normalizeLoudness: true
      }),
      coverImagePath: '/tmp/cover.png'
    })
    expect(mp3Args).toContain('attached_pic')
    expect(mp3Args).toContain('-af')
    expect(mp3Args).toContain('loudnorm=I=-16:TP=-1.5:LRA=11')
  })

  it('parses FFmpeg progress lines safely including N/A and negative edge values', () => {
    expect(parseFfmpegProgressLine('out_time_us=1250000')).toEqual({ outTimeUs: 1250000 })
    expect(parseFfmpegProgressLine('out_time_us=N/A')).toEqual({})
    expect(parseFfmpegProgressLine('out_time_us=-500')).toEqual({})
    expect(parseFfmpegProgressLine('progress=end')).toEqual({ done: true })
    expect(parseFfmpegProgressLine('bitrate=320.0kbits/s')).toEqual({})
  })

  it('formats output base names according to namingPattern and sanitizes invalid filename chars', () => {
    expect(
      resolveAudioBaseName('/music/12345.uc', 'artist-title', '', {
        artist: 'A/B:C',
        title: 'My*Song?'
      })
    ).toBe('A_B_C - My_Song_')
    expect(resolveAudioBaseName('/music/raw_name.ncm', 'artist-title', '_hq', undefined)).toBe(
      'raw_name_hq'
    )
    expect(
      resolveAudioBaseName('/music/raw.ncm', 'title-artist', '', {
        title: '晴天',
        artist: '周杰伦'
      })
    ).toBe('晴天 - 周杰伦')
  })
})

describe('audio-process end-to-end pipeline', () => {
  let tempDir: string
  let outDir: string

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'tw-audio-e2e-'))
    outDir = join(tempDir, 'out')
  })

  afterEach(async () => {
    await cleanupAudioPreviewCache()
    await rm(tempDir, { recursive: true, force: true })
  })

  it('runs zero-FFmpeg NCM unlock with tag/cover injection, lyric sync, and real FFmpeg transcoding when FFmpeg is available', async () => {
    const depManager = new DependencyManager({ getOverrides: () => ({}) })
    const ffmpegBin = await depManager.resolveBinary('ffmpeg')
    const ffprobeBin = await depManager.resolveBinary('ffprobe')
    if (!ffmpegBin || !ffprobeBin) {
      // Skip only on environments without local FFmpeg
      return
    }

    // 1. Generate a real 0.6s 48kHz stereo FLAC source using local FFmpeg
    const realFlacPath = join(tempDir, 'source.flac')
    const genRes = await runProcess(ffmpegBin.path, [
      '-nostdin',
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:sample_rate=48000:duration=0.6',
      '-ac',
      '2',
      '-c:a',
      'flac',
      realFlacPath
    ])
    expect(genRes.code).toBe(0)

    const rawFlacBytes = await readFile(realFlacPath)
    const ncmPath = join(tempDir, 'raw_track_01.ncm')
    const lrcPath = join(tempDir, 'raw_track_01.lrc')
    await writeFile(
      ncmPath,
      wrapInSyntheticNcm(
        rawFlacBytes,
        {
          musicName: '测试曲目',
          artist: [['测试歌手', 1]],
          album: '测试专辑',
          format: 'flac',
          duration: 600
        },
        TINY_PNG
      )
    )
    await writeFile(lrcPath, '[00:00.00]测试歌词\n', 'utf8')

    // 2. Mode 1: unlock-only with resolveBinary returning NULL (strictly proves zero FFmpeg dependency!)
    const unlockArtifact = await processAudioFile(
      ncmPath,
      {
        workflowMode: 'unlock-only',
        namingPattern: 'artist-title',
        preserveMetadata: true,
        preserveCover: true,
        copyLyrics: true,
        outputMode: 'custom-dir',
        customOutputDir: outDir
      },
      createMockCtx(async () => null)
    )

    expect(unlockArtifact.skipped).toBeFalsy()
    expect(unlockArtifact.outputPath).toBe(join(outDir, '测试歌手 - 测试曲目.flac'))
    const unlockedMeta = await probeWithFfprobe(unlockArtifact.outputPath, ffprobeBin.path)
    expect(unlockedMeta?.codec).toBe('flac')
    expect(unlockedMeta?.sampleRate).toBe(48000)
    expect(unlockedMeta?.tags?.title).toBe('测试曲目')
    expect(unlockedMeta?.tags?.artist).toBe('测试歌手')
    expect(unlockedMeta?.hasCover).toBe(true)
    // Companion .lrc must have been copied & renamed alongside the audio output
    const copiedLrc = await readFile(join(outDir, '测试歌手 - 测试曲目.lrc'), 'utf8')
    expect(copiedLrc).toContain('测试歌词')

    // 3. Mode 2: one-step NCM -> MP3 (44.1kHz, 192kbps, mono)
    const resolveRealBin: TaskExecutionContext['resolveBinary'] = async (id) =>
      id === 'ffmpeg' ? ffmpegBin.path : id === 'ffprobe' ? ffprobeBin.path : null

    const mp3Artifact = await processAudioFile(
      ncmPath,
      {
        workflowMode: 'convert',
        format: 'mp3',
        bitrateMode: 'cbr',
        bitrateKbps: 192,
        sampleRate: 44100,
        channels: 1,
        preserveMetadata: true,
        preserveCover: true,
        copyLyrics: false,
        outputMode: 'custom-dir',
        customOutputDir: outDir,
        filenameSuffix: '_car'
      },
      createMockCtx(resolveRealBin)
    )
    expect(mp3Artifact.outputPath.endsWith('.mp3')).toBe(true)
    const mp3Meta = await probeWithFfprobe(mp3Artifact.outputPath, ffprobeBin.path)
    expect(mp3Meta?.codec).toBe('mp3')
    expect(mp3Meta?.sampleRate).toBe(44100)
    expect(mp3Meta?.channels).toBe(1)
    expect(mp3Meta?.tags?.title).toBe('测试曲目')
    expect(mp3Meta?.hasCover).toBe(true)

    // 4. Mode 2: Opus transcode with 44100Hz requested (must auto-resample to 48000Hz without error)
    const opusArtifact = await processAudioFile(
      realFlacPath,
      {
        workflowMode: 'convert',
        format: 'opus',
        bitrateKbps: 96,
        sampleRate: 44100,
        preserveCover: true,
        outputMode: 'custom-dir',
        customOutputDir: outDir
      },
      createMockCtx(resolveRealBin)
    )
    const opusMeta = await probeWithFfprobe(opusArtifact.outputPath, ffprobeBin.path)
    expect(opusMeta?.codec).toBe('opus')
    expect(opusMeta?.sampleRate).toBe(48000)

    // 5. Mode 2: AAC + loudnorm + original sampleRate (must stay 44100 Hz, NOT inflate to 192 kHz!)
    const wav44Path = join(tempDir, 'tone_44k.wav')
    const gen44Res = await runProcess(ffmpegBin.path, [
      '-nostdin',
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:sample_rate=44100:duration=0.6',
      '-ac',
      '2',
      '-c:a',
      'pcm_s16le',
      wav44Path
    ])
    expect(gen44Res.code).toBe(0)

    const aacLoudnorm = await processAudioFile(
      wav44Path,
      {
        workflowMode: 'convert',
        format: 'aac',
        bitrateKbps: 192,
        sampleRate: 'original',
        normalizeLoudness: true,
        outputMode: 'custom-dir',
        customOutputDir: outDir,
        filenameSuffix: '_ln'
      },
      createMockCtx(resolveRealBin)
    )
    const aacMeta = await probeWithFfprobe(aacLoudnorm.outputPath, ffprobeBin.path)
    expect(aacMeta?.codec).toBe('aac')
    expect(aacMeta?.sampleRate).toBe(44100)

    // 6. Mode 2: AIFF with preserveMetadata=false + preserveCover=true from NCM must succeed
    const aiffCoverArtifact = await processAudioFile(
      ncmPath,
      {
        workflowMode: 'convert',
        format: 'aiff',
        preserveMetadata: false,
        preserveCover: true,
        outputMode: 'custom-dir',
        customOutputDir: outDir,
        filenameSuffix: '_aiffcov'
      },
      createMockCtx(resolveRealBin)
    )
    expect((await stat(aiffCoverArtifact.outputPath)).size).toBeGreaterThan(0)

    // 7. Mode 2: OGG transcode + stream-level tags preserved when converting Opus -> MP3
    const oggArtifact = await processAudioFile(
      wav44Path,
      {
        workflowMode: 'convert',
        format: 'ogg',
        bitrateMode: 'cbr',
        bitrateKbps: 192,
        channels: 1,
        outputMode: 'custom-dir',
        customOutputDir: outDir,
        filenameSuffix: '_ogg'
      },
      createMockCtx(resolveRealBin)
    )
    expect((await stat(oggArtifact.outputPath)).size).toBeGreaterThan(0)

    // Verify Opus stream-level tags survive transcoding to MP3
    const taggedOpusPath = join(tempDir, 'tagged.opus')
    const genOpusRes = await runProcess(ffmpegBin.path, [
      '-nostdin',
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-i',
      wav44Path,
      '-c:a',
      'libopus',
      '-ar',
      '48000',
      '-metadata',
      'title=流级标题',
      '-metadata',
      'artist=流级歌手',
      taggedOpusPath
    ])
    expect(genOpusRes.code).toBe(0)
    const opusToMp3 = await processAudioFile(
      taggedOpusPath,
      {
        workflowMode: 'convert',
        format: 'mp3',
        preserveMetadata: true,
        outputMode: 'custom-dir',
        customOutputDir: outDir
      },
      createMockCtx(resolveRealBin)
    )
    const opusToMp3Meta = await probeWithFfprobe(opusToMp3.outputPath, ffprobeBin.path)
    expect(opusToMp3Meta?.tags?.title).toBe('流级标题')
    expect(opusToMp3Meta?.tags?.artist).toBe('流级歌手')

    // 8. Verify zero leftover .tmp files in output directory
    const outFiles = await readdir(outDir)
    expect(outFiles.some((f) => f.endsWith('.tmp'))).toBe(false)

    // 9. Verify concurrent preview requests on encrypted NCM deduplicate without ENOENT race,
    //    and .m4a (AAC) preview transcodes to MP3 when FFmpeg is available.
    const [p1, p2] = await Promise.all([
      prepareAudioPreviewFile({
        filePath: ncmPath,
        allowOutputPath: async () => undefined,
        resolveBinary: resolveRealBin
      }),
      prepareAudioPreviewFile({
        filePath: ncmPath,
        allowOutputPath: async () => undefined,
        resolveBinary: resolveRealBin
      })
    ])
    expect(p1.container).toBe('flac')
    expect(p2.playablePath).toBe(p1.playablePath)
    expect((await stat(p1.playablePath)).size).toBe(rawFlacBytes.length)

    const m4aPreview = await prepareAudioPreviewFile({
      filePath: aacLoudnorm.outputPath,
      allowOutputPath: async () => undefined,
      resolveBinary: resolveRealBin
    })
    expect(m4aPreview.container).toBe('mp3')
    expect(m4aPreview.playablePath.endsWith('.mp3')).toBe(true)
  })
})
