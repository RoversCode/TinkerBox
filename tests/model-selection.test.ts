import { expect, it } from 'vitest'
import { createDefaultSettings, type DependencyStatus } from '../src/shared/core/settings'
import { IPC_CHANNELS } from '../src/shared/core/ipc'
import * as models from '../src/shared/tools/upscale/library'

const deps: DependencyStatus[] = [
  { id: 'realesrgan-ncnn-vulkan', source: 'bundled', available: true, models: ['upscayl-lite-4x'] },
  { id: 'upscayl-bin', available: true, models: ['upscayl-standard-4x', 'my-2x'] }
]
const video = 'nanovsr-1.7m'
const photo = 'realesrgan-x4plus'
const library: models.ModelLibrary = {
  directory: 'models',
  entries: [photo, video, 'nanovsr-5.4m'].map((id, i) => ({
    id,
    version: '1.0.1',
    installedVersion: '1.0.0',
    bytes: 20,
    installedBytes: 10,
    state: i === 0 ? 'installed' : i === 1 ? 'update' : 'damaged'
  }))
}

it('exposes dedicated model management channels instead of generic file operations', () => {
  for (const key of [
    'MODELS_LIST',
    'MODELS_INSTALL',
    'MODELS_CHECK',
    'MODELS_CANCEL',
    'MODELS_REMOVE',
    'MODELS_PROGRESS'
  ]) {
    expect(IPC_CHANNELS).toHaveProperty(key)
  }
})

it('uses only available packs and keeps image and video choices independent', () => {
  const settings = createDefaultSettings()
  settings.toolOptions['image-upscale'] = { model: 'upscayl-standard-4x', scale: 4, quality: 92 }
  settings.toolOptions['video-upscale'] = { model: video, scale: 3, keepAudio: false }
  const image = models.currentModel('image', settings, deps, library)
  expect(image.id).toBe(photo)
  expect(image.choices).not.toContain(video)
  expect(image.choices).not.toContain('upscayl-standard-4x')
  const selected = models.currentModel('video', settings, deps, library)
  expect(selected.id).toBe(video)
  expect(selected.choices).not.toContain('nanovsr-5.4m')
  expect(models.selectModel('image', 'my-2x', settings, deps, library)).toMatchObject({
    model: 'my-2x',
    scale: 2,
    quality: 92
  })
  expect(() => models.selectModel('image', video, settings, deps, library)).toThrow()
  expect(() => models.selectModel('video', 'nanovsr-5.4m', settings, deps, library)).toThrow()
  expect(models.afterRemoval(video, settings)).toEqual({
    'video-upscale': { model: 'nanovsr-644k', scale: 3, keepAudio: false }
  })
})

it('resets both tools to their bundled defaults on deletion without discarding other preferences', () => {
  const settings = createDefaultSettings()
  settings.toolOptions['image-upscale'] = { model: photo, scale: 4, format: 'webp' }
  settings.toolOptions['video-upscale'] = { model: photo, scale: 2, keepAudio: true }
  expect(models.afterRemoval(photo, settings)).toEqual({
    'image-upscale': { model: 'upscayl-lite-4x', scale: 4, format: 'webp' },
    'video-upscale': { model: 'nanovsr-644k', scale: 2, keepAudio: true }
  })
  expect(models.afterRemoval(video, settings)).toEqual({})
})
