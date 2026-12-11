import * as pdfjsLib from 'pdfjs-dist'
import type { PdfToImageOptions } from '@shared/tools/pdf-to-image/manifest'

let workerConfigured = false

function getPdfJsAssetUrl(subpath: string): string {
  return new URL(`./pdfjs/${subpath}`, window.location.href).toString()
}

function ensureWorkerConfigured(): void {
  if (workerConfigured) return
  pdfjsLib.GlobalWorkerOptions.workerSrc = getPdfJsAssetUrl('pdf.worker.min.mjs')
  workerConfigured = true
}

function getDocumentParams(filePath: string, password?: string) {
  ensureWorkerConfigured()
  return {
    url: window.workbench.getLocalMediaUrl(filePath),
    password,
    cMapUrl: getPdfJsAssetUrl('cmaps/'),
    cMapPacked: true,
    standardFontDataUrl: getPdfJsAssetUrl('standard_fonts/'),
    wasmUrl: getPdfJsAssetUrl('wasm/')
  }
}

export class PdfPasswordRequiredError extends Error {
  readonly incorrectPassword: boolean
  constructor(incorrectPassword: boolean) {
    super(incorrectPassword ? 'PDF 打开密码不正确，请重新输入' : '此 PDF 受密码保护，请输入打开密码')
    this.name = 'PdfPasswordRequiredError'
    this.incorrectPassword = incorrectPassword
  }
}

export interface PdfInspectResult {
  numPages: number
  pageWidthPt: number
  pageHeightPt: number
  thumbnailDataUrl: string
}

async function canvasToPngBytes(canvas: HTMLCanvasElement): Promise<Uint8Array> {
  const blob = await new Promise<Blob | null>((resolve) => {
    canvas.toBlob((b) => resolve(b), 'image/png')
  })
  if (!blob) {
    throw new Error('Canvas 图像导出失败')
  }
  const buffer = await blob.arrayBuffer()
  return new Uint8Array(buffer)
}

export async function inspectPdfDocument(
  filePath: string,
  password?: string
): Promise<PdfInspectResult> {
  const loadingTask = pdfjsLib.getDocument(getDocumentParams(filePath, password))
  let pdfDoc: pdfjsLib.PDFDocumentProxy | null = null

  try {
    pdfDoc = await loadingTask.promise
    const numPages = pdfDoc.numPages
    const firstPage = await pdfDoc.getPage(1)

    try {
      const baseViewport = firstPage.getViewport({ scale: 1 })
      const thumbScale = Math.min(180 / Math.max(1, baseViewport.width), 240 / Math.max(1, baseViewport.height), 1)
      const thumbViewport = firstPage.getViewport({ scale: Math.max(0.1, thumbScale) })

      const canvas = document.createElement('canvas')
      canvas.width = Math.max(1, Math.round(thumbViewport.width))
      canvas.height = Math.max(1, Math.round(thumbViewport.height))

      const ctx = canvas.getContext('2d')
      if (ctx) {
        ctx.fillStyle = '#ffffff'
        ctx.fillRect(0, 0, canvas.width, canvas.height)
      }

      await firstPage.render({
        canvas,
        viewport: thumbViewport,
        background: '#ffffff'
      }).promise

      const thumbnailDataUrl = canvas.toDataURL('image/jpeg', 0.82)
      canvas.width = 0
      canvas.height = 0

      return {
        numPages,
        pageWidthPt: Math.round(baseViewport.width),
        pageHeightPt: Math.round(baseViewport.height),
        thumbnailDataUrl
      }
    } finally {
      firstPage.cleanup()
    }
  } catch (err) {
    const maybeErr = err as { name?: string; code?: number }
    if (maybeErr?.name === 'PasswordException') {
      const incorrect = maybeErr.code === pdfjsLib.PasswordResponses.INCORRECT_PASSWORD
      throw new PdfPasswordRequiredError(incorrect)
    }
    throw err
  } finally {
    if (pdfDoc) {
      await pdfDoc.cleanup(false).catch(() => undefined)
    }
    await loadingTask.destroy().catch(() => undefined)
  }
}

export interface ExportPdfParams {
  filePath: string
  title: string
  password?: string
  pages: number[]
  totalDocPages: number
  options: PdfToImageOptions
  signal?: AbortSignal
  onTaskStarted?: (taskId: string, outputDir: string) => void
  onPageProgress?: (done: number, total: number) => void
}

export interface ExportPdfResult {
  taskId: string
  outputDir: string
  status: 'completed' | 'cancelled' | 'failed'
  exportedCount: number
  skippedCount: number
  error?: string
}

