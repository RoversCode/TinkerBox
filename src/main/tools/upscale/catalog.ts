import { verify } from 'node:crypto'
import { z } from 'zod'
import allowed from './model-files.json'

const manifest = z.strictObject({
  payload: z.strictObject({
    schema: z.literal(1),
    models: z
      .array(
        z.strictObject({
          id: z.string().regex(/^[a-z0-9][a-z0-9.-]{0,99}$/),
          version: z.string().regex(/^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/),
          files: z
            .array(
              z.strictObject({
                path: z.string(),
                bytes: z
                  .number()
                  .int()
                  .positive()
                  .max(512 * 1024 * 1024),
                sha256: z.string().regex(/^[0-9a-f]{64}$/)
              })
            )
            .min(1)
            .max(12)
        })
      )
      .min(1)
      .max(100)
  }),
  signature: z.string().length(88),
  publicKey: z.string()
})

export type Catalog = z.infer<typeof manifest>
export type ModelRelease = Catalog['payload']['models'][number]
export type ModelFile = ModelRelease['files'][number]

export function isManagedId(id: string): id is keyof typeof allowed {
  return Object.hasOwn(allowed, id)
}

export function readCatalog(raw: unknown, pinnedKey: string): Catalog {
  const parsed = manifest.safeParse(raw)
  if (!parsed.success) throw new Error('模型清单格式不正确')
  const { payload, signature, publicKey } = parsed.data
  if (
    publicKey !== pinnedKey ||
    !verify(null, Buffer.from(JSON.stringify(payload)), pinnedKey, Buffer.from(signature, 'base64'))
  ) {
    throw new Error('模型清单签名校验失败')
  }
  // Exact file names are fixed by the app. No network-provided URLs, paths or code.
  const seen = new Set<string>()
  for (const { id, files } of payload.models) {
    if (
      seen.has(id) ||
      (isManagedId(id) && JSON.stringify(files.map((f) => f.path)) !== JSON.stringify(allowed[id].files))
    ) {
      throw new Error('模型清单包含未知或缺失的文件')
    }
    seen.add(id)
  }
  return parsed.data
}

export function compareVersions(a: string, b: string) {
  const left = a.split('.').map(Number)
  const right = b.split('.').map(Number)
  return left[0] - right[0] || left[1] - right[1] || left[2] - right[2]
}

export function requireCompatibleVersions(candidate: Catalog, previous: Catalog) {
  for (const entry of previous.payload.models) {
    if (!isManagedId(entry.id)) continue
    const next = candidate.payload.models.find((m) => m.id === entry.id)
    if (!next) throw new Error('远程版本清单缺少已有模型，已保留本地清单')
    const difference = compareVersions(next.version, entry.version)
    if (difference < 0 || (difference === 0 && JSON.stringify(next.files) !== JSON.stringify(entry.files))) {
      throw new Error('远程模型版本较旧或同一版本的文件发生变化，已保留本地清单')
    }
  }
}
