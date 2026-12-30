import { app, BrowserWindow, clipboard, ipcMain, nativeTheme, protocol, shell } from 'electron'
import { existsSync, promises as fs } from 'node:fs'
import { join, normalize } from 'node:path'
import * as git from './git'
import * as merge from './merge'
import * as fsNav from './fsNav'
import { registerMediaProtocol } from './media'
import { initUpdater } from './updater'
import { runPrecommitChecks } from './checks'
import { addRecent, loadRecent, removeRecent } from './store'
import type { FileResolution, OpenResult, PrecommitStep, StartupData, ViewName } from '@shared/types'

let win: BrowserWindow | null = null
let currentRepo: string | null = null
let pendingOpen: Promise<OpenResult> | null = null

protocol.registerSchemesAsPrivileged([
  { scheme: 'gitgui', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }
])
nativeTheme.themeSource = 'light'

function appIconPath(): string | undefined {
  const p = join(app.getAppPath(), 'build', process.platform === 'win32' ? 'icon.ico' : 'icon.png')
  return existsSync(p) ? p : undefined
}

function argValue(prefix: string): string | null {
  const a = process.argv.find((x) => x.startsWith(prefix))
  return a ? a.slice(prefix.length) : null
}

async function openRepo(rawPath: string): Promise<OpenResult> {
  if (currentRepo) await merge.abortForClose(currentRepo).catch(() => {})
  merge.resetPullSession()
  const res = await git.openRepoAt(rawPath, (top) => addRecent(top))
  if (res.ok && res.status) currentRepo = res.status.path
  return res
}

function requireRepo(): string {
  if (!currentRepo) throw new Error('未打开仓库')
  return currentRepo
}

function createWindow(): void {
  const shotPath = argValue('--screenshot=')
  const shotW = Number(argValue('--w=')) || 1440
  const shotH = Number(argValue('--h=')) || 900
  win = new BrowserWindow({
    width: shotPath ? shotW : 1280,
    height: shotPath ? shotH : 800,
    useContentSize: !!shotPath,
    minWidth: 900,
    minHeight: 600,
    backgroundColor: '#ffffff',
    icon: appIconPath(),
    frame: false,
    show: false,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  })

  win.once('ready-to-show', () => win?.show())
  win.on('maximize', () => win?.webContents.send('win:maximized', true))
  win.on('unmaximize', () => win?.webContents.send('win:maximized', false))

  if (process.env.ELECTRON_RENDERER_URL) {
    win.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    win.loadFile(join(__dirname, '../renderer/index.html'))
  }

  win.webContents.on('did-finish-load', async () => {
    if (!shotPath) return
    await new Promise((r) => setTimeout(r, 2400))
    try {
      const img = await win!.webContents.capturePage()
      await fs.writeFile(shotPath, img.toPNG())
    } finally {
      app.quit()
    }
  })
}

