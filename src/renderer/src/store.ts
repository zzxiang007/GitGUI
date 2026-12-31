import { computed, reactive, watch } from 'vue'
import type {
  BranchInfo,
  CommitDetail,
  CommitFile,
  CommitSummary,
  ConfirmRequest,
  ConfirmResult,
  ConflictPayload,
  DiffResult,
  FileEntry,
  FileResolution,
  PrecommitStep,
  RemoteBranchInfo,
  RepoStatus,
  StatsData,
  ViewName,
  UpdateState
} from '@shared/types'
import { translateError } from './errors'
import { cancelLowPriority, runBackground } from './gitQueue'

export interface ToastMsg {
  msg: string
  err?: boolean
  /** 原始报错（翻译后与原文不同时保留，供展开查看） */
  raw?: string
}

export interface FileRow {
  key: string
  path: string
  name: string
  dir: string
  staged: boolean
  untracked: boolean
  file: FileEntry
}

function splitPath(p: string): { name: string; dir: string } {
  const i = p.lastIndexOf('/')
  return i < 0 ? { name: p, dir: '' } : { name: p.slice(i + 1), dir: p.slice(0, i) }
}

export interface CtxMenuState {
  x: number
  y: number
  keys: string[]
}

export const state = reactive({
  booted: false,
  status: null as RepoStatus | null,
  recent: [] as { path: string; name: string; lastOpened: number }[],
  view: 'changes' as ViewName,
  fileFilter: '',
  selectedKeys: [] as string[],
  activeKey: null as string | null,
  anchorKey: null as string | null,
  diffText: '',
  diffBinary: false,
  diffNote: '',
  diffAdditions: 0,
  diffDeletions: 0,
  diffLoading: false,
  diffPending: false,
  diffSeq: 0,
  commits: [] as CommitSummary[],
  commitsLoaded: false,
  commitFilter: '',
  selectedCommit: null as string | null,
  detail: null as CommitDetail | null,
  detailLoading: false,
  detailSeq: 0,
  detailFilter: '',
  detailFile: null as string | null,
  detailDiffText: '',
  detailDiffBinary: false,
  detailDiffNote: '',
  detailDiffAdditions: 0,
  detailDiffDeletions: 0,
  detailDiffLoading: false,
  detailDiffPending: false,
  detailDiffSeq: 0,
  branches: [] as BranchInfo[],
  branchMenu: false,
  repoMenu: false,
  moreMenu: false,
  diffMode: (localStorage.getItem('gitgui.diffMode') === 'split' ? 'split' : 'inline') as 'inline' | 'split',
  theme: (localStorage.getItem('gitgui.theme') === 'dark' ? 'dark' : 'light') as 'light' | 'dark',
  commitTitle: '',
  commitScope: '',
  commitDesc: '',
  commitType: 'feat',
  commitTypeMenu: false,
  busy: false,
  syncAction: '' as '' | 'fetch' | 'pull' | 'push',
  stats: null as StatsData | null,
  statsOpen: false,
  statsLoading: false,
  statsError: '',
  toast: null as ToastMsg | null,
  cloneModal: false,
  cloneDir: '',
  folderPickerTarget: null as null | 'open' | 'clone',
  pickerStart: '',
  conflictPayload: null as ConflictPayload | null,
  conflictBusy: false,
  ctxMenu: null as CtxMenuState | null,
  fileCtxMenu: null as { x: number; y: number; path: string } | null,
  fileCompare: null as { path: string } | null,
  maximized: false,
  update: { status: 'idle', version: '', percent: 0 } as UpdateState,
  skippedUpdateVersion: localStorage.getItem('gitgui.skipUpdateVersion') || '',
  confirmReq: null as ConfirmRequest | null,
  refsTab: 'local' as 'local' | 'remote',
  remoteBranches: [] as RemoteBranchInfo[],
  compare: null as { base: string; head: string } | null,
  explorerStart: '' as '' | 'blame',
  historyPath: null as string | null,
  explorerPath: null as string | null,
  fsRev: 0,
  hunkBusy: false,
  commitPhase: '' as '' | 'pull' | 'checks' | 'commit',
  precommitSteps: [] as PrecommitStep[],
  precommitExpanded: false,
  precommitNotice: '',
  precommitResumePaths: [] as string[],
  aboutOpen: false,
  shortcutsOpen: false
})

/** 任意覆盖层打开时，列表视图不应再响应全局导航快捷键 */
export function isModalOpen(): boolean {
  return !!(
    state.confirmReq ||
    state.compare ||
    state.fileCompare ||
    state.statsOpen ||
    state.conflictPayload ||
    state.cloneModal ||
    state.folderPickerTarget ||
    state.aboutOpen ||
    state.shortcutsOpen
  )
}

/** 将主题写入根节点，CSS 变量与原生控件配色随 data-theme 切换 */
export function applyTheme(theme: 'light' | 'dark' = state.theme): void {
  document.documentElement.dataset.theme = theme
}

/** 切换并持久化外观主题 */
export function setTheme(theme: 'light' | 'dark'): void {
  state.theme = theme
  localStorage.setItem('gitgui.theme', theme)
  applyTheme(theme)
}

let confirmResolve: ((r: ConfirmResult | null) => void) | null = null

/** 自定义确认 / 输入弹窗，返回用户点击的动作与输入值 */
export function askConfirm(req: ConfirmRequest): Promise<ConfirmResult | null> {
  if (confirmResolve) {
    const prev = confirmResolve
    confirmResolve = null
    prev(null)
  }
  state.ctxMenu = null
  state.branchMenu = false
  state.repoMenu = false
  state.moreMenu = false
  state.confirmReq = req
  return new Promise<ConfirmResult | null>((resolve) => {
    confirmResolve = resolve
  })
}

export function answerConfirm(key: string | null, value?: string): void {
  const r = confirmResolve
  confirmResolve = null
  state.confirmReq = null
  if (r) r(key ? { key, value } : null)
}

let toastTimer: number | undefined
let toastLeft = 0
let toastSince = 0
let toastPinned = false
let toastHovered = false
let errorToastSeq = 0

function armToast(ms: number): void {
  if (toastTimer) window.clearTimeout(toastTimer)
  toastLeft = ms
  toastSince = Date.now()
  toastTimer = window.setTimeout(() => {
    toastTimer = undefined
    state.toast = null
  }, ms)
}

function holdToast(): void {
  if (!toastTimer) return
  window.clearTimeout(toastTimer)
  toastTimer = undefined
  toastLeft = Math.max(0, toastLeft - (Date.now() - toastSince))
}

function releaseToast(): void {
  if (!state.toast || toastPinned || toastHovered || toastTimer) return
  if (toastLeft <= 0) state.toast = null
  else armToast(toastLeft)
}

export function toast(msg: string, err = false): void {
  if (err) errorToastSeq++
  const friendly = err ? translateError(msg) : msg
  state.toast = { msg: friendly, err, raw: err && friendly !== msg ? msg : undefined }
  toastPinned = false
  toastHovered = false
  armToast(err ? 8000 : 2400)
}

/** 展开错误原文时保持提示不自动消失 */
export function pinToast(): void {
  toastPinned = true
  holdToast()
}

export function pauseToast(): void {
  toastHovered = true
  holdToast()
}

export function resumeToast(): void {
  toastHovered = false
  releaseToast()
}

export function dismissToast(): void {
  if (toastTimer) window.clearTimeout(toastTimer)
  toastTimer = undefined
  state.toast = null
}

export function errText(e: unknown): string {
  const m = String((e as { message?: string } | null)?.message ?? e ?? '未知错误')
  const i = m.lastIndexOf('Error: ')
  return i >= 0 ? m.slice(i + 7) : m
}

export function relativeTime(input: number | string): string {
  const t = typeof input === 'number' ? input : new Date(input).getTime()
  const diff = Date.now() - t
  if (diff < 60_000) return '刚刚'
  const m = Math.floor(diff / 60_000)
  if (m < 60) return `${m} 分钟前`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h} 小时前`
  const d = Math.floor(h / 24)
  if (d < 30) return `${d} 天前`
  const dt = new Date(t)
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`
}

export const totalChanges = computed(() => {
  const s = state.status
  return s ? s.staged.length + s.unstaged.length : 0
})

export const visibleStaged = computed<FileRow[]>(() => {
  const s = state.status
  if (!s) return []
  const q = state.fileFilter.trim().toLowerCase()
  return s.staged
    .filter((f) => !q || f.path.toLowerCase().includes(q))
    .map((f) => {
      const sp = splitPath(f.path)
      return { key: 's:' + f.path, path: f.path, name: sp.name, dir: sp.dir, staged: true, untracked: false, file: f }
    })
})

export const visibleUnstaged = computed<FileRow[]>(() => {
  const s = state.status
  if (!s) return []
  const q = state.fileFilter.trim().toLowerCase()
  return s.unstaged
    .filter((f) => !q || f.path.toLowerCase().includes(q))
    .map((f) => {
      const sp = splitPath(f.path)
      return { key: 'u:' + f.path, path: f.path, name: sp.name, dir: sp.dir, staged: false, untracked: f.status === '?', file: f }
    })
})

export const visibleRows = computed<FileRow[]>(() => [...visibleStaged.value, ...visibleUnstaged.value])

export const selectedSet = computed(() => new Set(state.selectedKeys))

export const selectedRows = computed<FileRow[]>(() => {
  if (!state.selectedKeys.length) return []
  const set = new Set(state.selectedKeys)
  return visibleRows.value.filter((r) => set.has(r.key))
})

export const activeRow = computed<FileRow | null>(() => {
  if (!state.activeKey) return null
  return visibleRows.value.find((r) => r.key === state.activeKey) ?? null
})

/** 提交被阻断的原因；为空表示当前允许提交 */
export const commitBlockReason = computed(() => {
  const s = state.status
  if (!s) return ''
  if (s.detached) return '当前处于游离 HEAD，请先切换到分支'
  if (s.pending || state.conflictPayload) return '请先处理当前合并或冲突'
  if (state.busy) {
    if (state.commitPhase === 'pull') return '正在拉取远程更新'
    if (state.commitPhase === 'checks') return '正在执行提交前检查'
    if (state.commitPhase === 'commit') return '正在提交'
    return '正在处理'
  }
  if (!s.staged.length) return '请先勾选文件并暂存'
  if (!state.commitTitle.trim()) return '请填写提交说明'
  return ''
})

export const canCommit = computed(() => !!state.status && !commitBlockReason.value)