export async function exportPdfToImages(params: ExportPdfParams): Promise<ExportPdfResult> {
  const {
    filePath,
    title,
    password,
    pages,
    totalDocPages,
    options,
    signal,
    onTaskStarted,
    onPageProgress
  } = params

  if (signal?.aborted) {
    return {
      taskId: '',
      outputDir: '',
      status: 'cancelled',
      exportedCount: 0,
      skippedCount: 0
    }
  }

  const loadingTask = pdfjsLib.getDocument(getDocumentParams(filePath, password))
  let pdfDoc: pdfjsLib.PDFDocumentProxy | null = null
  let session: { taskId: string; outputDir: string; baseName: string } | null = null
  let exportedCount = 0
  let skippedCount = 0
  let lastOutputPath: string | undefined

  const onAbort = (): void => {
    void loadingTask.destroy().catch(() => undefined)
  }
  signal?.addEventListener('abort', onAbort, { once: true })

  try {
    pdfDoc = await loadingTask.promise

    if (signal?.aborted) {
      return {
        taskId: '',
        outputDir: '',
        status: 'cancelled',
        exportedCount: 0,
        skippedCount: 0
      }
    }

    session = await window.workbench.pdfStartSession({
      inputPath: filePath,
      title,
      totalPages: pages.length,
      outputOrg: options.outputOrg,
      outputMode: options.outputMode,
      customOutputDir: options.customOutputDir
    })

    onTaskStarted?.(session.taskId, session.outputDir)

    const scale = options.dpi / 72
    const totalDigits = String(Math.max(totalDocPages, pages[pages.length - 1] ?? 1)).length

    for (let i = 0; i < pages.length; i++) {
      if (signal?.aborted) {
        await window.workbench.pdfFinishSession({
          taskId: session.taskId,
          status: 'cancelled',
          lastOutputPath,
          exportedCount,
          skippedCount
        })
        return {
          taskId: session.taskId,
          outputDir: session.outputDir,
          status: 'cancelled',
          exportedCount,
          skippedCount
        }
      }

      const pageNumber = pages[i]
      const page = await pdfDoc.getPage(pageNumber)
      const canvas = document.createElement('canvas')

      try {
        const viewport = page.getViewport({ scale })
        canvas.width = Math.max(1, Math.round(viewport.width))
        canvas.height = Math.max(1, Math.round(viewport.height))

        const ctx = canvas.getContext('2d')
        if (ctx) {
          ctx.fillStyle = '#ffffff'
          ctx.fillRect(0, 0, canvas.width, canvas.height)
        }

        const renderTask = page.render({
          canvas,
          viewport,
          background: '#ffffff'
        })

        const cancelRender = (): void => {
          renderTask.cancel()
        }
        signal?.addEventListener('abort', cancelRender, { once: true })
        try {
          await renderTask.promise
        } finally {
          signal?.removeEventListener('abort', cancelRender)
        }

        if (signal?.aborted) {
          await window.workbench.pdfFinishSession({
            taskId: session.taskId,
            status: 'cancelled',
            lastOutputPath,
            exportedCount,
            skippedCount
          })
          return {
            taskId: session.taskId,
            outputDir: session.outputDir,
            status: 'cancelled',
            exportedCount,
            skippedCount
          }
        }

        const pngData = await canvasToPngBytes(canvas)

        const res = await window.workbench.pdfSavePage({
          taskId: session.taskId,
          pageNumber,
          pageIndex: i,
          totalPages: pages.length,
          totalDigits,
          dpi: options.dpi,
          format: options.format,
          quality: options.quality,
          conflictPolicy: options.conflictPolicy,
          pngData
        })

        if (res.cancelled || signal?.aborted) {
          await window.workbench.pdfFinishSession({
            taskId: session.taskId,
            status: 'cancelled',
            lastOutputPath,
            exportedCount,
            skippedCount
          })
          return {
            taskId: session.taskId,
            outputDir: session.outputDir,
            status: 'cancelled',
            exportedCount,
            skippedCount
          }
        }

        if (res.skipped) {
          skippedCount++
        } else {
          exportedCount++
        }
        if (res.outputPath) {
          lastOutputPath = res.outputPath
        }

        onPageProgress?.(i + 1, pages.length)
      } finally {
        page.cleanup()
        canvas.width = 0
        canvas.height = 0
      }
    }

    const finishedTask = await window.workbench.pdfFinishSession({
      taskId: session.taskId,
      status: signal?.aborted ? 'cancelled' : 'completed',
      lastOutputPath,
      exportedCount,
      skippedCount
    })

    const finalStatus: 'completed' | 'cancelled' =
      finishedTask?.status === 'cancelled' || signal?.aborted ? 'cancelled' : 'completed'

    return {
      taskId: session.taskId,
      outputDir: session.outputDir,
      status: finalStatus,
      exportedCount,
      skippedCount
    }
  } catch (err) {
    if (signal?.aborted) {
      if (session) {
        await window.workbench.pdfFinishSession({
          taskId: session.taskId,
          status: 'cancelled',
          lastOutputPath,
          exportedCount,
          skippedCount
        })
      }
      return {
        taskId: session?.taskId ?? '',
        outputDir: session?.outputDir ?? '',
        status: 'cancelled',
        exportedCount,
        skippedCount
      }
    }

    const message = err instanceof Error ? err.message : String(err)
    if (session) {
      await window.workbench.pdfFinishSession({
        taskId: session.taskId,
        status: 'failed',
        lastOutputPath,
        exportedCount,
        skippedCount,
        error: message
      })
      return {
        taskId: session.taskId,
        outputDir: session.outputDir,
        status: 'failed',
        exportedCount,
        skippedCount,
        error: message
      }
    }
    throw err
  } finally {
    signal?.removeEventListener('abort', onAbort)
    if (pdfDoc) {
      await pdfDoc.cleanup(false).catch(() => undefined)
    }
    await loadingTask.destroy().catch(() => undefined)
  }
}