function registerIpc(): void {
  ipcMain.handle('app:startup', async (): Promise<StartupData> => {
    const v = argValue('--view=') as ViewName | null
    const view: ViewName = v === 'history' || v === 'stats' || v === 'explorer' ? v : 'changes'
    let status = null
    if (pendingOpen) {
      // 复用启动时那次仓库扫描的结果，不再重复跑一次 status
      const r = await pendingOpen
      pendingOpen = null
      if (r.ok && r.status) status = r.status
    } else if (currentRepo) {
      status = await git.getStatus(currentRepo).catch(() => null)
    } else if (!argValue('--ui=') && !argValue('--screenshot=')) {
      // 启动直接进入上次打开仓库的变更视图；仓库不可用时回落欢迎页
      const last = loadRecent()[0]
      if (last) {
        const r = await openRepo(last.path)
        if (r.ok && r.status) status = r.status
      }
    }
    return { status, recent: loadRecent(), view, open: argValue('--ui='), dir: argValue('--dir='), tab: argValue('--uitab=') }
  })

  ipcMain.handle('app:version', () => app.getVersion())
  ipcMain.handle('fs:listDir', (_e, p: string) => fsNav.listDir(p))
  ipcMain.handle('fs:drives', () => fsNav.listDrives())

  ipcMain.handle('repo:open', (_e, p: string) => openRepo(p))

  ipcMain.handle('repo:recent', () => loadRecent())
  ipcMain.handle('repo:removeRecent', (_e, p: string) => removeRecent(p))

  ipcMain.handle('repo:clone', async (_e, url: string, dir: string): Promise<OpenResult> => {
    const r = await git.cloneRepo(url, dir)
    if (!r.ok) return r
    return openRepo(normalize(dir.trim()))
  })

  ipcMain.handle('repo:close', async () => {
    if (currentRepo) await merge.abortForClose(currentRepo).catch(() => {})
    merge.resetPullSession()
    currentRepo = null
  })

  ipcMain.handle('git:status', () => git.getStatus(requireRepo()))
  ipcMain.handle('git:diff', (_e, p: string, staged: boolean, untracked?: boolean) => git.diffFileCached(requireRepo(), p, staged, !!untracked))
  ipcMain.handle('git:stage', (_e, paths: string[]) => git.stageFiles(requireRepo(), paths))
  ipcMain.handle('git:unstage', (_e, paths: string[]) => git.unstageFiles(requireRepo(), paths))
  ipcMain.handle('git:discard', (_e, paths: string[]) => git.discardFiles(requireRepo(), paths))
  ipcMain.handle('git:discardAll', () => git.discardAllChanges(requireRepo()))
  ipcMain.handle('git:commit', (_e, title: string, desc: string) => git.commitChanges(requireRepo(), title, desc))
  ipcMain.handle('git:precommitChecks', async (_e, stagedPaths: string[], skipFormat: boolean) => {
    const repo = requireRepo()
    const send = (step: PrecommitStep): void => {
      if (win && !win.isDestroyed()) win.webContents.send('git:precommitProgress', step)
    }
    const report = await runPrecommitChecks(repo, stagedPaths, { skipFormat }, send)
    const formatRan = report.steps.some((s) => s.id === 'format' && (s.status === 'pass' || s.status === 'fail'))
    if (formatRan) {
      const existing: string[] = []
      for (const p of stagedPaths) {
        try {
          await fs.access(join(repo, p))
          existing.push(p)
        } catch {
          /* 已删除的文件不需要重新暂存 */
        }
      }
      if (existing.length) {
        try {
          await git.stageFiles(repo, existing)
          report.restaged = true
        } catch (e) {
          report.ok = false
          report.restageError = String((e as Error)?.message ?? e)
        }
      }
    }
    return report
  })
  ipcMain.handle('git:pendingAction', () => merge.pendingSession(requireRepo()))
  ipcMain.handle('git:finishPending', () => merge.finishPending(requireRepo()))
  ipcMain.handle('git:abortPending', () => merge.abortPending(requireRepo()))
  ipcMain.handle('git:branches', () => git.listBranches(requireRepo()))
  ipcMain.handle('git:remoteBranches', () => git.listRemoteBranches(requireRepo()))
  ipcMain.handle('git:tags', () => git.listTags(requireRepo()))
  ipcMain.handle('git:branch:switch', (_e, name: string) => git.switchBranch(requireRepo(), name))
  ipcMain.handle('git:branch:create', (_e, name: string) => git.createBranch(requireRepo(), name))
  ipcMain.handle('git:branch:merge', (_e, name: string) => merge.mergeBranchAuto(requireRepo(), name))
  ipcMain.handle('git:branch:delete', (_e, name: string) => git.deleteBranch(requireRepo(), name))
  ipcMain.handle('git:branch:checkoutRemote', (_e, full: string) => git.checkoutRemote(requireRepo(), full))
  ipcMain.handle('git:tag:create', (_e, name: string) => git.createTag(requireRepo(), name))
  ipcMain.handle('git:tag:push', (_e, name: string) => git.pushTag(requireRepo(), name))
  ipcMain.handle('git:stashes', () => git.listStashes(requireRepo()))
  ipcMain.handle('git:stash:save', (_e, message: string) => git.stashSave(requireRepo(), message))
  ipcMain.handle('git:stash:pop', (_e, ref: string) => merge.stashPopAuto(requireRepo(), ref))
  ipcMain.handle('git:fetch', () => git.fetchRemote(requireRepo()))
  ipcMain.handle('git:pull', () => merge.pullAuto(requireRepo()))
  ipcMain.handle('git:resolvePull', (_e, resolutions: FileResolution[]) => merge.resolvePull(requireRepo(), resolutions))
  ipcMain.handle('git:abortPull', () => merge.abortPull(requireRepo()))
  ipcMain.handle('git:push', () => git.pushRemote(requireRepo()))
  ipcMain.handle('git:applyHunk', (_e, p: string, staged: boolean, patch: string) => git.applyHunk(requireRepo(), p, staged, patch))
  ipcMain.handle('git:ignore', (_e, paths: string[]) => git.ignorePaths(requireRepo(), paths))
  ipcMain.handle('git:commits', (_e, limit: number, path?: string) => git.listCommits(requireRepo(), limit, path))
  ipcMain.handle('git:files', () => git.listWorktreeFiles(requireRepo()))
  ipcMain.handle('git:fileCommits', (_e, p: string, limit?: number) => git.listFileCommits(requireRepo(), p, limit))
  ipcMain.handle('git:commitDetail', (_e, hash: string) => git.commitDetailCached(requireRepo(), hash))
  ipcMain.handle('git:commitFileDiff', (_e, hash: string, p: string) => git.commitFileDiffCached(requireRepo(), hash, p))
  ipcMain.handle('git:fileAtCommit', (_e, hash: string, p: string) => git.fileAtCommit(requireRepo(), hash, p))
  ipcMain.handle('git:blame', (_e, p: string) => git.blameFile(requireRepo(), p))
  ipcMain.handle('git:compareBranches', (_e, base: string, head: string) => git.compareBranches(requireRepo(), base, head))
  ipcMain.handle('git:compareFileDiff', (_e, base: string, head: string, p: string) =>
    git.compareFileDiff(requireRepo(), base, head, p)
  )
  ipcMain.handle('git:fileBranchDiff', (_e, branch: string, p: string) =>
    git.fileBranchDiff(requireRepo(), branch, p)
  )
  ipcMain.handle('git:stats', (_e, key?: string) => git.getStats(requireRepo(), typeof key === 'string' ? key : undefined))

  ipcMain.handle('shell:reveal', async (_e, p?: string) => {
    const repo = currentRepo
    if (!repo) return
    if (p) shell.showItemInFolder(join(repo, p))
    else await shell.openPath(repo)
  })

  ipcMain.handle('shell:openFile', async (_e, rel: string) => {
    const full = join(requireRepo(), rel)
    const err = await shell.openPath(full)
    if (err) throw new Error(err)
  })

  ipcMain.handle('clipboard:write', (_e, text: string) => {
    clipboard.writeText(text)
  })

  ipcMain.on('win:min', () => win?.minimize())
  ipcMain.on('win:max', () => {
    if (!win) return
    if (win.isMaximized()) win.unmaximize()
    else win.maximize()
  })
  ipcMain.on('win:close', () => win?.close())
  ipcMain.handle('win:isMaximized', () => win?.isMaximized() ?? false)
}

app.disableHardwareAcceleration()

app.whenReady().then(async () => {
  if (process.platform === 'win32') app.setAppUserModelId('com.gitgui.app')
  registerMediaProtocol(() => currentRepo)
  const repoArg = argValue('--repo=')
  // 窗口先创建先绘制，仓库扫描与渲染层启动并行进行
  if (repoArg) pendingOpen = openRepo(repoArg)
  registerIpc()
  createWindow()
  initUpdater(() => win)
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})