export const visibleCommits = computed<CommitSummary[]>(() => {
  const q = state.commitFilter.trim().toLowerCase()
  if (!q) return state.commits
  return state.commits.filter(
    (c) =>
      c.subject.toLowerCase().includes(q) ||
      c.author.toLowerCase().includes(q) ||
      c.shortHash.toLowerCase().startsWith(q) ||
      c.hash.startsWith(q) ||
      c.refs.some((r) => r.name.toLowerCase().includes(q))
  )
})

export const visibleDetailFiles = computed<CommitFile[]>(() => {
  const files = state.detail?.files ?? []
  const q = state.detailFilter.trim().toLowerCase()
  return !q ? files : files.filter((f) => f.path.toLowerCase().includes(q))
})

export const activeDetailFile = computed<CommitFile | null>(() => {
  const files = state.detail?.files ?? []
  return files.find((f) => f.path === state.detailFile) ?? null
})

export const pendingUnmergedCount = computed(() => {
  const s = state.status
  if (!s) return 0
  return s.unstaged.filter((f) => f.status === 'U').length + s.staged.filter((f) => f.status === 'U').length
})

function normalizeChangesSelection(): void {
  const rows = visibleRows.value
  if (!rows.length) {
    state.selectedKeys = []
    state.activeKey = null
    state.anchorKey = null
    return
  }
  const keys = new Set(rows.map((r) => r.key))
  state.selectedKeys = state.selectedKeys.filter((k) => keys.has(k))
  if (!state.selectedKeys.length) state.selectedKeys = [rows[0].key]
  if (!state.activeKey || !keys.has(state.activeKey)) state.activeKey = state.selectedKeys[0]
  if (!state.anchorKey || !keys.has(state.anchorKey)) state.anchorKey = state.activeKey
}

watch(
  () => state.fileFilter,
  () => {
    if (!state.status) return
    const before = state.activeKey
    normalizeChangesSelection()
    if (state.activeKey !== before) void loadDiff()
  }
)

let precommitListenerBound = false

function bindPrecommitProgress(): void {
  if (precommitListenerBound) return
  precommitListenerBound = true
  window.api.onPrecommitProgress((step) => {
    if (!state.busy || state.commitPhase !== 'checks') return
    const i = state.precommitSteps.findIndex((s) => s.id === step.id && s.id !== 'pull')
    if (i >= 0) state.precommitSteps.splice(i, 1, step)
    else state.precommitSteps.push(step)
  })
}

export function installUpdate(): void {
  window.api.installUpdate()
}

export function shouldShowUpdatePrompt(): boolean {
  const u = state.update
  return u.status === 'available' && !!u.version && state.skippedUpdateVersion !== u.version
}

/** 点击更新提示后弹出确认框：跳过仅隐藏提示，立即更新才下载安装包 */
export function promptUpdate(): void {
  const u = state.update
  if (u.status !== 'available' || !u.version) return
  const version = u.version
  void askConfirm({
    title: '发现新版本',
    message: `GitGUI v${version} 已发布，是否立即更新？`,
    detail: '点击「立即更新」后开始下载安装包；跳过将不再自动提示此版本。',
    actions: [
      { key: 'skip', text: '跳过', style: 'ghost' },
      { key: 'update', text: '立即更新', style: 'primary' }
    ]
  }).then((r) => {
    if (r?.key === 'update') {
      window.api.downloadUpdate()
    } else if (r?.key === 'skip') {
      state.skippedUpdateVersion = version
      localStorage.setItem('gitgui.skipUpdateVersion', version)
    }
  })
}

export async function checkUpdate(): Promise<void> {
  toast('正在检查更新')
  try {
    const res = await window.api.checkUpdate()
    if (res.status === 'latest') toast('已是最新版本')
    else if (res.status === 'available') toast(`发现新版本 v${res.version}`)
    else if (res.status === 'downloading') toast(`正在下载 v${res.version}`)
    else if (res.status === 'ready') toast(`v${res.version} 已下载，重启后生效`)
    else toast(`检查更新失败：${res.message || '请检查网络'}`, true)
  } catch (e) {
    toast(`检查更新失败：${(e as Error)?.message ?? e}`, true)
  }
}

export async function boot(): Promise<void> {
  try {
    bindPrecommitProgress()
    const data = await window.api.startup()
    state.recent = data.recent
    const startupView: ViewName =
      data.view === 'history' ? 'history' : data.view === 'explorer' ? 'explorer' : 'changes'
    state.view = startupView
    if (data.status) await applyOpen(data.status, false)
    if (data.view === 'stats') {
      state.statsOpen = true
      if (data.status) void loadStats()
    }
    if (data.open === 'branch') {
      state.branchMenu = true
      await Promise.all([loadBranches(), loadRemoteRefs()])
    } else if (data.open === 'compare') {
      await Promise.all([loadBranches(), loadRemoteRefs()])
      const cur = state.status?.branch ?? ''
      const head = state.branches.find((b) => !b.current)?.name ?? state.remoteBranches[0]?.fullName ?? ''
      if (head) openCompare(head)
      else state.compare = { base: cur, head: cur }
    } else if (data.open === 'blame') {
      state.view = 'explorer'
      state.explorerStart = 'blame'
    } else if (data.open === 'type') {
      state.commitTypeMenu = true
    } else if (data.open === 'more') {
      state.moreMenu = true
    } else if (data.open === 'repo') {
      state.repoMenu = true
    } else if (data.open === 'open') {
      state.pickerStart = data.dir || ''
      state.folderPickerTarget = 'open'
    } else if (data.open === 'conflict') {
      state.conflictPayload = DEMO_CONFLICT
    } else if (data.open === 'confirm') {
      state.confirmReq = {
        title: '切换到 release/1.0',
        message: '当前有未提交的改动，切换前需要先放弃这些改动。',
        detail: '放弃后将永久删除所有未提交改动与未跟踪文件，无法恢复。',
        actions: [
          { key: 'cancel', text: '取消', style: 'ghost' },
          { key: 'discard', text: '放弃改动并切换', style: 'danger' }
        ]
      }
    }
    if (data.status) {
      if (state.view === 'history') await loadCommits()
      if (data.tab === 'remote') state.refsTab = 'remote'
    }
  } catch (e) {
    toast(errText(e), true)
  } finally {
    state.booted = true
  }
}

export async function applyOpen(status: RepoStatus, resetView = true): Promise<void> {
  state.status = status
  if (resetView) state.view = 'changes'
  state.fileFilter = ''
  state.selectedKeys = []
  state.activeKey = null
  state.anchorKey = null
  state.diffSeq++
  clearWorkDiff()
  state.diffText = ''
  state.diffBinary = false
  state.diffNote = ''
  state.diffAdditions = 0
  state.diffDeletions = 0
  state.diffLoading = false
  state.commits = []
  state.commitsLoaded = false
  state.commitFilter = ''
  state.selectedCommit = null
  state.detail = null
  state.detailFilter = ''
  state.detailFile = null
  state.detailDiffSeq++
  state.detailDiffText = ''
  state.detailDiffBinary = false
  state.detailDiffNote = ''
  state.detailDiffAdditions = 0
  state.detailDiffDeletions = 0
  state.detailDiffLoading = false
  detailCache.clear()
  detailDiffCache.clear()
  resetStatsState()
  state.commitTitle = ''
  state.commitScope = ''
  state.commitDesc = ''
  state.commitType = 'feat'
  state.commitTypeMenu = false
  state.commitPhase = ''
  state.precommitSteps = []
  state.precommitExpanded = false
  state.precommitNotice = ''
  state.precommitResumePaths = []
  state.historyPath = null
  state.explorerPath = null
  state.refsTab = 'local'
  state.remoteBranches = []
  state.compare = null
  state.fileCompare = null
  state.fileCtxMenu = null
  state.statsOpen = false
  if (confirmResolve) {
    const r = confirmResolve
    confirmResolve = null
    r(null)
  }
  state.confirmReq = null
  state.ctxMenu = null
  state.branchMenu = false
  state.repoMenu = false
  state.moreMenu = false
  normalizeChangesSelection()
  await loadDiff()
}

export async function refresh(): Promise<void> {
  if (!state.status) return
  try {
    statusGen++
    const st = await window.api.status()
    if (statusEqual(state.status, st)) {
      normalizeChangesSelection()
      return
    }
    state.status = st
    clearWorkDiff()
    normalizeChangesSelection()
    await loadDiff()
  } catch (e) {
    toast(errText(e), true)
  }
}

/** 手动刷新（F5）：只重新扫描本地状态与当前已加载列表，不联网；远端同步交给抓取 */
export async function manualRefresh(): Promise<void> {
  if (!state.status) return
  await refresh()
  state.commitsLoaded = false
  if (state.view === 'history') await loadCommits()
  if (state.statsOpen) await loadStats()
  toast('已刷新')
}

let diffBusy = false
let diffAgain = false
let diffWaiters: (() => void)[] = []
let diffSlowTimer: number | undefined

function clearSlowTimer(which: 'diff'): void {
  if (which === 'diff' && diffSlowTimer !== undefined) {
    window.clearTimeout(diffSlowTimer)
    diffSlowTimer = undefined
  }
}

const workDiffCache = new Map<string, DiffResult>()
let workDiffGen = 0
let diffPrefetchTimer: number | undefined
let workDiffInflight = new Map<string, { gen: number; promise: Promise<DiffResult>; background: boolean }>()
let scrolling = false
let scrollQuietTimer: number | undefined

export function isScrolling(): boolean {
  return scrolling
}

/** 滚轮滚动期间暂停悬停预取并取消后台队列，停止约 110ms 后恢复 */
export function noteUserScroll(): void {
  scrolling = true
  cancelLowPriority()
  if (scrollQuietTimer !== undefined) window.clearTimeout(scrollQuietTimer)
  scrollQuietTimer = window.setTimeout(() => {
    scrollQuietTimer = undefined
    scrolling = false
  }, 110)
}

/** 同一文件同一代次的 diff 请求只发一次；前台点击可越过排队中的后台预取 */
function fetchWorkDiff(row: FileRow, background = false): Promise<DiffResult> {
  const key = diffKey(row)
  const hit = workDiffInflight.get(key)
  if (hit && hit.gen === workDiffGen && (hit.background || !background)) return hit.promise
  const gen = workDiffGen
  const request = (): Promise<DiffResult> => window.api.diffFile(row.path, row.staged, row.untracked)
  const promise = background ? runBackground(request) : request()
  workDiffInflight.set(key, { gen, promise, background })
  promise
    .catch(() => {})
    .finally(() => {
      const cur = workDiffInflight.get(key)
      if (cur && cur.promise === promise) workDiffInflight.delete(key)
    })
  return promise
}

