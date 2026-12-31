import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { gitCall } from './gitQueue'
import type {
  ActionResult,
  BlameData,
  BranchCompare,
  BranchInfo,
  CommitDetail,
  CommitSummary,
  DiffResult,
  DirInfo,
  DirItem,
  FileBranchDiff,
  FileResolution,
  GitApi,
  OpenResult,
  PrecommitReport,
  PrecommitStep,
  PullOutcome,
  RecentRepo,
  RemoteBranchInfo,
  RepoStatus,
  StashEntry,
  StatsData,
  TagInfo,
  UpdateCheckResult,
  UpdateState
} from '@shared/types'

async function call<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  if (cmd.startsWith('git_')) return gitCall<T>(cmd, args)
  try {
    return await invoke<T>(cmd, args)
  } catch (e) {
    if (e instanceof Error) throw e
    throw new Error(typeof e === 'string' ? e : JSON.stringify(e))
  }
}

function subscribe<T>(event: string, cb: (payload: T) => void): void {
  void listen<T>(event, (e) => cb(e.payload))
}

export function createTauriApi(): GitApi {
  return {
    startup: () => call('app_startup'),
    listDir: (path) => call<DirInfo>('fs_list_dir', { path }),
    listDrives: () => call<DirItem[]>('fs_drives'),
    openRepo: (path) => call<OpenResult>('repo_open', { path }),
    recentRepos: () => call<RecentRepo[]>('repo_recent'),
    removeRecent: (path) => call<RecentRepo[]>('repo_remove_recent', { path }),
    cloneRepo: (url, dir) => call<OpenResult>('repo_clone', { url, dir }),
    closeRepo: () => call<void>('repo_close'),
    status: () => call<RepoStatus>('git_status'),
    diffFile: (path, staged, untracked) =>
      call<DiffResult>('git_diff', { path, staged, untracked: untracked ?? null }),
    stage: (paths) => call<void>('git_stage', { paths }),
    unstage: (paths) => call<void>('git_unstage', { paths }),
    discard: (paths) => call<void>('git_discard', { paths }),
    discardAll: () => call<ActionResult>('git_discard_all'),
    commit: (title, desc) => call<ActionResult>('git_commit', { title, desc }),
    precommitChecks: (stagedPaths, skipFormat) =>
      call<PrecommitReport>('git_precommit_checks', { stagedPaths, skipFormat }),
    onPrecommitProgress: (cb) => subscribe<PrecommitStep>('git:precommitProgress', cb),
    pendingAction: () => call<PullOutcome>('git_pending_action'),
    finishPending: () => call<ActionResult>('git_finish_pending'),
    abortPending: () => call<ActionResult>('git_abort_pending'),
    branches: () => call<BranchInfo[]>('git_branches'),
    remoteBranches: () => call<RemoteBranchInfo[]>('git_remote_branches'),
    tags: () => call<TagInfo[]>('git_tags'),
    switchBranch: (name) => call<ActionResult>('git_branch_switch', { name }),
    createBranch: (name) => call<ActionResult>('git_branch_create', { name }),
    mergeBranch: (name) => call<PullOutcome>('git_branch_merge', { name }),
    deleteBranch: (name) => call<ActionResult>('git_branch_delete', { name }),
    checkoutRemote: (fullName) => call<ActionResult>('git_branch_checkout_remote', { full: fullName }),
    createTag: (name) => call<ActionResult>('git_tag_create', { name }),
    pushTag: (name) => call<ActionResult>('git_tag_push', { name }),
    stashes: () => call<StashEntry[]>('git_stashes'),
    stashSave: (message) => call<ActionResult>('git_stash_save', { message }),
    stashPop: (ref) => call<PullOutcome>('git_stash_pop', { stashRef: ref }),
    fetch: () => call<ActionResult>('git_fetch'),
    pull: () => call<PullOutcome>('git_pull'),
    resolvePull: (resolutions: FileResolution[]) => call<PullOutcome>('git_resolve_pull', { resolutions }),
    abortPull: () => call<ActionResult>('git_abort_pull'),
    push: () => call<ActionResult>('git_push'),
    applyHunk: (path, staged, patch) => call<ActionResult>('git_apply_hunk', { path, staged, patch }),
    ignorePaths: (paths) => call<ActionResult>('git_ignore', { paths }),
    commits: (limit, path) => call<CommitSummary[]>('git_commits', { limit: limit ?? null, path: path ?? null }),
    files: () => call<string[]>('git_files'),
    fileCommits: (path, limit) => call<CommitSummary[]>('git_file_commits', { path, limit: limit ?? null }),
    commitDetail: (hash) => call<CommitDetail>('git_commit_detail', { hash }),
    commitFileDiff: (hash, path) => call<DiffResult>('git_commit_file_diff', { hash, path }),
    fileAtCommit: (hash, path) => call<DiffResult>('git_file_at_commit', { hash, path }),
    blameFile: (path) => call<BlameData>('git_blame', { path }),
    compareBranches: (base, head) => call<BranchCompare>('git_compare_branches', { base, head }),
    compareFileDiff: (base, head, path, mergeBase) =>
      call<DiffResult>('git_compare_file_diff', { base, head, path, mergeBase: mergeBase ?? null }),
    fileBranchDiff: (branch, path) => call<FileBranchDiff>('git_file_branch_diff', { branch, path }),
    stats: (key) => call<StatsData>('git_stats', { key: key ?? null }),
    reveal: (path) => call<void>('shell_reveal', { path: path ?? null }),
    openFile: (relPath) => call<void>('shell_open_file', { relPath }),
    copyText: (text) => call<void>('clipboard_write', { text }),
    winMin: () => {
      void call<void>('win_min')
    },
    winMax: () => {
      void call<void>('win_max')
    },
    winClose: () => {
      void call<void>('win_close')
    },
    isMaximized: () => call<boolean>('win_is_maximized'),
    onMaximized: (cb) => subscribe<boolean>('win:maximized', cb),
    appVersion: () => call<string>('app_version'),
    updateState: () => call<UpdateState>('updater_state'),
    onUpdateState: (cb) => subscribe<UpdateState>('updater:state', cb),
    onSecondInstance: (cb) => subscribe<string>('app:secondInstance', cb),
    installUpdate: () => {
      void call<void>('updater_install')
    },
    downloadUpdate: () => {
      void call<void>('updater_download')
    },
    checkUpdate: () => call<UpdateCheckResult>('updater_check')
  }
}

