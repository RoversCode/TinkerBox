import type { WorkbenchAPI } from '@shared/core/ipc'

declare global {
  interface Window {
    workbench: WorkbenchAPI
  }
}

export {}