function clearWorkDiff(): void {
  workDiffGen++
  workDiffCache.clear()
  workDiffInflight = new Map()
}

/** 只让被暂存/取消暂存的文件缓存失效，其他文件的 diff 继续复用 */
function invalidateWorkDiff(paths?: string[]): void {
  workDiffGen++
  if (!paths) {
    workDiffCache.clear()
    workDiffInflight = new Map()
    return
  }
  for (const p of paths) {
    workDiffCache.delete('s:' + p)
    workDiffCache.delete('u:' + p)
    workDiffInflight.delete('s:' + p)
    workDiffInflight.delete('u:' + p)
  }
}

function diffKey(row: FileRow): string {
  return (row.staged ? 's:' : 'u:') + row.path
}

function cachePut<T>(map: Map<string, T>, key: string, value: T, limit: number): void {
  map.delete(key)
  map.set(key, value)
  if (map.size > limit) {
    const oldest = map.keys().next().value
    if (oldest !== undefined) map.delete(oldest)
  }
}

export function cancelPrefetch(): void {
  if (diffPrefetchTimer !== undefined) {
    window.clearTimeout(diffPrefetchTimer)
    diffPrefetchTimer = undefined
  }
  cancelLowPriority()
}

export function prefetchDiff(row: FileRow): void {
  if (!state.status || state.busy || state.conflictPayload) return
  const key = diffKey(row)
  if (workDiffCache.has(key)) return
  cancelPrefetch()
  diffPrefetchTimer = window.setTimeout(() => {
    diffPrefetchTimer = undefined
    if (state.busy || !state.status) return
    if (isScrolling()) {
      prefetchDiff(row)
      return
    }
    if (workDiffCache.has(key)) return
    const gen = workDiffGen
    fetchWorkDiff(row, true)
      .then((res) => {
        if (gen === workDiffGen) cachePut(workDiffCache, key, res, 80)
      })
      .catch(() => {})
  }, 110)
}

let commitPrefetchTimer: number | undefined
let commitPrefetchHash: string | null = null
const commitPrefetching = new Set<string>()

export function cancelCommitPrefetch(): void {
  if (commitPrefetchTimer !== undefined) {
    window.clearTimeout(commitPrefetchTimer)
    commitPrefetchTimer = undefined
  }
  commitPrefetchHash = null
  cancelLowPriority()
}

/** 悬停或键盘移动时预热某条提交的详情与首个文件 diff，点击/方向键切换时直接命中缓存 */
export function prefetchCommit(hash: string): void {
  if (!state.status || state.busy || !hash || hash === state.selectedCommit) return
  const cachedDetail = detailCache.get(hash)
  if (cachedDetail && detailDiffCache.has(hash + ':' + (cachedDetail.files[0]?.path ?? ''))) return
  if (commitPrefetchHash === hash || commitPrefetching.has(hash)) return
  cancelCommitPrefetch()
  commitPrefetchHash = hash
  commitPrefetchTimer = window.setTimeout(() => {
    commitPrefetchTimer = undefined
    commitPrefetchHash = null
    if (state.busy || commitPrefetching.has(hash)) return
    if (isScrolling()) {
      prefetchCommit(hash)
      return
    }
    commitPrefetching.add(hash)
    fetchDetail(hash, true)
      .then((d) => {
        cachePut(detailCache, d.hash, d, 200)
        const first = d.files[0]?.path
        if (!first) return
        const key = d.hash + ':' + first
        if (detailDiffCache.has(key)) return
        return fetchDetailDiff(d.hash, first, true).then((res) => cachePut(detailDiffCache, key, res, 120))
      })
      .catch(() => {})
      .finally(() => {
        commitPrefetching.delete(hash)
      })
  }, 120)
}

export function loadDiff(): Promise<void> {
  cancelPrefetch()
  state.diffSeq++
  const row = activeRow.value
  if (row) {
    const hit = workDiffCache.get(diffKey(row))
    if (hit) {
      clearSlowTimer('diff')
      state.diffText = hit.text
      state.diffBinary = hit.binary
      state.diffNote = hit.note ?? ''
      state.diffAdditions = hit.additions
      state.diffDeletions = hit.deletions
      state.diffLoading = false
      state.diffPending = false
      return Promise.resolve()
    }
  }
  return new Promise<void>((resolve) => {
    diffWaiters.push(resolve)
    if (diffBusy) {
      diffAgain = true
      return
    }
    void drainDiff()
  })
}

async function drainDiff(): Promise<void> {
  diffBusy = true
  try {
    while (true) {
      diffAgain = false
      const seq = state.diffSeq
      const row = activeRow.value
      const waiters = diffWaiters
      diffWaiters = []
      clearSlowTimer('diff')
      if (seq === state.diffSeq) state.diffLoading = false
      try {
        if (!row) {
          state.diffText = ''
          state.diffBinary = false
          state.diffNote = ''
          state.diffAdditions = 0
          state.diffDeletions = 0
          state.diffLoading = false
          state.diffPending = false
        } else {
          const key = diffKey(row)
          const hit = workDiffCache.get(key)
          if (hit) {
            if (seq === state.diffSeq) {
              state.diffText = hit.text
              state.diffBinary = hit.binary
              state.diffNote = hit.note ?? ''
              state.diffAdditions = hit.additions
              state.diffDeletions = hit.deletions
              state.diffLoading = false
              state.diffPending = false
            }
          } else {
            const gen = workDiffGen
            if (seq === state.diffSeq) state.diffPending = true
            diffSlowTimer = window.setTimeout(() => {
              diffSlowTimer = undefined
              if (seq === state.diffSeq) state.diffLoading = true
            }, 120)
            const res = await fetchWorkDiff(row)
            if (gen === workDiffGen) cachePut(workDiffCache, key, res, 80)
            clearSlowTimer('diff')
            if (seq === state.diffSeq) {
              state.diffText = res.text
              state.diffBinary = res.binary
              state.diffNote = res.note ?? ''
              state.diffAdditions = res.additions
              state.diffDeletions = res.deletions
              state.diffLoading = false
              state.diffPending = false
            }
          }
        }
      } catch (e) {
        clearSlowTimer('diff')
        if (seq === state.diffSeq) {
          state.diffText = ''
          state.diffBinary = false
          state.diffNote = ''
          state.diffAdditions = 0
          state.diffDeletions = 0
          state.diffLoading = false
          state.diffPending = false
          toast(errText(e), true)
        }
      } finally {
        for (const w of waiters) w()
      }
      if (!diffAgain) break
    }
  } finally {
    diffBusy = false
  }
}

export function activateRow(key: string, ev?: MouseEvent): void {
  const rows = visibleRows.value
  const row = rows.find((r) => r.key === key)
  if (!row) return
  state.ctxMenu = null
  if (ev?.shiftKey && state.anchorKey) {
    const i0 = rows.findIndex((r) => r.key === state.anchorKey)
    const i1 = rows.findIndex((r) => r.key === key)
    if (i0 >= 0 && i1 >= 0) {
      const [a, b] = i0 <= i1 ? [i0, i1] : [i1, i0]
      const range = rows.slice(a, b + 1).map((r) => r.key)
      state.selectedKeys = Array.from(new Set([...state.selectedKeys, ...range]))
      const changed = state.activeKey !== key
      state.activeKey = key
      if (changed) void loadDiff()
      return
    }
  }
  if (ev && (ev.ctrlKey || ev.metaKey)) {
    if (state.selectedKeys.includes(key)) {
      state.selectedKeys = state.selectedKeys.filter((k) => k !== key)
      if (!state.selectedKeys.length) {
        state.selectedKeys = [key]
        state.anchorKey = key
      } else if (state.activeKey === key) {
        state.activeKey = state.selectedKeys[state.selectedKeys.length - 1]
        void loadDiff()
      }
      return
    }
    state.selectedKeys = [...state.selectedKeys, key]
    state.activeKey = key
    state.anchorKey = key
    void loadDiff()
    return
  }
  if (state.activeKey === key && state.selectedKeys.length === 1 && state.selectedKeys[0] === key) return
  state.selectedKeys = [key]
  state.activeKey = key
  state.anchorKey = key
  void loadDiff()
}

export function moveActive(delta: number): void {
  const rows = visibleRows.value
  if (!rows.length) return
  const idx = rows.findIndex((r) => r.key === state.activeKey)
  const j = idx < 0 ? 0 : Math.min(rows.length - 1, Math.max(0, idx + Math.round(delta)))
  const row = rows[j]
  state.ctxMenu = null
  if (row.key === state.activeKey && state.selectedKeys.length === 1 && state.selectedKeys[0] === row.key) return
  state.selectedKeys = [row.key]
  state.activeKey = row.key
  state.anchorKey = row.key
  void loadDiff()
}

let opChain: Promise<void> = Promise.resolve()
let pendingOps = 0
let statusGen = 0

function sortFiles(list: FileEntry[]): FileEntry[] {
  return list.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
}

function optimisticMove(paths: string[], toStaged: boolean): void {
  const st = state.status
  if (!st || !paths.length) return
  const set = new Set(paths)
  if (toStaged) {
    const moving: FileEntry[] = []
    const rest: FileEntry[] = []
    for (const f of st.unstaged) {
      if (set.has(f.path)) moving.push(f)
      else rest.push(f)
    }
    if (!moving.length) return
    const byPath = new Map(st.staged.map((f) => [f.path, f]))
    for (const f of moving) byPath.set(f.path, { ...f, status: f.status === '?' ? 'A' : f.status })
    st.unstaged = rest
    st.staged = sortFiles([...byPath.values()])
  } else {
    const moving: FileEntry[] = []
    const rest: FileEntry[] = []
    for (const f of st.staged) {
      if (set.has(f.path)) moving.push(f)
      else rest.push(f)
    }
    if (!moving.length) return
    const byPath = new Map(st.unstaged.map((f) => [f.path, f]))
    for (const f of moving) byPath.set(f.path, { ...f, status: f.status === 'A' ? '?' : f.status })
    st.staged = rest
    st.unstaged = sortFiles([...byPath.values()])
  }
}