export function installTauriWindowBehaviors(): void {
  const dragCommand = (): void => {
    void call<void>('win_start_drag')
  }
  document.addEventListener('mousedown', (e) => {
    if (e.button !== 0 || e.detail > 1) return
    const target = e.target as Element | null
    if (!target) return
    const bar = target.closest('.topbar')
    if (!bar || bar.classList.contains('menu-open')) return
    if (target.closest('button, input, textarea, select, a, [role="button"], [contenteditable="true"]')) return
    e.preventDefault()
    dragCommand()
  })
  document.addEventListener('dblclick', (e) => {
    const target = e.target as Element | null
    if (!target) return
    const bar = target.closest('.topbar')
    if (!bar || bar.classList.contains('menu-open')) return
    if (target.closest('button, input, textarea, select, a, [role="button"], [contenteditable="true"]')) return
    void call<void>('win_max')
  })
  document.addEventListener('contextmenu', (e) => {
    const target = e.target as HTMLElement | null
    if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return
    e.preventDefault()
  })
  window.addEventListener(
    'keydown',
    (e) => {
      const key = e.key.toLowerCase()
      if (key === 'f5' || ((e.ctrlKey || e.metaKey) && (key === 'r' || key === 'p' || key === 'u'))) {
        e.preventDefault()
      }
    },
    true
  )
}