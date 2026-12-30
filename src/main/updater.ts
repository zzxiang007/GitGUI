import { app, BrowserWindow, ipcMain } from 'electron'
import { autoUpdater } from 'electron-updater'
import type { UpdateState } from '@shared/types'

let state: UpdateState = { status: 'idle', version: '', percent: 0 }
let getWin: () => BrowserWindow | null = () => null
let checking = false
let timer: NodeJS.Timeout | null = null

function push(): void {
  const win = getWin()
  if (win && !win.isDestroyed()) win.webContents.send('updater:state', state)
}

function setState(next: UpdateState): void {
  state = next
  push()
}

function check(): void {
  if (checking || state.status === 'downloading' || state.status === 'ready') return
  checking = true
  autoUpdater
    .checkForUpdates()
    .catch((e) => console.error('[updater] check failed:', (e as Error)?.message ?? e))
    .finally(() => {
      checking = false
    })
}

export function initUpdater(getter: () => BrowserWindow | null): void {
  getWin = getter
  if (!app.isPackaged && process.env.GITGUI_DEV_UPDATE !== '1') return
  if (process.env.GITGUI_DEV_UPDATE === '1') autoUpdater.forceDevUpdateConfig = true

  autoUpdater.autoDownload = true
  autoUpdater.autoInstallOnAppQuit = true
  autoUpdater.logger = {
    info: () => {},
    warn: () => {},
    error: (...args: unknown[]) => console.error('[updater]', ...args),
    debug: () => {}
  } as unknown as typeof autoUpdater.logger

  autoUpdater.on('update-available', (info) => {
    setState({ status: 'downloading', version: info.version, percent: 0 })
  })
  autoUpdater.on('download-progress', (p) => {
    if (state.status !== 'downloading') return
    const percent = Math.min(99, Math.round(p.percent))
    if (percent !== state.percent) setState({ status: 'downloading', version: state.version, percent })
  })
  autoUpdater.on('update-downloaded', (info) => {
    setState({ status: 'ready', version: info.version, percent: 100 })
  })
  autoUpdater.on('update-not-available', () => {
    checking = false
  })
  autoUpdater.on('error', (e) => {
    checking = false
    console.error('[updater] error:', (e as Error)?.message ?? e)
    if (state.status !== 'idle') setState({ status: 'idle', version: '', percent: 0 })
  })

  ipcMain.handle('updater:state', () => state)
  ipcMain.on('updater:install', () => {
    if (state.status !== 'ready') return
    setImmediate(() => autoUpdater.quitAndInstall(true, true))
  })
  ipcMain.on('updater:check', () => {
    check()
  })

  // 启动后稍晚再检查，避免与首屏加载抢资源；之后每 4 小时检查一次
  setTimeout(check, 6000)
  timer = setInterval(check, 4 * 60 * 60 * 1000)
  timer.unref?.()
}