async function syncStatus(): Promise<void> {
  if (!state.status || pendingOps > 0) return
  const gen = statusGen
  try {
    const st = await window.api.status()
    if (!state.status || pendingOps > 0 || gen !== statusGen) return
    if (statusEqual(state.status, st)) {
      normalizeChangesSelection()
      return
    }
    state.status = st
    clearWorkDiff()
    normalizeChangesSelection()
    void loadDiff()
  } catch (e) {
    toast(errText(e), true)
  }
}

function enqueue(op: () => Promise<void>): Promise<void> {
  pendingOps++
  const run = async (): Promise<void> => {
    try {
      await op()
    } finally {
      pendingOps--
      if (pendingOps === 0) void syncStatus()
    }
  }
  opChain = opChain.then(run, run)
  return opChain
}

async function mutateWithCursor(apply: () => void, run: () => Promise<void>, changedPaths?: string[]): Promise<void> {
  if (!state.status) return
  statusGen++
  const rows = visibleRows.value
  const idx = Math.max(0, rows.findIndex((r) => r.key === state.activeKey))
  apply()
  const next = visibleRows.value
  if (next.length) {
    const pick = next[Math.min(idx, next.length - 1)]
    state.selectedKeys = [pick.key]
    state.activeKey = pick.key
    state.anchorKey = pick.key
  } else {
    state.selectedKeys = []
    state.activeKey = null
    state.anchorKey = null
  }
  invalidateWorkDiff(changedPaths)
  void loadDiff()
  try {
    await run()
  } catch (e) {
    statusGen++
    toast(errText(e), true)
  }
}

export function toggleStageKey(key: string): Promise<void> {
  return enqueue(async () => {
    const row = visibleRows.value.find((r) => r.key === key)
    if (!row) return
    const staged = row.staged
    await mutateWithCursor(
      () => optimisticMove([row.path], !staged),
      () => (staged ? window.api.unstage([row.path]) : window.api.stage([row.path])),
      [row.path]
    )
  })
}

export function toggleStageSelection(): Promise<void> {
  return enqueue(async () => {
    const rows = selectedRows.value
    if (!rows.length) return
    const staged = rows.filter((r) => r.staged).map((r) => r.path)
    const unstaged = rows.filter((r) => !r.staged).map((r) => r.path)
    await mutateWithCursor(
      () => {
        if (staged.length) optimisticMove(staged, false)
        if (unstaged.length) optimisticMove(unstaged, true)
      },
      async () => {
        if (staged.length) await window.api.unstage(staged)
        if (unstaged.length) await window.api.stage(unstaged)
      },
      [...staged, ...unstaged]
    )
  })
}

export function stageAll(): Promise<void> {
  return enqueue(async () => {
    const st = state.status
    if (!st || !st.unstaged.length) return
    const paths = st.unstaged.map((f) => f.path)
    await mutateWithCursor(
      () => optimisticMove(paths, true),
      () => window.api.stage(paths),
      paths
    )
  })
}

export function unstageAll(): Promise<void> {
  return enqueue(async () => {
    const st = state.status
    if (!st || !st.staged.length) return
    const paths = st.staged.map((f) => f.path)
    await mutateWithCursor(
      () => optimisticMove(paths, false),
      () => window.api.unstage(paths),
      paths
    )
  })
}

export function stagePaths(paths: string[]): Promise<void> {
  if (!paths.length) return Promise.resolve()
  state.ctxMenu = null
  return enqueue(() =>
    mutateWithCursor(
      () => optimisticMove(paths, true),
      () => window.api.stage(paths),
      paths
    )
  )
}

export function unstagePaths(paths: string[]): Promise<void> {
  if (!paths.length) return Promise.resolve()
  state.ctxMenu = null
  return enqueue(() =>
    mutateWithCursor(
      () => optimisticMove(paths, false),
      () => window.api.unstage(paths),
      paths
    )
  )
}

/** 丢弃未暂存的改动：先确认，再恢复工作区文件或删除未跟踪文件 */
export async function discardChanges(paths: string[]): Promise<void> {
  state.ctxMenu = null
  if (state.busy) return
  const unique = [...new Set(paths)]
  if (!unique.length) return
  const st = state.status
  if (st && (st.pending || state.conflictPayload)) {
    toast('请先处理当前合并或冲突，再丢弃改动', true)
    return
  }
  const untracked = new Set((st?.unstaged ?? []).filter((f) => f.status === '?').map((f) => f.path))
  const untrackedCount = unique.filter((p) => untracked.has(p)).length
  const listText =
    unique.length === 1
      ? unique[0]
      : `${unique.slice(0, 4).join('、')}${unique.length > 4 ? ` 等 ${unique.length} 个文件` : ''}`
  const ans = await askConfirm({
    title: unique.length === 1 ? '丢弃更改' : `丢弃 ${unique.length} 个文件的更改`,
    message: `未暂存的改动将被永久丢弃，无法恢复。${untrackedCount ? `其中 ${untrackedCount} 个未跟踪文件会被直接删除。` : ''}`,
    detail: listText,
    actions: [
      { key: 'cancel', text: '取消', style: 'ghost' },
      { key: 'discard', text: '丢弃更改', style: 'danger' }
    ]
  })
  if (!ans || ans.key !== 'discard' || state.busy) return
  state.busy = true
  try {
    await window.api.discard(unique)
    state.fsRev++
    await afterHeadChange()
    toast(unique.length === 1 ? `已丢弃 ${unique[0]} 的更改` : `已丢弃 ${unique.length} 个文件的更改`)
  } catch (e) {
    toast(errText(e), true)
    await refresh()
  } finally {
    state.busy = false
  }
}

/** 组合最终提交标题：类型前缀 + 可选模块 + 提交说明（如 feat(diff): 说明） */
export function commitMessageTitle(): string {
  const title = state.commitTitle.trim()
  const scope = state.commitScope.trim().replace(/[()]/g, '')
  if (!state.commitType) return title
  return `${state.commitType}${scope ? `(${scope})` : ''}: ${title}`
}

export function setCommitType(code: string): void {
  state.commitType = code
  state.commitTypeMenu = false
}

function upsertPullStep(status: PrecommitStep['status'], output?: string): void {
  const step: PrecommitStep = { id: 'pull', label: '拉取', status, ...(output ? { output } : {}) }
  const i = state.precommitSteps.findIndex((s) => s.id === 'pull')
  if (i >= 0) state.precommitSteps.splice(i, 1, step)
  else state.precommitSteps.unshift(step)
}

async function restorePrecommitStaged(paths: string[], prefix: string): Promise<void> {
  state.precommitResumePaths = []
  if (!paths.length || !state.status) return
  try {
    const available = new Set([...state.status.staged, ...state.status.unstaged].map((f) => f.path))
    const toStage = paths.filter((p) => available.has(p))
    if (toStage.length) {
      await window.api.stage(toStage)
      await refresh()
    }
    const missing = paths.filter((p) => !(state.status?.staged ?? []).some((f) => f.path === p))
    state.precommitSteps = []
    state.precommitNotice = missing.length
      ? `${prefix}，但部分暂存文件未恢复：${missing[0]}${missing.length > 1 ? ` 等 ${missing.length} 个` : ''}`
      : `${prefix}，暂存文件已恢复，请重新点击提交`
    toast(state.precommitNotice, missing.length > 0)
  } catch (e) {
    state.precommitNotice = `${prefix}，但恢复暂存文件失败：${errText(e)}`
    toast(state.precommitNotice, true)
  }
}

/** 提交前依次校验文件与说明 → 拉取远程 → 格式化/代码检查 → 提交，任一步失败都中止提交 */
export async function doCommit(): Promise<void> {
  const s = state.status
  if (!s || state.busy) return
  if (s.detached) {
    toast('当前处于游离 HEAD，请先切换到分支再提交', true)
    return
  }
  if (s.pending || state.conflictPayload) {
    toast('请先处理当前合并或冲突，再提交', true)
    return
  }
  if (!s.staged.length) {
    toast('请先勾选文件并暂存，再提交', true)
    return
  }
  if (!state.commitTitle.trim()) {
    toast('请填写提交说明', true)
    return
  }
  const title = commitMessageTitle()
  const stagedPaths = s.staged.map((f) => f.path)
  state.busy = true
  state.precommitSteps = []
  state.precommitExpanded = false
  state.precommitNotice = ''
  try {
    // 1. 提交前必须拉取：已关联远端的分支自动拉取，冲突或失败即中止提交
    if (s.upstream && !s.unborn) {
      state.commitPhase = 'pull'
      upsertPullStep('running')
      const pr = await window.api.pull()
      if (pr.needsResolve) {
        upsertPullStep('fail', '拉取出现冲突，请先解决')
        state.precommitResumePaths = stagedPaths
        state.conflictPayload = pr.needsResolve
        state.precommitNotice = '远端有新提交，请先解决拉取冲突，再重新提交'
        return
      }
      if (!pr.ok) {
        const msg = pr.error || '请检查网络后重试'
        upsertPullStep('fail', msg)
        state.precommitNotice = `拉取失败，已中止提交：${msg}`
        toast(`提交前拉取失败：${msg}`, true)
        return
      }
      if (pr.warning) {
        upsertPullStep('fail', pr.warning)
        state.precommitNotice = pr.warning
        toast(pr.warning, true)
        await refresh()
        return
      }
      upsertPullStep('pass')
      await refresh()
      const cur = state.status
      if (!cur) return
      const available = new Set([...cur.staged, ...cur.unstaged].map((f) => f.path))
      const toRestage = stagedPaths.filter((p) => available.has(p))
      if (toRestage.length) {
        try {
          await window.api.stage(toRestage)
          await refresh()
        } catch (e) {
          state.precommitNotice = `拉取后恢复暂存文件失败：${errText(e)}`
          toast(state.precommitNotice, true)
          return
        }
      }
      const missing = stagedPaths.filter((p) => !(state.status?.staged ?? []).some((f) => f.path === p))
      if (missing.length) {
        state.precommitNotice = `拉取后部分暂存文件未恢复：${missing[0]}${missing.length > 1 ? ` 等 ${missing.length} 个` : ''}`
        toast(state.precommitNotice, true)
        return
      }
    } else {
      state.precommitSteps = [
        { id: 'pull', label: '拉取', status: 'skip', output: '当前分支未关联远程，无需拉取' }
      ]
    }

    // 2. 提交前检查：仅针对暂存文件执行格式化、代码检查与语法 / 类型检查，其他文件的问题不阻断提交
    const cur2 = state.status
    if (!cur2 || !cur2.staged.length) {
      state.precommitNotice = '暂存文件已变更，请重新确认后提交'
      toast(state.precommitNotice, true)
      return
    }
    const stagedNow = cur2.staged.map((f) => f.path)
    const stagedSet = new Set(stagedNow)
    const skipFormat = cur2.unstaged.some((f) => stagedSet.has(f.path))
    state.commitPhase = 'checks'
    const report = await window.api.precommitChecks(stagedNow, skipFormat)
    const pullStep = state.precommitSteps.find((x) => x.id === 'pull')
    state.precommitSteps = [...(pullStep ? [pullStep] : []), ...report.steps]
    if (!report.ok || report.restageError) {
      state.precommitExpanded = true
      const failed = report.steps.find((x) => x.status === 'fail')
      state.precommitNotice = report.restageError
        ? `格式化后重新暂存失败：${report.restageError}`
        : `提交前检查未通过：${failed?.label ?? '请查看详情'}`
      toast(state.precommitNotice, true)
      await refresh()
      return
    }
    state.precommitExpanded = false
    await refresh()
    if (!state.status || !state.status.staged.length) {
      state.precommitNotice = '暂存文件已变更，请重新确认后提交'
      toast(state.precommitNotice, true)
      return
    }

    // 3. 提交
    state.commitPhase = 'commit'
    const res = await window.api.commit(title, state.commitDesc)
    if (!res.ok) {
      toast(res.error || '提交失败', true)
      return
    }
    const branch = state.status.branch
    const passed = report.steps.filter((x) => x.status === 'pass').length
    state.commitTitle = ''
    state.commitScope = ''
    state.commitDesc = ''
    state.commitType = 'feat'
    state.commitTypeMenu = false
    state.commitsLoaded = false
    state.precommitSteps = []
    state.precommitNotice = ''
    state.precommitExpanded = false
    state.precommitResumePaths = []
    toast(passed ? `已提交到 ${branch} · 已通过 ${passed} 项检查` : `已提交到 ${branch}`)
    await refresh()
    if (state.view === 'history') await loadCommits()
    if (state.statsOpen) await loadStats()
  } catch (e) {
    state.precommitNotice = `提交失败：${errText(e)}`
    toast(state.precommitNotice, true)
  } finally {
    state.busy = false
    state.commitPhase = ''
  }
}

