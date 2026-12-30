import { app, BrowserWindow, ipcMain } from 'electron'
import { autoUpdater } from 'electron-updater'
import type { UpdateCheckResult, UpdateState } from '@shared/types'

const MIRROR_FEED = 'https://ghproxy.net/https://github.com/zzxiang007/GitGUI/releases/latest/download'
const DIRECT_FEED = 'https://github.com/zzxiang007/GitGUI/releases/latest/download'
const FALLBACK_DELAY_MS = 400

let state: UpdateState = { status: 'idle', version: '', percent: 0 }
let getWin: () => BrowserWindow | null = () => null
let feeds: string[] = []
let feedIndex = 0
let active: Promise<UpdateCheckResult> | null = null
let lastCheckError: unknown = null
let timer: NodeJS.Timeout | null = null

function push(): void {
  const win = getWin()
  if (win && !win.isDestroyed()) win.webContents.send('updater:state', state)
}

function setState(next: UpdateState): void {
  state = next
  push()
}

function currentStatus(): UpdateState['status'] {
  return state.status
}

function resolveFeeds(): string[] {
  const custom = process.env.GITGUI_UPDATE_FEED?.trim()
  if (custom) {
    return custom
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
  }
  return [MIRROR_FEED, DIRECT_FEED]
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const t = setTimeout(resolve, ms)
    t.unref?.()
  })
}

function shortError(e: unknown): string {
  const msg = String((e as Error)?.message ?? e)
  if (/ERR_UPDATER_CHANNEL_FILE_NOT_FOUND|Cannot find channel|404/i.test(msg)) return '更新源尚未发布最新版本'
  if (/ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN|net::ERR|socket hang up|ERR_INTERNET_DISCONNECTED/i.test(msg)) {
    return '无法连接更新服务器'
  }
  return msg.split('\n')[0].slice(0, 120) || '未知错误'
}

function applyFeed(): void {
  autoUpdater.setFeedURL({ provider: 'generic', url: feeds[feedIndex] })
}

function startCheck(): Promise<UpdateCheckResult> {
  if (active) return active
  const p = runChecks()
  active = p
  void p.finally(() => {
    if (active === p) active = null
  })
  return p
}

function checkNow(): Promise<UpdateCheckResult> {
  if (state.status === 'ready') return Promise.resolve({ status: 'ready', version: state.version })
  if (state.status === 'downloading') return Promise.resolve({ status: 'downloading', version: state.version })
  if (!feeds.length) feeds = resolveFeeds()
  if (!feeds.length) return Promise.resolve({ status: 'error', message: '未配置更新源' })
  if (feedIndex >= feeds.length) feedIndex = 0
  return startCheck()
}

async function runChecks(): Promise<UpdateCheckResult> {
  lastCheckError = null
  while (feedIndex < feeds.length) {
    applyFeed()
    setState({ status: 'checking', version: '', percent: 0 })
    let res: Awaited<ReturnType<typeof autoUpdater.checkForUpdates>>
    try {
      res = await autoUpdater.checkForUpdates()
    } catch (e) {
      lastCheckError = e
      console.error(`[updater] check failed (${feedIndex + 1}/${feeds.length}):`, (e as Error)?.message ?? e)
      feedIndex++
      continue
    }
    if (!res) {
      setState({ status: 'idle', version: '', percent: 0 })
      return { status: 'error', message: '当前环境未启用自动更新' }
    }
    const version = res.updateInfo.version
    if (!res.isUpdateAvailable) {
      feedIndex = 0
      setState({ status: 'idle', version: '', percent: 0 })
      return { status: 'latest', version }
    }
    if (state.status !== 'ready' && state.status !== 'downloading') {
      setState({ status: 'downloading', version, percent: 0 })
    }
    if (res.downloadPromise) {
      res.downloadPromise.catch((e) => {
        void handleDownloadError(e)
      })
    }
    return state.status === 'ready' ? { status: 'ready', version } : { status: 'downloading', version }
  }
  const message = lastCheckError ? shortError(lastCheckError) : '无法连接更新服务器'
  feedIndex = 0
  setState({ status: 'idle', version: '', percent: 0 })
  return { status: 'error', message }
}

async function handleDownloadError(e: unknown): Promise<void> {
  console.error('[updater] download failed:', (e as Error)?.message ?? e)
  if (state.status !== 'downloading') return
  feedIndex++
  if (feedIndex >= feeds.length) {
    feedIndex = 0
    setState({ status: 'idle', version: '', percent: 0 })
    return
  }
  setState({ status: 'idle', version: '', percent: 0 })
  await delay(FALLBACK_DELAY_MS)
  if (currentStatus() !== 'idle') return
  void startCheck().catch((err) => console.error('[updater] retry failed:', (err as Error)?.message ?? err))
}

function autoCheck(): void {
  void checkNow().then((res) => {
    if (res.status === 'error') console.error('[updater] auto check failed:', res.message)
  })
}

export function initUpdater(getter: () => BrowserWindow | null): void {
  getWin = getter
  if (!app.isPackaged && process.env.GITGUI_DEV_UPDATE !== '1') return
  if (process.env.GITGUI_DEV_UPDATE === '1') autoUpdater.forceDevUpdateConfig = true

  feeds = resolveFeeds()
  autoUpdater.autoDownload = true
  autoUpdater.autoInstallOnAppQuit = true
  autoUpdater.disableDifferentialDownload = true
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
    feedIndex = 0
    setState({ status: 'ready', version: info.version, percent: 100 })
  })
  autoUpdater.on('error', (e) => {
    console.error('[updater] error:', (e as Error)?.message ?? e)
  })

  ipcMain.handle('updater:state', () => state)
  ipcMain.handle('updater:check', () => checkNow())
  ipcMain.on('updater:install', () => {
    if (state.status !== 'ready') return
    setImmediate(() => autoUpdater.quitAndInstall(true, true))
  })

  // 启动后稍晚再检查，避免与首屏加载抢资源；之后每 4 小时检查一次
  const first = setTimeout(autoCheck, 6000)
  first.unref?.()
  timer = setInterval(autoCheck, 4 * 60 * 60 * 1000)
  timer.unref?.()
}