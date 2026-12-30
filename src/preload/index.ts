import { contextBridge, ipcRenderer } from 'electron'
import type { GitApi } from '@shared/types'

const api: GitApi = {
  startup: () => ipcRenderer.invoke('app:startup'),
  listDir: (path) => ipcRenderer.invoke('fs:listDir', path),
  listDrives: () => ipcRenderer.invoke('fs:drives'),
  openRepo: (path) => ipcRenderer.invoke('repo:open', path),
  recentRepos: () => ipcRenderer.invoke('repo:recent'),
  removeRecent: (path) => ipcRenderer.invoke('repo:removeRecent', path),
  cloneRepo: (url, dir) => ipcRenderer.invoke('repo:clone', url, dir),
  closeRepo: () => ipcRenderer.invoke('repo:close'),
  status: () => ipcRenderer.invoke('git:status'),
  diffFile: (path, staged, untracked) => ipcRenderer.invoke('git:diff', path, staged, untracked),
  stage: (paths) => ipcRenderer.invoke('git:stage', paths),
  unstage: (paths) => ipcRenderer.invoke('git:unstage', paths),
  discard: (paths) => ipcRenderer.invoke('git:discard', paths),
  discardAll: () => ipcRenderer.invoke('git:discardAll'),
  commit: (title, desc) => ipcRenderer.invoke('git:commit', title, desc),
  precommitChecks: (stagedPaths, skipFormat) => ipcRenderer.invoke('git:precommitChecks', stagedPaths, skipFormat),
  onPrecommitProgress: (cb) => {
    ipcRenderer.on('git:precommitProgress', (_e, step) => cb(step))
  },
  pendingAction: () => ipcRenderer.invoke('git:pendingAction'),
  finishPending: () => ipcRenderer.invoke('git:finishPending'),
  abortPending: () => ipcRenderer.invoke('git:abortPending'),
  branches: () => ipcRenderer.invoke('git:branches'),
  remoteBranches: () => ipcRenderer.invoke('git:remoteBranches'),
  tags: () => ipcRenderer.invoke('git:tags'),
  switchBranch: (name) => ipcRenderer.invoke('git:branch:switch', name),
  createBranch: (name) => ipcRenderer.invoke('git:branch:create', name),
  mergeBranch: (name) => ipcRenderer.invoke('git:branch:merge', name),
  deleteBranch: (name) => ipcRenderer.invoke('git:branch:delete', name),
  checkoutRemote: (full) => ipcRenderer.invoke('git:branch:checkoutRemote', full),
  createTag: (name) => ipcRenderer.invoke('git:tag:create', name),
  pushTag: (name) => ipcRenderer.invoke('git:tag:push', name),
  stashes: () => ipcRenderer.invoke('git:stashes'),
  stashSave: (message) => ipcRenderer.invoke('git:stash:save', message),
  stashPop: (ref) => ipcRenderer.invoke('git:stash:pop', ref),
  fetch: () => ipcRenderer.invoke('git:fetch'),
  pull: () => ipcRenderer.invoke('git:pull'),
  resolvePull: (resolutions) => ipcRenderer.invoke('git:resolvePull', resolutions),
  abortPull: () => ipcRenderer.invoke('git:abortPull'),
  push: () => ipcRenderer.invoke('git:push'),
  applyHunk: (path, staged, patch) => ipcRenderer.invoke('git:applyHunk', path, staged, patch),
  ignorePaths: (paths) => ipcRenderer.invoke('git:ignore', paths),
  commits: (limit, path) => ipcRenderer.invoke('git:commits', limit, path),
  files: () => ipcRenderer.invoke('git:files'),
  fileCommits: (path, limit) => ipcRenderer.invoke('git:fileCommits', path, limit),
  commitDetail: (hash) => ipcRenderer.invoke('git:commitDetail', hash),
  commitFileDiff: (hash, path) => ipcRenderer.invoke('git:commitFileDiff', hash, path),
  stats: (key?: string) => ipcRenderer.invoke('git:stats', key),
  reveal: (path) => ipcRenderer.invoke('shell:reveal', path),
  openFile: (relPath) => ipcRenderer.invoke('shell:openFile', relPath),
  copyText: (text) => ipcRenderer.invoke('clipboard:write', text),
  winMin: () => ipcRenderer.send('win:min'),
  winMax: () => ipcRenderer.send('win:max'),
  winClose: () => ipcRenderer.send('win:close'),
  isMaximized: () => ipcRenderer.invoke('win:isMaximized'),
  onMaximized: (cb) => {
    ipcRenderer.on('win:maximized', (_e, v: boolean) => cb(v))
  },
  updateState: () => ipcRenderer.invoke('updater:state'),
  onUpdateState: (cb) => {
    ipcRenderer.on('updater:state', (_e, v) => cb(v))
  },
  installUpdate: () => ipcRenderer.send('updater:install'),
  checkUpdate: () => ipcRenderer.send('updater:check')
}

contextBridge.exposeInMainWorld('api', api)