/** 按块暂存 / 取消暂存后保持当前文件选中 */
export async function applyHunk(staged: boolean, patch: string, filePath: string): Promise<void> {
  if (state.hunkBusy || state.busy) return
  state.hunkBusy = true
  try {
    const res = await window.api.applyHunk(filePath, staged, patch)
    if (!res.ok) {
      toast(res.error || '应用失败', true)
      return
    }
    await refresh()
    const rows = visibleRows.value
    const prefer = staged ? 'u:' + filePath : 's:' + filePath
    const alt = staged ? 's:' + filePath : 'u:' + filePath
    const key = rows.some((r) => r.key === prefer) ? prefer : rows.some((r) => r.key === alt) ? alt : null
    if (key) {
      state.selectedKeys = [key]
      state.activeKey = key
      state.anchorKey = key
      await loadDiff()
    }
  } catch (e) {
    toast(errText(e), true)
  } finally {
    state.hunkBusy = false
  }
}

export async function ignorePaths(paths: string[]): Promise<void> {
  if (!paths.length) return
  state.ctxMenu = null
  try {
    const res = await window.api.ignorePaths(paths)
    if (!res.ok) {
      toast(res.error || '写入 .gitignore 失败', true)
      return
    }
    await refresh()
    toast(paths.length === 1 ? `已将 ${paths[0]} 加入 .gitignore` : `已将 ${paths.length} 项加入 .gitignore`)
  } catch (e) {
    toast(errText(e), true)
  }
}

export function setDiffMode(mode: 'inline' | 'split'): void {
  state.diffMode = mode
  localStorage.setItem('gitgui.diffMode', mode)
}

export function openStatsModal(): void {
  state.moreMenu = false
  state.repoMenu = false
  state.branchMenu = false
  state.ctxMenu = null
  state.statsOpen = true
  if (!state.stats || statsLoadedKey !== statsKey()) void loadStats()
}

export function closeStatsModal(): void {
  state.statsOpen = false
}

export function setView(v: ViewName): void {
  state.view = v
  state.branchMenu = false
  state.repoMenu = false
  state.moreMenu = false
  state.ctxMenu = null
  state.commitTypeMenu = false
  cancelPrefetch()
  cancelCommitPrefetch()
  if (v === 'history' && !state.commitsLoaded) void loadCommits()
}

const detailDiffCache = new Map<string, DiffResult>()
const detailCache = new Map<string, CommitDetail>()
const detailInflight = new Map<string, { promise: Promise<CommitDetail>; background: boolean }>()
const detailDiffInflight = new Map<string, { promise: Promise<DiffResult>; background: boolean }>()

function fetchDetail(hash: string, background = false): Promise<CommitDetail> {
  const hit = detailInflight.get(hash)
  if (hit && (hit.background || !background)) return hit.promise
  const promise = background ? runBackground(() => window.api.commitDetail(hash)) : window.api.commitDetail(hash)
  detailInflight.set(hash, { promise, background })
  promise
    .catch(() => {})
    .finally(() => {
      if (detailInflight.get(hash)?.promise === promise) detailInflight.delete(hash)
    })
  return promise
}

function fetchDetailDiff(hash: string, filePath: string, background = false): Promise<DiffResult> {
  const key = hash + ':' + filePath
  const hit = detailDiffInflight.get(key)
  if (hit && (hit.background || !background)) return hit.promise
  const promise = background
    ? runBackground(() => window.api.commitFileDiff(hash, filePath))
    : window.api.commitFileDiff(hash, filePath)
  detailDiffInflight.set(key, { promise, background })
  promise
    .catch(() => {})
    .finally(() => {
      if (detailDiffInflight.get(key)?.promise === promise) detailDiffInflight.delete(key)
    })
  return promise
}

export async function loadCommits(): Promise<void> {
  try {
    state.commits = await window.api.commits(300, state.historyPath ?? undefined)
    state.commitsLoaded = true
    if (!state.commits.length) {
      state.selectedCommit = null
      state.detail = null
      state.detailFile = null
      return
    }
    if (!state.selectedCommit || !state.commits.some((c) => c.hash === state.selectedCommit)) {
      state.selectedCommit = state.commits[0].hash
      state.detailFilter = ''
    }
    await loadDetail()
  } catch (e) {
    toast(errText(e), true)
  }
}

/** 查看某个文件的提交历史（历史页只显示改动过该文件的提交） */
export async function showFileHistory(path: string): Promise<void> {
  state.ctxMenu = null
  if (!state.status) return
  state.historyPath = path
  state.commitFilter = ''
  state.commits = []
  state.commitsLoaded = false
  state.selectedCommit = null
  state.detail = null
  state.detailFile = null
  state.view = 'history'
  state.branchMenu = false
  state.repoMenu = false
  state.moreMenu = false
  await loadCommits()
}

export async function clearFileHistory(): Promise<void> {
  if (!state.historyPath) return
  state.historyPath = null
  state.commitFilter = ''
  state.commits = []
  state.commitsLoaded = false
  state.selectedCommit = null
  state.detail = null
  state.detailFile = null
  await loadCommits()
}

export async function openPendingResolve(): Promise<void> {
  if (state.busy) return
  state.busy = true
  try {
    const res = await window.api.pendingAction()
    if (res.needsResolve) {
      state.conflictPayload = res.needsResolve
      return
    }
    if (!res.ok) toast(res.error || '打开冲突失败', true)
  } catch (e) {
    toast(errText(e), true)
  } finally {
    state.busy = false
  }
}

const PENDING_TEXT: Record<string, string> = {
  merge: '合并',
  revert: '撤销',
  'cherry-pick': '拣选',
  rebase: '变基'
}

export async function finishPendingAction(): Promise<void> {
  if (state.busy || !state.status) return
  const p = state.status.pending
  if (!p) return
  state.busy = true
  try {
    const res = await window.api.finishPending()
    if (!res.ok) {
      toast(res.error || `${PENDING_TEXT[p] || '操作'}未能完成`, true)
      await refresh()
      return
    }
    await afterHeadChange()
    state.commitsLoaded = false
    if (state.view === 'history') await loadCommits()
    toast(p === 'merge' ? '已完成合并提交' : p === 'revert' ? '已完成撤销提交' : p === 'cherry-pick' ? '已完成拣选提交' : '操作已完成')
  } catch (e) {
    toast(errText(e), true)
  } finally {
    state.busy = false
  }
}

export async function abortPendingAction(): Promise<void> {
  if (state.busy || !state.status) return
  const p = state.status.pending
  if (!p) return
  const label = PENDING_TEXT[p] || '操作'
  const ans = await askConfirm({
    title: `放弃${label}`,
    message: `放弃后，本次${label}已写入工作区的内容会被清除并回到操作前。`,
    actions: [
      { key: 'cancel', text: '取消', style: 'ghost' },
      { key: 'abort', text: `放弃${label}`, style: 'danger' }
    ]
  })
  if (!ans || ans.key !== 'abort' || state.busy) return
  state.busy = true
  try {
    const res = await window.api.abortPending()
    if (!res.ok) {
      toast(res.error || `放弃${label}失败`, true)
      return
    }
    await afterHeadChange()
    toast(`已放弃${label}并还原`)
  } catch (e) {
    toast(errText(e), true)
  } finally {
    state.busy = false
  }
}

export async function selectCommit(hash: string): Promise<void> {
  if (state.selectedCommit === hash) return
  state.selectedCommit = hash
  state.detailFilter = ''
  await loadDetail()
}

let detailBusy = false
let detailAgain = false
let detailWaiters: (() => void)[] = []
let ddBusy = false
let ddAgain = false
let ddWaiters: (() => void)[] = []
let ddSlowTimer: number | undefined

function clearDetailDiffSlowTimer(): void {
  if (ddSlowTimer !== undefined) {
    window.clearTimeout(ddSlowTimer)
    ddSlowTimer = undefined
  }
}

export function loadDetail(): Promise<void> {
  state.detailSeq++
  const hash = state.selectedCommit
  const cached = hash ? detailCache.get(hash) : undefined
  if (cached) {
    cachePut(detailCache, cached.hash, cached, 200)
    state.detailLoading = false
    state.detail = cached
    state.detailFile = cached.files[0]?.path ?? null
    void loadDetailDiff()
    return Promise.resolve()
  }
  return new Promise<void>((resolve) => {
    detailWaiters.push(resolve)
    if (detailBusy) {
      detailAgain = true
      return
    }
    void drainDetail()
  })
}

