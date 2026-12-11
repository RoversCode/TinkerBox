import { app, BrowserWindow, protocol, shell } from 'electron'
import { join } from 'node:path'
import { IPC_CHANNELS } from '@shared/core/ipc'
import {
  APP_CUSTOM_SCHEME,
  WORKBENCH_APP_ORIGIN,
  registerAppProtocolHandler
} from './core/app-protocol'
import { DependencyManager } from './core/dependency-manager'
import { SessionFileAllowlist } from './core/file-allowlist'
import { registerIpcHandlers } from './core/ipc-router'
import {
  LOCAL_MEDIA_CUSTOM_SCHEME,
  registerLocalMediaProtocolHandler
} from './core/local-media-protocol'
import { SettingsStore } from './core/settings-store'
import { TaskManager } from './core/task-manager'
import { cleanupAudioPreviewCache } from './tools/audio-process/preview-cache'
import { getBackendToolHandler } from './tools/registry'

// Electron requires registerSchemesAsPrivileged to be called ONCE before app.whenReady().
protocol.registerSchemesAsPrivileged([APP_CUSTOM_SCHEME, LOCAL_MEDIA_CUSTOM_SCHEME])

let mainWindow: BrowserWindow | null = null
let taskManager: TaskManager | null = null

function createMainWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1240,
    height: 820,
    minWidth: 960,
    minHeight: 660,
    show: false,
    title: 'TinkerBox',
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    trafficLightPosition: process.platform === 'darwin' ? { x: 16, y: 16 } : undefined,
    backgroundColor: '#0f172a',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  })

  win.on('ready-to-show', () => {
    win.show()
  })

  win.webContents.setWindowOpenHandler((details) => {
    if (details.url.startsWith('https://') || details.url.startsWith('http://')) {
      void shell.openExternal(details.url)
    }
    return { action: 'deny' }
  })

  if (!app.isPackaged && process.env.ELECTRON_RENDERER_URL) {
    void win.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    void win.loadURL(`${WORKBENCH_APP_ORIGIN}/index.html`)
  }

  win.on('closed', () => {
    if (mainWindow === win) {
      mainWindow = null
    }
  })

  return win
}

const gotSingleInstanceLock = app.requestSingleInstanceLock()

if (!gotSingleInstanceLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.focus()
    }
  })

  app.whenReady().then(async () => {
    app.setAppUserModelId('com.roverscode.tinkerbox')

    const allowlist = new SessionFileAllowlist()
    const settingsStore = new SettingsStore(app.getPath('userData'))
    const initialSettings = await settingsStore.load()

    const dependencyManager = new DependencyManager({
      resourcesPath: app.isPackaged ? process.resourcesPath : join(app.getAppPath(), 'resources'),
      getOverrides: () => settingsStore.getSnapshot().binaryOverrides
    })

    taskManager = new TaskManager({
      maxConcurrency: initialSettings.maxConcurrency,
      resolveHandler: (toolId) => getBackendToolHandler(toolId),
      allowOutputPath: async (outputPath) => {
        await allowlist.allow(outputPath)
      },
      resolveBinary: async (id) => {
        const res = await dependencyManager.resolveBinary(id)
        return res?.path ?? null
      },
      onTasksChanged: (tasks) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send(IPC_CHANNELS.TASKS_UPDATED, tasks)
        }
      }
    })

    registerAppProtocolHandler(join(__dirname, '../renderer'))
    registerLocalMediaProtocolHandler(allowlist)

    registerIpcHandlers({
      getMainWindow: () => mainWindow,
      allowlist,
      settingsStore,
      dependencyManager,
      taskManager
    })

    mainWindow = createMainWindow()

    // Warm dependency cache asynchronously without blocking startup
    void dependencyManager.checkAll(false)

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        mainWindow = createMainWindow()
      }
    })
  })

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit()
    }
  })

  let isShuttingDown = false
  app.on('before-quit', (event) => {
    if (isShuttingDown || !taskManager) return
    event.preventDefault()
    isShuttingDown = true
    void Promise.allSettled([taskManager.shutdown(), cleanupAudioPreviewCache()]).finally(() => {
      app.quit()
    })
  })
}