async function drainDetail(): Promise<void> {
  detailBusy = true
  try {
    while (true) {
      detailAgain = false
      const seq = state.detailSeq
      const hash = state.selectedCommit
      const waiters = detailWaiters
      detailWaiters = []
      if (!hash) {
        state.detail = null
        state.detailFile = null
        state.detailLoading = false
        void loadDetailDiff()
      } else {
        const cached = detailCache.get(hash)
        if (cached) {
          cachePut(detailCache, cached.hash, cached, 200)
          if (seq === state.detailSeq) {
            state.detailLoading = false
            state.detail = cached
            state.detailFile = cached.files[0]?.path ?? null
            void loadDetailDiff()
          }
        } else {
          state.detailLoading = true
          try {
            const d = await fetchDetail(hash)
            cachePut(detailCache, d.hash, d, 200)
            if (seq === state.detailSeq) {
              state.detail = d
              state.detailFile = d.files[0]?.path ?? null
              state.detailLoading = false
              void loadDetailDiff()
            }
          } catch (e) {
            if (seq === state.detailSeq) {
              state.detailSeq++
              state.detail = null
              state.detailFile = null
              state.detailLoading = false
              void loadDetailDiff()
              toast(errText(e), true)
            }
          }
        }
      }
      for (const w of waiters) w()
      if (!detailAgain) break
    }
  } finally {
    detailBusy = false
  }
}

export function loadDetailDiff(): Promise<void> {
  state.detailDiffSeq++
  clearDetailDiffSlowTimer()
  const d = state.detail
  const p = state.detailFile
  if (!d || !p) {
    state.detailDiffText = ''
    state.detailDiffBinary = false
    state.detailDiffNote = ''
    state.detailDiffAdditions = 0
    state.detailDiffDeletions = 0
    state.detailDiffLoading = false
    state.detailDiffPending = false
    return Promise.resolve()
  }
  const key = d.hash + ':' + p
  const hit = detailDiffCache.get(key)
  if (hit) {
    state.detailDiffText = hit.text
    state.detailDiffBinary = hit.binary
    state.detailDiffNote = hit.note ?? ''
    state.detailDiffAdditions = hit.additions
    state.detailDiffDeletions = hit.deletions
    state.detailDiffLoading = false
    state.detailDiffPending = false
    return Promise.resolve()
  }
  state.detailDiffLoading = false
  return new Promise<void>((resolve) => {
    ddWaiters.push(resolve)
    if (ddBusy) {
      ddAgain = true
      return
    }
    void drainDetailDiff()
  })
}

async function drainDetailDiff(): Promise<void> {
  ddBusy = true
  try {
    while (true) {
      ddAgain = false
      const seq = state.detailDiffSeq
      const d = state.detail
      const p = state.detailFile
      const waiters = ddWaiters
      ddWaiters = []
      if (!d || !p) {
        clearDetailDiffSlowTimer()
        state.detailDiffText = ''
        state.detailDiffBinary = false
        state.detailDiffNote = ''
        state.detailDiffAdditions = 0
        state.detailDiffDeletions = 0
        state.detailDiffLoading = false
        state.detailDiffPending = false
        for (const w of waiters) w()
        if (!ddAgain) break
        continue
      }
      const key = d.hash + ':' + p
      const hit = detailDiffCache.get(key)
      if (hit) {
        clearDetailDiffSlowTimer()
        if (seq === state.detailDiffSeq) {
          state.detailDiffText = hit.text
          state.detailDiffBinary = hit.binary
          state.detailDiffNote = hit.note ?? ''
          state.detailDiffAdditions = hit.additions
          state.detailDiffDeletions = hit.deletions
          state.detailDiffLoading = false
          state.detailDiffPending = false
        }
        for (const w of waiters) w()
        if (!ddAgain) break
        continue
      }
      clearDetailDiffSlowTimer()
      if (seq === state.detailDiffSeq) {
        state.detailDiffPending = true
        ddSlowTimer = window.setTimeout(() => {
          ddSlowTimer = undefined
          if (seq === state.detailDiffSeq) state.detailDiffLoading = true
        }, 120)
      }
      try {
        const res = await fetchDetailDiff(d.hash, p)
        detailDiffCache.set(key, res)
        if (detailDiffCache.size > 120) {
          const oldest = detailDiffCache.keys().next().value
          if (oldest) detailDiffCache.delete(oldest)
        }
        clearDetailDiffSlowTimer()
        if (seq === state.detailDiffSeq) {
          state.detailDiffText = res.text
          state.detailDiffBinary = res.binary
          state.detailDiffNote = res.note ?? ''
          state.detailDiffAdditions = res.additions
          state.detailDiffDeletions = res.deletions
          state.detailDiffLoading = false
          state.detailDiffPending = false
        }
      } catch (e) {
        clearDetailDiffSlowTimer()
        if (seq === state.detailDiffSeq) {
          state.detailDiffText = ''
          state.detailDiffBinary = false
          state.detailDiffNote = ''
          state.detailDiffAdditions = 0
          state.detailDiffDeletions = 0
          state.detailDiffLoading = false
          state.detailDiffPending = false
          toast(errText(e), true)
        }
      } finally {
        for (const w of waiters) w()
      }
      if (!ddAgain) break
    }
  } finally {
    ddBusy = false
  }
}

export function selectDetailFile(path: string): void {
  if (state.detailFile === path) return
  state.detailFile = path
  void loadDetailDiff()
}

export function moveDetailFile(delta: number): void {
  const files = visibleDetailFiles.value
  if (!files.length) return
  const i = files.findIndex((f) => f.path === state.detailFile)
  const j = i < 0 ? 0 : Math.min(files.length - 1, Math.max(0, i + delta))
  const f = files[j]
  if (f.path !== state.detailFile) {
    state.detailFile = f.path
    void loadDetailDiff()
  }
}

let statsLoadedKey = ''
let statsInflight: { key: string; promise: Promise<StatsData> } | null = null
let statsSeq = 0

/** 统计结果关联键：仓库路径 + HEAD + 已跟踪文件变动概况（暂存/未暂存条目数变化时需重取文件数） */
function statsKey(): string {
  const st = state.status
  if (!st) return ''
  return `${st.path}|${st.head}|${st.staged.length}:${st.unstaged.length}`
}

function resetStatsState(): void {
  statsSeq++
  statsInflight = null
  statsLoadedKey = ''
  state.stats = null
  state.statsLoading = false
  state.statsError = ''
}

function startStatsRequest(key: string): Promise<StatsData> {
  if (statsInflight && statsInflight.key === key) return statsInflight.promise
  const promise = window.api.stats(key)
  statsInflight = { key, promise }
  const clear = (): void => {
    if (statsInflight?.promise === promise) statsInflight = null
  }
  promise.then(clear, clear)
  return promise
}

export async function loadStats(): Promise<void> {
  if (!state.status) return
  const key = statsKey()
  const seq = ++statsSeq
  if (state.stats && statsLoadedKey === key) {
    state.statsError = ''
    state.statsLoading = false
    return
  }
  state.statsLoading = true
  state.statsError = ''
  try {
    const data = await startStatsRequest(key)
    if (seq !== statsSeq) return
    if (statsKey() !== key) {
      state.statsLoading = false
      void loadStats()
      return
    }
    state.stats = data
    statsLoadedKey = key
  } catch (e) {
    if (seq === statsSeq) {
      if (state.stats) toast(`统计更新失败：${errText(e)}`, true)
      else state.statsError = errText(e)
    }
  } finally {
    if (seq === statsSeq) state.statsLoading = false
  }
}

export async function loadBranches(): Promise<void> {
  try {
    state.branches = await window.api.branches()
  } catch (e) {
    toast(errText(e), true)
  }
}

export async function loadRemoteRefs(): Promise<void> {
  try {
    state.remoteBranches = await window.api.remoteBranches()
  } catch {
    /* 远程分支加载失败不阻塞分支菜单使用 */
  }
}

export async function toggleBranchMenu(): Promise<void> {
  state.branchMenu = !state.branchMenu
  state.repoMenu = false
  state.moreMenu = false
  state.ctxMenu = null
  if (state.branchMenu) {
    state.refsTab = 'local'
    await Promise.all([loadBranches(), loadRemoteRefs()])
  }
}

async function afterHeadChange(): Promise<void> {
  await refresh()
  state.commitsLoaded = false
  if (state.view === 'history') await loadCommits()
  if (state.statsOpen) await loadStats()
}

export async function doSwitchBranch(name: string): Promise<void> {
  if (state.busy) return
  state.busy = true
  try {
    const res = await window.api.switchBranch(name)
    if (!res.ok) {
      const st = state.status
      const dirty = !!st && !st.pending && st.staged.length + st.unstaged.length > 0
      if (dirty) {
        state.busy = false
        const ans = await askConfirm({
          title: `切换到 ${name}`,
          message: '当前有未提交的改动，切换前需要先放弃这些改动。',
          detail: '放弃后将永久删除所有未提交改动与未跟踪文件，无法恢复。',
          actions: [
            { key: 'cancel', text: '取消', style: 'ghost' },
            { key: 'discard', text: '放弃改动并切换', style: 'danger' }
          ]
        })
        if (ans?.key === 'discard') {
          state.busy = true
          const dropped = await window.api.discardAll()
          if (!dropped.ok) {
            toast(dropped.error || '丢弃改动失败', true)
            await refresh()
            return
          }
          const sw = await window.api.switchBranch(name)
          if (!sw.ok) {
            toast(`改动已丢弃，但切换失败：${sw.error || ''}`, true)
            await afterHeadChange()
            return
          }
          state.branchMenu = false
          await afterHeadChange()
          toast(`已丢弃改动并切换到 ${name}`)
          return
        }
        return
      }
      toast(res.error || '切换分支失败', true)
      return
    }
    state.branchMenu = false
    await afterHeadChange()
  } catch (e) {
    toast(errText(e), true)
  } finally {
    state.busy = false
  }
}

export async function doCreateBranch(name: string): Promise<boolean> {
  const n = name.trim()
  if (!n) {
    toast('请输入分支名', true)
    return false
  }
  try {
    const res = await window.api.createBranch(n)
    if (!res.ok) {
      toast(res.error || '创建分支失败', true)
      return false
    }
    state.branchMenu = false
    await afterHeadChange()
    return true
  } catch (e) {
    toast(errText(e), true)
    return false
  }
}

export async function doMergeBranch(name: string): Promise<void> {
  if (state.busy) return
  const st = state.status
  if (st && (st.pending || st.staged.length + st.unstaged.length > 0)) {
    toast('请先提交或暂存当前改动，再合并分支', true)
    return
  }
  state.busy = true
  try {
    const res = await window.api.mergeBranch(name)
    state.branchMenu = false
    if (res.needsResolve) {
      state.conflictPayload = res.needsResolve
      return
    }
    if (!res.ok) {
      toast(res.error || '合并失败', true)
      await refresh()
      return
    }
    await afterHeadChange()
    toast(`已将 ${name} 合并到当前分支`)
  } catch (e) {
    toast(errText(e), true)
  } finally {
    state.busy = false
  }
}

export async function doDeleteBranch(name: string): Promise<void> {
  if (state.busy) return
  const ans = await askConfirm({
    title: `删除本地分支 ${name}`,
    message: '确定删除这个本地分支吗？',
    detail: '只会删除本地分支引用，不会影响远程分支；未合并到当前分支时 Git 会拒绝删除。',
    actions: [
      { key: 'cancel', text: '取消', style: 'ghost' },
      { key: 'delete', text: '删除分支', style: 'danger' }
    ]
  })
  if (!ans || ans.key !== 'delete' || state.busy) return
  state.busy = true
  try {
    const res = await window.api.deleteBranch(name)
    if (!res.ok) {
      toast(res.error || '删除分支失败', true)
      return
    }
    state.branchMenu = false
    await Promise.all([loadBranches(), afterHeadChange()])
    toast(`已删除本地分支 ${name}`)
  } catch (e) {
    toast(errText(e), true)
  } finally {
    state.busy = false
  }
}

export async function doCheckoutRemote(fullName: string): Promise<void> {
  if (state.busy) return
  state.busy = true
  try {
    const res = await window.api.checkoutRemote(fullName)
    if (!res.ok) {
      toast(res.error || '检出远程分支失败', true)
      return
    }
    state.branchMenu = false
    await afterHeadChange()
    const short = fullName.slice(fullName.indexOf('/') + 1)
    toast(`已切换到 ${short}`)
  } catch (e) {
    toast(errText(e), true)
  } finally {
    state.busy = false
  }
}

export function openCompare(head: string): void {
  if (!state.status) return
  state.compare = { base: state.status.branch || 'HEAD', head }
  state.branchMenu = false
  state.repoMenu = false
  state.moreMenu = false
  state.ctxMenu = null
}

export function closeCompare(): void {
  state.compare = null
}

/** 分支菜单的一键整理：检出远端 master 为本地分支后删掉本地 main */
export async function doSwitchToBranchAndDeleteLocal(remoteFull: string, localToDelete: string): Promise<void> {
  if (state.busy) return
  const short = remoteFull.slice(remoteFull.indexOf('/') + 1)
  const ans = await askConfirm({
    title: `切换到 ${short} 并删除本地 ${localToDelete}`,
    message: `将检出 ${remoteFull} 为本地 ${short} 分支，然后删除本地 ${localToDelete} 分支。`,
    detail: `只有 ${localToDelete} 里没有未合并的新提交时才能删除；不会影响远端分支。`,
    actions: [
      { key: 'cancel', text: '取消', style: 'ghost' },
      { key: 'go', text: '切换并删除', style: 'primary' }
    ]
  })
  if (ans?.key !== 'go') return
  await switchAndDeleteLocal(remoteFull, localToDelete)
}

async function switchAndDeleteLocal(remoteFull: string, localToDelete: string): Promise<void> {
  if (state.busy) return
  const short = remoteFull.slice(remoteFull.indexOf('/') + 1)
  state.busy = true
  try {
    const sw = await window.api.checkoutRemote(remoteFull)
    if (!sw.ok) {
      toast(sw.error || '切换分支失败', true)
      return
    }
    const del = await window.api.deleteBranch(localToDelete)
    state.branchMenu = false
    await Promise.all([loadBranches(), loadRemoteRefs(), afterHeadChange()])
    if (!del.ok) toast(`已切换到 ${short}，但没能删除 ${localToDelete}：${del.error || ''}`, true)
    else toast(`已切换到 ${short}，并删除本地 ${localToDelete}`)
  } catch (e) {
    toast(errText(e), true)
  } finally {
    state.busy = false
  }
}

/** 克隆完成后的延伸整理：停在 main、远端有 master 且本地没有 master 时，询问是否一步切走并删掉 main */
export async function suggestMasterCleanupAfterClone(): Promise<void> {
  const st = state.status
  if (!st || st.branch !== 'main' || st.detached) return
  await Promise.all([loadBranches(), loadRemoteRefs()])
  if (state.status?.path !== st.path) return
  if (state.branches.some((b) => b.name === 'master')) return
  const remote =
    state.remoteBranches.find((b) => b.remote === 'origin' && b.branch === 'master') ??
    state.remoteBranches.find((b) => b.branch === 'master')
  if (!remote) return
  const ans = await askConfirm({
    title: '切换到 master 并清理本地 main？',
    message: `远端有 ${remote.fullName}，当前停在 main。可以一步检出 master 为本地分支，再删掉本地 main。`,
    detail: '只有 main 里没有未合并的新提交时才会删除；不会影响远端分支。',
    actions: [
      { key: 'cancel', text: '先保持现状', style: 'ghost' },
      { key: 'go', text: '切到 master 并删除 main', style: 'primary' }
    ]
  })
  if (ans?.key === 'go') await switchAndDeleteLocal(remote.fullName, 'main')
}

const DEMO_CONFLICT: ConflictPayload = {
  phase: 'merge',
  localLabel: 'master',
  remoteLabel: 'origin/master',
  files: [
    {
      path: 'src/views/front/archive/info/components/EditForm.vue',
      kind: 'text',
      binary: false,
      blocks: [
        {
          local:
            "const FORM_RULES = {\n  empName: [{ required: true, message: '请填写姓名', trigger: 'blur' }]\n}",
          remote:
            "const FORM_RULES = {\n  empName: [{ required: true, message: '请输入教师姓名', trigger: 'blur' }],\n  nativePlace: [{ required: true, message: '请选择籍贯', trigger: 'change' }]\n}",
          localMissing: false,
          remoteMissing: false,
          localLine: 14,
          remoteLine: 18
        },
        {
          local: "if (!base.value?.id) return\nawait saveBasicInfo(base.value.id, form)",
          remote:
            "if (!base.value?.id) {\n  message.warning('请先填写档案基础信息')\n  return\n}\nawait saveBasicInfo(base.value.id, form)",
          base: "if (!base.value?.id) return\nawait saveBasicInfo(base.value.id, form)",
          localMissing: false,
          remoteMissing: false,
          localLine: 42,
          remoteLine: 47
        }
      ],
      segments: [
        { text: '<script setup lang="ts">' },
        { text: '// 档案信息表单' },
        { block: 0 },
        { text: 'async function submit() {' },
        { text: '  const form = base.value' },
        { block: 1 },
        { text: '}' },
        { text: '</script>' }
      ],
      eol: '\n'
    },
    {
      path: 'src/api/archive.ts',
      kind: 'whole',
      binary: false,
      blocks: [
        {
          local: 'export const fetchArchive = (id: string) =>\n  request.get(`/api/archive/${id}`)',
          remote:
            "export const fetchArchive = (id: string) =>\n  request.get('/api/archive/detail', { params: { id } })",
          localMissing: false,
          remoteMissing: false
        }
      ]
    }
  ]
}

export async function doSync(kind: 'fetch' | 'pull' | 'push'): Promise<void> {
  if (state.busy || !state.status) return
  if (kind === 'pull') return doPull()
  if (kind === 'push') {
    if (state.status.behind > 0) {
      toast('远端有新提交，请先拉取再推送', true)
      return
    }
    if (state.status.pending) {
      toast('请先处理当前合并或冲突，再推送', true)
      return
    }
  }
  const publishing = kind === 'push' && !state.status.upstream && !state.status.unborn
  const errBefore = errorToastSeq
  state.busy = true
  state.syncAction = kind
  try {
    const res = kind === 'fetch' ? await window.api.fetch() : await window.api.push()
    if (!res.ok) {
      toast(res.error || '操作失败', true)
      return
    }
    state.commitsLoaded = false
    await refresh()
    if (state.view === 'history') await loadCommits()
    if (state.statsOpen) await loadStats()
    if (errorToastSeq === errBefore) toast(kind === 'fetch' ? '已抓取' : publishing ? '分支已发布' : '已推送')
  } catch (e) {
    toast(errText(e), true)
  } finally {
    state.busy = false
    state.syncAction = ''
  }
}

async function afterPullDone(msg: string, warning?: string): Promise<void> {
  const errBefore = errorToastSeq
  state.commitsLoaded = false
  await refresh()
  if (state.view === 'history') await loadCommits()
  if (state.statsOpen) await loadStats()
  if (warning) toast(warning, true)
  else if (errorToastSeq === errBefore) toast(msg)
}

async function doPull(): Promise<void> {
  if (state.busy || !state.status) return
  if (state.status.pending) {
    toast('请先处理当前合并或冲突，再拉取', true)
    return
  }
  state.busy = true
  state.syncAction = 'pull'
  try {
    const res = await window.api.pull()
    if (res.needsResolve) {
      state.conflictPayload = res.needsResolve
      return
    }
    if (!res.ok) {
      toast(res.error || '拉取失败', true)
      return
    }
    if (res.fetchedOnly) {
      await afterPullDone('已抓取，当前分支无可拉取内容', res.warning)
      return
    }
    if (res.updated === false) {
      await afterPullDone('已抓取，已是最新', res.warning)
      return
    }
    await afterPullDone(res.stashed ? '已拉取并恢复本地改动' : '已拉取', res.warning)
  } catch (e) {
    toast(errText(e), true)
  } finally {
    state.busy = false
    state.syncAction = ''
  }
}

export async function resolveConflicts(resolutions: FileResolution[]): Promise<void> {
  if (!state.conflictPayload || state.conflictBusy) return
  state.conflictBusy = true
  try {
    const res = await window.api.resolvePull(resolutions)
    if (res.needsResolve) {
      state.conflictPayload = res.needsResolve
      return
    }
    if (!res.ok) {
      toast(res.error || '合并失败', true)
      return
    }
    const p = state.conflictPayload
    const resume = state.precommitResumePaths
    state.conflictPayload = null
    const msg =
      p.phase === 'merge'
        ? p.op === 'revert'
          ? '冲突已解决，撤销已提交'
          : p.op === 'cherry'
            ? '冲突已解决，拣选已提交'
            : '冲突已解决，合并已提交'
        : p.op === 'stashpop'
          ? '已应用并解决 Stash 冲突'
          : '本地改动已合并'
    await afterPullDone(msg, res.warning)
    if (resume.length) await restorePrecommitStaged(resume, '拉取冲突已解决')
  } catch (e) {
    toast(errText(e), true)
  } finally {
    state.conflictBusy = false
  }
}

export async function cancelConflicts(): Promise<void> {
  if (!state.conflictPayload || state.conflictBusy) return
  const p = state.conflictPayload
  const resume = state.precommitResumePaths
  state.conflictBusy = true
  try {
    const res = await window.api.abortPull()
    state.conflictPayload = null
    const msg =
      p.phase === 'stash' && p.op === 'stashpop'
        ? '已取消，Stash 保持不变'
        : p.op === 'merge'
          ? '已取消，合并已回滚'
          : p.op === 'revert'
            ? '已取消，撤销已还原'
            : p.op === 'cherry'
              ? '已取消，拣选已还原'
              : '已取消，恢复到拉取前'
    await afterPullDone(msg)
    if (resume.length) await restorePrecommitStaged(resume, '已取消拉取')
    if (!res.ok) toast(res.error || '还原失败', true)
  } catch (e) {
    state.conflictPayload = null
    toast(errText(e), true)
  } finally {
    state.conflictBusy = false
  }
}

export function openFolderPicker(target: 'open' | 'clone'): void {
  state.repoMenu = false
  state.branchMenu = false
  state.moreMenu = false
  state.ctxMenu = null
  state.pickerStart = ''
  if (target === 'open') state.cloneModal = false
  state.folderPickerTarget = target
}

export async function confirmFolderPicker(path: string): Promise<void> {
  const target = state.folderPickerTarget
  state.folderPickerTarget = null
  if (target === 'clone') {
    state.cloneDir = path
    return
  }
  if (target === 'open') await openPath(path)
}

export async function openRepoDialog(): Promise<void> {
  openFolderPicker('open')
}

export async function openPath(path: string): Promise<void> {
  try {
    const res = await window.api.openRepo(path)
    if (!res.ok || !res.status) {
      toast(res.error || '打开仓库失败', true)
      return
    }
    state.recent = res.recent || state.recent
    await applyOpen(res.status)
  } catch (e) {
    toast(errText(e), true)
  }
}

export async function closeRepo(): Promise<void> {
  try {
    await window.api.closeRepo()
    state.status = null
    state.selectedKeys = []
    state.activeKey = null
    state.anchorKey = null
    state.diffSeq++
    state.diffText = ''
    state.diffBinary = false
    state.diffNote = ''
    state.diffLoading = false
    state.detail = null
    state.detailSeq++
    state.detailFile = null
    state.detailFilter = ''
    state.detailDiffSeq++
    state.detailDiffText = ''
    state.detailDiffBinary = false
    state.detailDiffNote = ''
    state.detailDiffLoading = false
    state.conflictPayload = null
    state.conflictBusy = false
    state.confirmReq = null
    if (confirmResolve) {
      const r = confirmResolve
      confirmResolve = null
      r(null)
    }
    state.commitTitle = ''
    state.commitScope = ''
    state.commitDesc = ''
    state.commitType = 'feat'
    state.commitTypeMenu = false
    state.commitPhase = ''
    state.precommitSteps = []
    state.precommitExpanded = false
    state.precommitNotice = ''
    state.precommitResumePaths = []
    state.historyPath = null
    state.explorerPath = null
    state.refsTab = 'local'
    state.remoteBranches = []
    state.statsOpen = false
    state.hunkBusy = false
    clearWorkDiff()
    detailCache.clear()
    detailDiffCache.clear()
    state.commits = []
    state.commitsLoaded = false
    state.commitFilter = ''
    state.branches = []
    resetStatsState()
    state.view = 'changes'
    state.recent = await window.api.recentRepos()
  } catch (e) {
    toast(errText(e), true)
  }
}

export async function removeRecent(path: string): Promise<void> {
  try {
    state.recent = await window.api.removeRecent(path)
  } catch (e) {
    toast(errText(e), true)
  }
}

function sameFileEntries(a: FileEntry[], b: FileEntry[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    const x = a[i]
    const y = b[i]
    if (
      x.path !== y.path ||
      x.status !== y.status ||
      x.additions !== y.additions ||
      x.deletions !== y.deletions ||
      x.oldPath !== y.oldPath
    ) {
      return false
    }
  }
  return true
}

function statusEqual(a: RepoStatus, b: RepoStatus): boolean {
  return (
    a.path === b.path &&
    a.name === b.name &&
    a.head === b.head &&
    a.branch === b.branch &&
    a.detached === b.detached &&
    a.unborn === b.unborn &&
    a.upstream === b.upstream &&
    a.ahead === b.ahead &&
    a.behind === b.behind &&
    a.pending === b.pending &&
    sameFileEntries(a.staged, b.staged) &&
    sameFileEntries(a.unstaged, b.unstaged)
  )
}

export function openCtxMenu(e: MouseEvent, key: string): void {
  if (!state.selectedKeys.includes(key)) {
    state.selectedKeys = [key]
    state.activeKey = key
    state.anchorKey = key
    void loadDiff()
  }
  const x = Math.min(e.clientX, window.innerWidth - 210)
  const y = Math.min(e.clientY, window.innerHeight - 300)
  state.ctxMenu = { x, y, keys: [...state.selectedKeys] }
  state.fileCtxMenu = null
  state.branchMenu = false
  state.repoMenu = false
  state.moreMenu = false
  state.commitTypeMenu = false
}

/** 文件树 / 文件列表的右键菜单（单个文件） */
export function openFileCtxMenu(e: MouseEvent, path: string): void {
  const x = Math.min(e.clientX, window.innerWidth - 210)
  const y = Math.min(e.clientY, window.innerHeight - 140)
  state.fileCtxMenu = { x, y, path }
  state.ctxMenu = null
  state.branchMenu = false
  state.repoMenu = false
  state.moreMenu = false
  state.commitTypeMenu = false
}

export function openFileBranchCompare(path: string): void {
  state.ctxMenu = null
  state.fileCtxMenu = null
  state.compare = null
  state.fileCompare = { path }
  state.branchMenu = false
  state.repoMenu = false
  state.moreMenu = false
  state.commitTypeMenu = false
}

export function closeFileBranchCompare(): void {
  state.fileCompare = null
}

/** 窗口重新获得焦点时自动刷新状态（不打断任何进行中的弹窗 / 菜单） */
let autoRefreshTimer: number | undefined

export function scheduleAutoRefresh(): void {
  if (!state.status || state.busy || state.conflictPayload || state.confirmReq || state.folderPickerTarget || state.cloneModal || state.statsOpen || state.fileCompare) return
  if (state.commitTypeMenu || state.branchMenu || state.repoMenu || state.moreMenu || state.ctxMenu || state.fileCtxMenu) return
  if (document.hidden) return
  if (autoRefreshTimer) window.clearTimeout(autoRefreshTimer)
  autoRefreshTimer = window.setTimeout(() => {
    autoRefreshTimer = undefined
    void runAutoRefresh()
  }, 180)
}

async function runAutoRefresh(): Promise<void> {
  if (!state.status || state.busy || state.conflictPayload || state.confirmReq || state.statsOpen) return
  if (pendingOps > 0 || document.hidden) return
  try {
    const gen = ++statusGen
    const prev = state.status
    const st = await window.api.status()
    if (gen !== statusGen || state.busy || state.conflictPayload || !state.status || pendingOps > 0) return
    if (statusEqual(prev, st)) return
    const headChanged =
      prev.path !== st.path ||
      prev.head !== st.head ||
      prev.branch !== st.branch ||
      prev.unborn !== st.unborn
    state.status = st
    clearWorkDiff()
    normalizeChangesSelection()
    await loadDiff()
    if (headChanged) {
      state.commitsLoaded = false
    }
    if (state.view === 'history' && !state.commitsLoaded) await loadCommits()
  } catch {
    /* 切换仓库等瞬时状态失败时静默，不打断用户 */
  }
}

/** 每 3 分钟静默抓取一次远端跟踪分支；失败不打扰，不触碰工作区 */
const AUTO_FETCH_MS = 3 * 60 * 1000
let autoFetchTimer: number | undefined
let autoFetching = false

export function startAutoFetch(): void {
  if (autoFetchTimer !== undefined) return
  autoFetchTimer = window.setInterval(() => void runAutoFetch(), AUTO_FETCH_MS)
}

export function stopAutoFetch(): void {
  if (autoFetchTimer !== undefined) {
    window.clearInterval(autoFetchTimer)
    autoFetchTimer = undefined
  }
}

async function runAutoFetch(): Promise<void> {
  if (autoFetching) return
  const cur = state.status
  if (!cur || cur.unborn || !cur.upstream || cur.pending) return
  if (state.busy || pendingOps > 0 || document.hidden) return
  if (state.conflictPayload || state.confirmReq || state.folderPickerTarget || state.cloneModal || state.statsOpen || state.fileCompare) return
  if (state.commitTypeMenu || state.branchMenu || state.repoMenu || state.moreMenu || state.ctxMenu || state.fileCtxMenu) return
  autoFetching = true
  try {
    const res = await window.api.fetch()
    if (!res.ok || !state.status) return
    const gen = ++statusGen
    const prev = state.status
    const st = await window.api.status()
    if (gen !== statusGen || state.busy || !state.status || pendingOps > 0) return
    if (statusEqual(prev, st)) return
    const refsChanged =
      prev.path !== st.path ||
      prev.head !== st.head ||
      prev.branch !== st.branch ||
      prev.unborn !== st.unborn ||
      prev.upstream !== st.upstream ||
      prev.ahead !== st.ahead ||
      prev.behind !== st.behind
    state.status = st
    if (refsChanged) {
      state.commitsLoaded = false
      if (state.view === 'history') await loadCommits()
    }
  } catch {
    /* 后台抓取失败（离线 / 无权限）静默忽略 */
  } finally {
    autoFetching = false
  }
}