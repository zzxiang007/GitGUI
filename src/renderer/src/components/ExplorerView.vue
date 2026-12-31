<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import type { BlameData, BlameLine, CommitSummary, DiffResult } from '@shared/types'
import { errText, isModalOpen, isScrolling, openFileCtxMenu, state, toast } from '../store'
import { runBackground, cancelLowPriority } from '../gitQueue'
import { translateError } from '../errors'
import { splitTypePrefix, typeStyle } from '../commitTypes'
import { usePaneResize } from '../usePaneResize'
import { avatarInitial, avatarStyle } from '../avatar'
import Icon from './Icon.vue'
import FileIcon from './FileIcon.vue'
import DiffView from './DiffView.vue'
import DiffToolbar from './DiffToolbar.vue'
import FileContentView from './FileContentView.vue'

interface DirNode {
  name: string
  path: string
  dirs: Map<string, DirNode>
  files: { name: string; path: string }[]
}

interface TreeRow {
  kind: 'dir' | 'file'
  name: string
  path: string
  dir: string
  depth: number
  expanded: boolean
}

const query = ref('')
const searchEl = ref<HTMLInputElement | null>(null)
const treeEl = ref<HTMLElement | null>(null)
const fileList = ref<string[]>([])
const filesLoading = ref(false)
const filesError = ref('')
const expanded = reactive(new Set<string>())

const commits = ref<CommitSummary[]>([])
const historyLoading = ref(false)
const commitsError = ref('')
const selectedHash = ref<string | null>(null)

const diffText = ref('')
const diffBinary = ref(false)
const diffNote = ref('')
const diffPending = ref(false)
const diffRequesting = ref(false)
const diffError = ref('')
const diffRef = ref<InstanceType<typeof DiffView> | null>(null)
const diffNav = ref({ count: 0, index: -1 })

function onDiffNav(v: { count: number; index: number }): void {
  diffNav.value = v
}

const sidePaneEl = ref<HTMLElement | null>(null)
const midPaneEl = ref<HTMLElement | null>(null)

const {
  style: sidePaneStyle,
  resizing: sideResizing,
  widthPx: sideWidthPx,
  onPointerDown: onSideResizeStart,
  onKeyDown: onSideResizeKey,
  reset: resetSideWidth
} = usePaneResize(sidePaneEl, 'gitgui.explorerSideWidth', { min: 168, max: 420, reserve: 520 })

const {
  style: midPaneStyle,
  resizing: midResizing,
  widthPx: midWidthPx,
  onPointerDown: onMidResizeStart,
  onKeyDown: onMidResizeKey,
  reset: resetMidWidth
} = usePaneResize(midPaneEl, 'gitgui.explorerMidWidth', { min: 224, max: 520, reserve: 520 })

// ---------- 逐行归属（blame） ----------
const BL_ROW_H = 28
const midMode = ref<'history' | 'blame'>('history')
const blame = ref<BlameData | null>(null)
const blameLoading = ref(false)
const blameError = ref('')
const blBody = ref<HTMLElement | null>(null)
const blScrollTop = ref(0)
const blViewH = ref(520)
let blameSeq = 0

const BL_TINTS = [
  'color-mix(in srgb, var(--blue) 60%, transparent)',
  'color-mix(in srgb, var(--green) 60%, transparent)',
  'color-mix(in srgb, var(--amber) 60%, transparent)',
  'color-mix(in srgb, var(--type-test) 55%, transparent)',
  'color-mix(in srgb, var(--type-ci) 55%, transparent)',
  'color-mix(in srgb, var(--avatar-5) 55%, transparent)'
]

function tintOf(ln: BlameLine): string {
  if (ln.uncommitted) return 'color-mix(in srgb, var(--amber) 85%, transparent)'
  let h = 0
  for (let i = 0; i < ln.shortHash.length; i++) h = (h * 31 + ln.shortHash.charCodeAt(i)) >>> 0
  return BL_TINTS[h % BL_TINTS.length]
}

const blVisible = computed(() => {
  const all = blame.value?.lines ?? []
  if (!all.length) return []
  const start = Math.max(0, Math.floor(blScrollTop.value / BL_ROW_H) - 10)
  const end = Math.min(all.length, Math.ceil((blScrollTop.value + blViewH.value) / BL_ROW_H) + 10)
  return all.slice(start, end).map((ln, i) => ({ ln, top: (start + i) * BL_ROW_H }))
})

function measureBlame(): void {
  if (blBody.value) blViewH.value = blBody.value.clientHeight
}

function onBlameScroll(e: Event): void {
  blScrollTop.value = (e.target as HTMLElement).scrollTop
}

function fmtBlameDate(iso: string): string {
  if (!iso) return '—'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return '—'
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

function blameTitle(ln: BlameLine): string {
  const who = ln.uncommitted ? '尚未提交的本地改动' : `${ln.author} · ${fmtDate(ln.date)}\n${ln.summary}`
  return `${who}`
}

async function loadBlame(path: string): Promise<void> {
  const seq = ++blameSeq
  blameLoading.value = true
  blameError.value = ''
  try {
    const data = await window.api.blameFile(path)
    if (seq !== blameSeq) return
    blame.value = data
    blScrollTop.value = 0
    if (blBody.value) blBody.value.scrollTop = 0
    void nextTick(measureBlame)
  } catch (e) {
    if (seq !== blameSeq) return
    blame.value = null
    blameError.value = translateError(errText(e))
  } finally {
    if (seq === blameSeq) blameLoading.value = false
  }
}

function setMidMode(m: 'history' | 'blame'): void {
  if (midMode.value === m) return
  resetFull()
  midMode.value = m
  if (m === 'blame' && state.explorerPath) {
    blame.value = null
    void nextTick(measureBlame)
    void loadBlame(state.explorerPath)
  }
}

function clickBlame(ln: BlameLine): void {
  const p = state.explorerPath
  if (!p || !ln.hash) return
  resetFull()
  midMode.value = 'history'
  if (selectedHash.value !== ln.hash) selectedHash.value = ln.hash
  void loadCommitDiff(ln.hash, p)
}

// ---------- 完整文件（历史版本原文） ----------
const fullMode = ref(false)
const fullData = ref<DiffResult | null>(null)
const fullLoading = ref(false)
let fullSeq = 0

function resetFull(): void {
  fullSeq++
  fullMode.value = false
  fullData.value = null
  fullLoading.value = false
}

async function toggleFull(): Promise<void> {
  const c = selectedCommit.value
  const p = state.explorerPath
  if (!c || !p) return
  if (fullMode.value) {
    fullMode.value = false
    return
  }
  fullMode.value = true
  const seq = ++fullSeq
  fullLoading.value = true
  fullData.value = null
  try {
    const res = await window.api.fileAtCommit(c.hash, p)
    if (seq === fullSeq) fullData.value = res
  } catch (e) {
    if (seq === fullSeq) fullData.value = { text: '', binary: false, note: translateError(errText(e)), additions: 0, deletions: 0 }
  } finally {
    if (seq === fullSeq) fullLoading.value = false
  }
}

const isSearching = computed(() => query.value.trim().length > 0)
const selectedPath = computed(() => state.explorerPath)

function compareName(a: string, b: string): number {
  const al = a.toLowerCase()
  const bl = b.toLowerCase()
  if (al !== bl) return al < bl ? -1 : 1
  return a < b ? -1 : a > b ? 1 : 0
}

function splitFile(p: string): { name: string; dir: string } {
  const i = p.lastIndexOf('/')
  return i < 0 ? { name: p, dir: '' } : { name: p.slice(i + 1), dir: p.slice(0, i) }
}

const tree = computed<DirNode>(() => {
  const root: DirNode = { name: '', path: '', dirs: new Map(), files: [] }
  for (const p of fileList.value) {
    const parts = p.split('/')
    let cur = root
    let prefix = ''
    for (let i = 0; i < parts.length - 1; i++) {
      prefix = prefix ? prefix + '/' + parts[i] : parts[i]
      let d = cur.dirs.get(parts[i])
      if (!d) {
        d = { name: parts[i], path: prefix, dirs: new Map(), files: [] }
        cur.dirs.set(parts[i], d)
      }
      cur = d
    }
    const name = parts[parts.length - 1]
    if (name) cur.files.push({ name, path: p })
  }
  return root
})

const rows = computed<TreeRow[]>(() => {
  const q = query.value.trim().toLowerCase()
  if (q) {
    const out: TreeRow[] = []
    for (const p of fileList.value) {
      if (!p.toLowerCase().includes(q)) continue
      const sf = splitFile(p)
      out.push({ kind: 'file', name: sf.name, path: p, dir: sf.dir, depth: 0, expanded: false })
      if (out.length >= 300) break
    }
    return out
  }
  const out: TreeRow[] = []
  const walk = (node: DirNode, depth: number): void => {
    const dirs = [...node.dirs.values()].sort((a, b) => compareName(a.name, b.name))
    for (const d of dirs) {
      const open = expanded.has(d.path)
      out.push({ kind: 'dir', name: d.name, path: d.path, dir: '', depth, expanded: open })
      if (open) walk(d, depth + 1)
    }
    const files = node.files.slice().sort((a, b) => compareName(a.name, b.name))
    for (const f of files) {
      out.push({ kind: 'file', name: f.name, path: f.path, dir: splitFile(f.path).dir, depth, expanded: false })
    }
  }
  walk(tree.value, 0)
  return out
})

const commitRows = computed(() =>
  commits.value.map((c) => {
    const parts = splitTypePrefix(c.subject)
    return { commit: c, code: parts.code, text: parts.text }
  })
)

const selectedCommit = computed(() => commits.value.find((c) => c.hash === selectedHash.value) ?? null)
const selectedParts = computed(() => {
  const c = selectedCommit.value
  if (!c) return { code: null as string | null, text: '' }
  const parts = splitTypePrefix(c.subject)
  return { code: parts.code, text: parts.text }
})

const diffStats = computed(() => {
  let additions = 0
  let deletions = 0
  let inHunk = false
  for (const ln of diffText.value.split(/\r?\n/)) {
    if (ln.startsWith('@@')) {
      inHunk = true
      continue
    }
    if (!inHunk) continue
    if (ln.startsWith('+')) additions++
    else if (ln.startsWith('-')) deletions++
  }
  return { additions, deletions }
})

const emptyText = computed(() => {
  if (filesLoading.value) return '加载中'
  if (filesError.value) return filesError.value
  if (isSearching.value) return '没有匹配的文件'
  return '仓库里没有可显示的文件'
})

function fmtDate(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

function revealAncestors(path: string): void {
  let i = path.indexOf('/')
  while (i > 0) {
    expanded.add(path.slice(0, i))
    i = path.indexOf('/', i + 1)
  }
}

function onRowClick(r: TreeRow): void {
  if (r.kind === 'dir') {
    if (expanded.has(r.path)) expanded.delete(r.path)
    else expanded.add(r.path)
    return
  }
  void selectFile(r.path)
}

function onRowContextMenu(e: MouseEvent, r: TreeRow): void {
  if (r.kind !== 'file') return
  if (selectedPath.value !== r.path) void selectFile(r.path)
  openFileCtxMenu(e, r.path)
}

async function openExplorerFile(): Promise<void> {
  if (!selectedPath.value) return
  try {
    await window.api.openFile(selectedPath.value)
  } catch (e) {
    toast(errText(e), true)
  }
}

const commitsCache = new Map<string, CommitSummary[]>()
const diffCache = new Map<string, DiffResult>()
const commitsInflight = new Map<string, { promise: Promise<CommitSummary[]>; background: boolean }>()
const diffInflight = new Map<string, { promise: Promise<DiffResult>; background: boolean }>()
let hoverPrefetchTimer: number | undefined
let hoverPrefetchPath = ''
let exDiffSlowTimer: number | undefined

function clearExDiffSlowTimer(): void {
  if (exDiffSlowTimer !== undefined) {
    window.clearTimeout(exDiffSlowTimer)
    exDiffSlowTimer = undefined
  }
}

function cacheSet<T>(map: Map<string, T>, key: string, value: T, limit: number): void {
  map.delete(key)
  map.set(key, value)
  if (map.size > limit) {
    const oldest = map.keys().next().value
    if (oldest !== undefined) map.delete(oldest)
  }
}

function fetchFileCommits(path: string, background = false): Promise<CommitSummary[]> {
  const hit = commitsInflight.get(path)
  if (hit && (hit.background || !background)) return hit.promise
  const promise = background
    ? runBackground(() => window.api.fileCommits(path, 200))
    : window.api.fileCommits(path, 200)
  commitsInflight.set(path, { promise, background })
  promise.then(
    () => {
      if (commitsInflight.get(path)?.promise === promise) commitsInflight.delete(path)
    },
    () => {
      if (commitsInflight.get(path)?.promise === promise) commitsInflight.delete(path)
    }
  )
  return promise
}

function fetchCommitDiff(hash: string, path: string, background = false): Promise<DiffResult> {
  const key = path + '\0' + hash
  const cached = diffCache.get(key)
  if (cached) {
    diffCache.delete(key)
    diffCache.set(key, cached)
    return Promise.resolve(cached)
  }
  const hit = diffInflight.get(key)
  if (hit && (hit.background || !background)) return hit.promise
  const promise = background
    ? runBackground(() => window.api.commitFileDiff(hash, path))
    : window.api.commitFileDiff(hash, path)
  diffInflight.set(key, { promise, background })
  promise.then(
    () => {
      if (diffInflight.get(key)?.promise === promise) diffInflight.delete(key)
    },
    () => {
      if (diffInflight.get(key)?.promise === promise) diffInflight.delete(key)
    }
  )
  return promise
}

function cancelHoverPrefetch(): void {
  if (hoverPrefetchTimer !== undefined) {
    window.clearTimeout(hoverPrefetchTimer)
    hoverPrefetchTimer = undefined
  }
  hoverPrefetchPath = ''
  cancelLowPriority()
}

function onRowHover(r: TreeRow): void {
  if (r.kind !== 'file' || r.path === state.explorerPath) return
  if (hoverPrefetchTimer !== undefined) window.clearTimeout(hoverPrefetchTimer)
  hoverPrefetchPath = r.path
  const path = r.path
  hoverPrefetchTimer = window.setTimeout(() => {
    hoverPrefetchTimer = undefined
    if (hoverPrefetchPath !== path || path === state.explorerPath) return
    if (isScrolling()) {
      onRowHover(r)
      return
    }
    if (commitsCache.has(path)) return
    const repoKey = currentKey()
    void fetchFileCommits(path, true)
      .then((list) => {
        if (currentKey() !== repoKey) return
        cacheSet(commitsCache, path, list, 100)
        const first = list[0]
        if (!first) return
        return fetchCommitDiff(first.hash, path, true).then((res) => {
          if (currentKey() === repoKey) cacheSet(diffCache, path + '\0' + first.hash, res, 80)
        })
      })
      .catch(() => {})
  }, 140)
}

let filesSeq = 0
let historySeq = 0
let diffSeq = 0
let loadedKey = ''
let loadedRepo = ''
let stale = false

function currentKey(): string {
  return `${state.status?.path ?? ''}\0${state.status?.head ?? ''}`
}

function clearDataForRepo(): void {
  expanded.clear()
  query.value = ''
  fileList.value = []
  commits.value = []
  selectedHash.value = null
  diffText.value = ''
  diffBinary.value = false
  diffNote.value = ''
  diffPending.value = false
  diffRequesting.value = false
  diffError.value = ''
  commitsError.value = ''
  filesError.value = ''
  commitsCache.clear()
  diffCache.clear()
  commitsInflight.clear()
  diffInflight.clear()
  clearExDiffSlowTimer()
  cancelHoverPrefetch()
  blameSeq++
  blame.value = null
  blameError.value = ''
  blameLoading.value = false
  resetFull()
}

async function loadCommitDiff(hash: string, path: string): Promise<void> {
  const seq = ++diffSeq
  clearExDiffSlowTimer()
  const key = path + '\0' + hash
  const hit = diffCache.get(key)
  if (hit) {
    diffRequesting.value = false
    diffPending.value = false
    diffError.value = ''
    diffText.value = hit.text
    diffBinary.value = hit.binary
    diffNote.value = hit.note ?? ''
    return
  }
  diffPending.value = false
  diffRequesting.value = true
  diffError.value = ''
  exDiffSlowTimer = window.setTimeout(() => {
    exDiffSlowTimer = undefined
    if (seq === diffSeq) diffPending.value = true
  }, 110)
  try {
    const res = await fetchCommitDiff(hash, path)
    cacheSet(diffCache, key, res, 80)
    clearExDiffSlowTimer()
    if (seq !== diffSeq) return
    diffRequesting.value = false
    diffText.value = res.text
    diffBinary.value = res.binary
    diffNote.value = res.note ?? ''
    diffPending.value = false
  } catch (e) {
    clearExDiffSlowTimer()
    if (seq !== diffSeq) return
    diffRequesting.value = false
    diffPending.value = false
    diffText.value = ''
    diffBinary.value = false
    diffNote.value = ''
    diffError.value = translateError(errText(e))
  }
}

async function loadFileHistory(path: string): Promise<void> {
  const seq = ++historySeq
  clearExDiffSlowTimer()
  commitsError.value = ''
  const hit = commitsCache.get(path)
  if (hit) {
    historyLoading.value = false
    commits.value = hit
    selectedHash.value = hit[0]?.hash ?? null
    diffSeq++
    diffText.value = ''
    diffBinary.value = false
    diffNote.value = ''
    diffPending.value = false
    diffRequesting.value = false
    diffError.value = ''
    if (hit[0]) void loadCommitDiff(hit[0].hash, path)
    return
  }
  historyLoading.value = true
  commits.value = []
  selectedHash.value = null
  diffSeq++
  diffText.value = ''
  diffBinary.value = false
  diffNote.value = ''
  diffPending.value = false
  diffRequesting.value = false
  diffError.value = ''
  try {
    const list = await fetchFileCommits(path)
    if (seq !== historySeq) return
    cacheSet(commitsCache, path, list, 100)
    commits.value = list
    selectedHash.value = list[0]?.hash ?? null
    historyLoading.value = false
    if (list[0]) void loadCommitDiff(list[0].hash, path)
  } catch (e) {
    if (seq !== historySeq) return
    historyLoading.value = false
    commitsError.value = translateError(errText(e))
  }
}

function sortedFiles(list: string[]): string[] {
  return list.slice().sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
}

async function selectFile(path: string): Promise<void> {
  if (state.explorerPath === path && !commitsError.value) return
  state.explorerPath = path
  revealAncestors(path)
  await loadFileHistory(path)
}

async function loadTree(): Promise<void> {
  if (!state.status) return
  const key = currentKey()
  const repoPath = state.status.path
  const repoChanged = repoPath !== loadedRepo
  const headChanged = !repoChanged && loadedKey !== '' && loadedKey !== key
  const seq = ++filesSeq
  stale = false
  if (repoChanged) {
    loadedRepo = repoPath
    loadedKey = ''
    clearDataForRepo()
  } else if (headChanged) {
    commitsCache.clear()
    diffCache.clear()
  }
  filesLoading.value = true
  filesError.value = ''
  try {
    const list = sortedFiles(await window.api.files())
    if (seq !== filesSeq) return
    fileList.value = list
    loadedKey = key
    const prev = state.explorerPath
    let pick = prev && list.includes(prev) ? prev : null
    if (!pick) {
      pick =
        list.find((p) => p === 'README.md' || p.toLowerCase() === 'readme.md') ??
        list.find((p) => p === 'package.json') ??
        list[0] ??
        null
    }
    state.explorerPath = pick
    if (pick) {
      revealAncestors(pick)
      void loadFileHistory(pick)
    } else {
      historyLoading.value = false
      commits.value = []
      selectedHash.value = null
      diffText.value = ''
      diffBinary.value = false
      diffNote.value = ''
      diffPending.value = false
      diffRequesting.value = false
    }
  } catch (e) {
    if (seq !== filesSeq) return
    filesError.value = translateError(errText(e))
  } finally {
    if (seq === filesSeq) filesLoading.value = false
  }
}

function selectHash(hash: string): void {
  if (selectedHash.value === hash) return
  selectedHash.value = hash
  if (state.explorerPath) void loadCommitDiff(hash, state.explorerPath)
}

watch(selectedHash, () => {
  diffNav.value = { count: 0, index: -1 }
  resetFull()
})

watch(
  () => [selectedPath.value, state.fsRev] as const,
  ([p]) => {
    resetFull()
    if (midMode.value === 'blame' && p) {
      blame.value = null
      void loadBlame(p)
    }
  }
)

watch(
  () => [state.status?.path ?? '', state.status?.head ?? '', state.fsRev] as const,
  () => {
    if (!state.status) return
    if (state.view === 'explorer') void loadTree()
    else stale = true
  }
)

watch(
  () => state.view,
  (v) => {
    if (v === 'explorer' && state.status && (stale || loadedKey !== currentKey())) void loadTree()
  }
)

watch(
  () => state.explorerStart,
  (s) => {
    if (s !== 'blame') return
    state.explorerStart = ''
    if (midMode.value !== 'blame') {
      midMode.value = 'blame'
      const p = state.explorerPath
      if (p) {
        blame.value = null
        void nextTick(measureBlame)
        void loadBlame(p)
      }
    }
  },
  { immediate: true }
)

const fileRows = computed(() => rows.value.filter((r) => r.kind === 'file'))

function focusSearch(): void {
  searchEl.value?.focus()
  searchEl.value?.select()
}

function onQueryEsc(): void {
  if (query.value) query.value = ''
  else searchEl.value?.blur()
}

function selectFileRow(i: number): void {
  const row = fileRows.value[i]
  if (!row || row.path === state.explorerPath) return
  void selectFile(row.path)
}

function moveFileSelection(delta: number): void {
  const list = fileRows.value
  if (!list.length) return
  const idx = list.findIndex((r) => r.path === state.explorerPath)
  const base = idx < 0 ? 0 : idx
  selectFileRow(Math.min(list.length - 1, Math.max(0, base + delta)))
}

function onWinKey(e: KeyboardEvent): void {
  if (state.view !== 'explorer' || isModalOpen()) return
  if (state.repoMenu || state.branchMenu || state.moreMenu || state.ctxMenu || state.fileCtxMenu) return
  const t = e.target as HTMLElement | null
  const typing = !!t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)
  if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'f') {
    e.preventDefault()
    focusSearch()
    return
  }
  if (e.ctrlKey || e.metaKey) return
  if (e.altKey) {
    if (typing) return
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      diffRef.value?.nextChange()
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      diffRef.value?.prevChange()
    }
    return
  }
  if (typing) return
  const onControl = !!t?.closest('button, select, a, [role="button"]')
  if (e.key === 'Escape') {
    if (query.value) {
      e.preventDefault()
      query.value = ''
    }
    return
  }
  if (e.key === 'Enter') {
    if (onControl) return
    if (selectedPath.value) {
      e.preventDefault()
      void openExplorerFile()
    }
    return
  }
  if (onControl) return
  if (t?.closest('.ex-commits, .bl-body')) return
  const list = fileRows.value
  if (!list.length) return
  const page = Math.max(1, Math.floor((treeEl.value?.clientHeight ?? 400) / 32) - 1)
  if (e.key === 'ArrowDown' || e.key === 'j') {
    e.preventDefault()
    moveFileSelection(1)
  } else if (e.key === 'ArrowUp' || e.key === 'k') {
    e.preventDefault()
    moveFileSelection(-1)
  } else if (e.key === 'PageDown') {
    e.preventDefault()
    moveFileSelection(page)
  } else if (e.key === 'PageUp') {
    e.preventDefault()
    moveFileSelection(-page)
  } else if (e.key === 'Home') {
    e.preventDefault()
    selectFileRow(0)
  } else if (e.key === 'End') {
    e.preventDefault()
    selectFileRow(list.length - 1)
  }
}

onMounted(() => {
  window.addEventListener('resize', measureBlame)
  window.addEventListener('keydown', onWinKey)
  if (state.view === 'explorer' && state.status) void loadTree()
})

onBeforeUnmount(() => {
  window.removeEventListener('resize', measureBlame)
  window.removeEventListener('keydown', onWinKey)
  cancelHoverPrefetch()
  clearExDiffSlowTimer()
  filesSeq++
  historySeq++
  diffSeq++
  blameSeq++
  fullSeq++
})

watch(
  () => [state.explorerPath, query.value] as const,
  () => {
    void nextTick(() => {
      treeEl.value?.querySelector('.ex-row.sel')?.scrollIntoView({ block: 'nearest' })
    })
  }
)
</script>

<template>
  <div class="explorer">
    <aside ref="sidePaneEl" class="ex-side" :style="sidePaneStyle">
      <div class="list-toolbar">
        <div class="search-wrap">
          <Icon name="search" :size="14" class="search-ico" />
          <input
            ref="searchEl"
            v-model="query"
            class="search-input"
            placeholder="搜索文件（Ctrl+F）"
            spellcheck="false"
            @keydown.esc.stop.prevent="onQueryEsc"
          />
          <button v-if="query" class="search-clear" title="清除" @click="query = ''">
            <Icon name="x" :size="12" />
          </button>
        </div>
      </div>
      <div ref="treeEl" class="ex-tree" tabindex="-1" aria-label="仓库文件" @mouseleave="cancelHoverPrefetch()">
        <template v-if="rows.length">
          <div
            v-for="r in rows"
            :key="r.kind + ':' + r.path"
            class="ex-row"
            :class="{ dir: r.kind === 'dir', sel: r.kind === 'file' && selectedPath === r.path, open: r.expanded }"
            :style="{ paddingLeft: 8 + r.depth * 14 + 'px' }"
            :title="r.path"
            @click="onRowClick(r)"
            @mouseenter="onRowHover(r)"
            @contextmenu.prevent.stop="onRowContextMenu($event, r)"
          >
            <template v-if="r.kind === 'dir'">
              <Icon name="chevron-right" :size="11" :stroke="2" class="ex-chev" />
              <img :src="'./file-icons/folder.svg'" class="ex-folder" width="16" height="16" alt="" draggable="false" />
              <span class="ex-name">{{ r.name }}</span>
            </template>
            <template v-else>
              <FileIcon :name="r.name" :size="16" />
              <span class="ex-name">{{ r.name }}</span>
              <span v-if="isSearching" class="ex-path-sub">{{ r.dir }}</span>
            </template>
          </div>
        </template>
        <div v-else class="ex-empty-small">{{ emptyText }}</div>
      </div>
      <div
        class="pane-resizer"
        :class="{ dragging: sideResizing }"
        role="separator"
        aria-orientation="vertical"
        aria-label="调整文件目录宽度"
        :aria-valuenow="sideWidthPx ?? undefined"
        tabindex="0"
        title="拖拽调整文件目录宽度，双击恢复默认"
        @pointerdown="onSideResizeStart"
        @keydown="onSideResizeKey"
        @dblclick="resetSideWidth"
      ></div>
    </aside>

    <section ref="midPaneEl" class="ex-mid" :style="midPaneStyle">
      <div class="ex-col-head">
        <div class="seg ex-seg">
          <button type="button" :class="{ on: midMode === 'history' }" title="按提交查看这个文件的历次改动" @click="setMidMode('history')">
            历史
          </button>
          <button type="button" :class="{ on: midMode === 'blame' }" title="逐行查看最后是谁改的" @click="setMidMode('blame')">
            归属
          </button>
        </div>
        <span class="spacer"></span>
        <span v-if="midMode === 'history' && commits.length" class="ex-col-count">{{ commits.length }} 次提交</span>
        <span v-else-if="midMode === 'blame' && blame && !blame.untracked" class="ex-col-count">{{ blame.lines.length }} 行</span>
      </div>
      <div class="ex-commits">
        <template v-if="selectedPath && commits.length">
          <button
            v-for="row in commitRows"
            :key="row.commit.hash"
            type="button"
            class="ex-crow"
            :class="{ sel: selectedHash === row.commit.hash }"
            :title="row.commit.subject"
            @click="selectHash(row.commit.hash)"
          >
            <div class="ex-crow-top">
              <span v-if="row.code" class="ex-type" :style="typeStyle(row.code)">{{ row.code }}</span>
              <span class="ex-csubj">{{ row.text }}</span>
            </div>
            <div class="ex-cmeta">
              <span class="ex-author">{{ row.commit.author }}</span>
              <span class="ex-dot">·</span>
              <span>{{ fmtDate(row.commit.date) }}</span>
            </div>
          </button>
        </template>
        <div v-else-if="historyLoading" class="ex-empty-small">加载中</div>
        <div v-else-if="commitsError" class="ex-empty-small">{{ commitsError }}</div>
        <div v-else-if="selectedPath" class="ex-empty-small">该文件暂无提交记录</div>
        <div v-else-if="!filesLoading && !filesError" class="ex-empty-small">选择左侧文件查看历史</div>
      </div>
      <div
        class="pane-resizer"
        :class="{ dragging: midResizing }"
        role="separator"
        aria-orientation="vertical"
        aria-label="调整提交列表宽度"
        :aria-valuenow="midWidthPx ?? undefined"
        tabindex="0"
        title="拖拽调整提交列表宽度，双击恢复默认"
        @pointerdown="onMidResizeStart"
        @keydown="onMidResizeKey"
        @dblclick="resetMidWidth"
      ></div>
    </section>

    <section class="ex-diff">
      <template v-if="selectedPath && midMode === 'blame'">
        <div class="ex-blame">
          <div class="ex-bl-head">
            <FileIcon :name="splitFile(selectedPath).name" :size="16" />
            <span class="ex-bl-path" :title="selectedPath">{{ selectedPath }}</span>
            <span class="spacer"></span>
          </div>
          <div v-if="blameLoading" class="ex-empty">
            <span class="spinner"></span><span>正在分析归属</span>
          </div>
          <div v-else-if="blameError" class="ex-empty">{{ blameError }}</div>
          <div v-else-if="blame?.untracked" class="ex-empty">该文件还没有被 Git 跟踪，暂无归属信息</div>
          <div v-else-if="blame && !blame.lines.length" class="ex-empty">空文件，没有可显示的内容</div>
          <div v-else-if="blame" ref="blBody" class="bl-body" @scroll.passive="onBlameScroll">
            <div class="bl-canvas" :style="{ height: blame.lines.length * BL_ROW_H + 'px' }">
              <button
                v-for="r in blVisible"
                :key="r.ln.line"
                type="button"
                class="bl-row"
                :class="{ un: r.ln.uncommitted }"
                :style="{ top: r.top + 'px', '--bl-tint': tintOf(r.ln) }"
                :title="blameTitle(r.ln)"
                @click="clickBlame(r.ln)"
              >
                <span class="bl-no">{{ r.ln.line }}</span>
                <span class="bl-code">{{ r.ln.text || ' ' }}</span>
                <span class="bl-author">
                  <span class="bl-avatar" :style="avatarStyle(r.ln.author)">{{ avatarInitial(r.ln.author) }}</span>
                  <span class="bl-author-name">{{ r.ln.author }}</span>
                </span>
                <span class="bl-date">{{ fmtBlameDate(r.ln.date) }}</span>
                <span class="bl-hash">{{ r.ln.uncommitted ? '未提交' : r.ln.shortHash }}</span>
              </button>
            </div>
          </div>
          <div v-if="blame && blame.truncated" class="bl-trunc">文件较大，仅显示前 {{ blame.lines.length }} 行</div>
        </div>
      </template>
      <template v-else-if="selectedPath">
        <DiffToolbar
          :path="selectedPath"
          :nav="fullMode ? { count: 0, index: -1 } : diffNav"
          :mode="state.diffMode"
          @prev="diffRef?.prevChange()"
          @next="diffRef?.nextChange()"
          @open="openExplorerFile"
        >
          <button
            v-if="selectedCommit"
            class="fv-btn"
            :class="{ on: fullMode }"
            :title="fullMode ? '回到改动对比' : '查看这次提交里该文件的完整内容'"
            @click="toggleFull"
          >
            {{ fullMode ? '看差异' : '完整文件' }}
          </button>
        </DiffToolbar>
        <template v-if="selectedCommit">
          <div class="ex-commit-head">
            <div class="ex-ch-top">
              <span v-if="selectedParts.code" class="ex-type" :style="typeStyle(selectedParts.code)">{{ selectedParts.code }}</span>
              <span class="ex-ch-subj">{{ selectedParts.text }}</span>
            </div>
            <div class="ex-ch-meta">
              <span class="ex-avatar" :style="avatarStyle(selectedCommit.author)">{{ avatarInitial(selectedCommit.author) }}</span>
              <span class="ex-author">{{ selectedCommit.author }}</span>
              <span class="ex-dot">·</span>
              <span>{{ fmtDate(selectedCommit.date) }}</span>
              <span class="ex-hash-pill">{{ selectedCommit.shortHash }}</span>
              <span class="spacer"></span>
              <span class="ex-nums">
                <span class="ex-add" :class="{ zero: !diffStats.additions }">+{{ diffStats.additions }}</span>
                <span class="ex-del" :class="{ zero: !diffStats.deletions }">−{{ diffStats.deletions }}</span>
              </span>
            </div>
          </div>
          <FileContentView
            v-if="fullMode"
            :text="fullData?.text ?? ''"
            :path="selectedPath"
            :binary="fullData?.binary"
            :note="fullData?.note"
            :loading="fullLoading"
          />
          <div v-else-if="diffError" class="ex-empty">{{ diffError }}</div>
          <DiffView
            v-else
            ref="diffRef"
            :text="diffText"
            :mode="state.diffMode"
            :binary="diffBinary"
            :preview-source="{ path: selectedPath, hash: selectedCommit.hash }"
            :note="diffNote"
            :loading="diffPending"
            :pending="diffRequesting"
            :can-hunk="false"
            @nav="onDiffNav"
          />
        </template>
        <div v-else class="ex-empty">
          <template v-if="historyLoading">
            <span class="spinner"></span>
            <span class="ex-empty-title">正在加载提交记录</span>
          </template>
          <template v-else-if="commitsError">{{ commitsError }}</template>
          <template v-else-if="!commits.length">该文件还没有提交记录</template>
          <template v-else>
            <span class="ex-empty-ico"><Icon name="commit" :size="18" :stroke="1.8" /></span>
            <span class="ex-empty-title">选择一条提交查看改动</span>
          </template>
        </div>
      </template>
      <div v-else class="ex-empty">
        <template v-if="filesLoading">
          <span class="spinner"></span>
          <span class="ex-empty-title">正在加载文件列表</span>
        </template>
        <template v-else>
          <span class="ex-empty-ico"><Icon name="file" :size="18" :stroke="1.8" /></span>
          <span class="ex-empty-title">选择一个文件查看历史</span>
        </template>
      </div>
    </section>
  </div>
</template>

<style scoped>
.explorer {
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: flex;
  overflow: hidden;
  background: var(--bg);
}

.ex-side {
  position: relative;
  width: clamp(188px, 19vw, 252px);
  flex: none;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background: var(--sidebar);
  border-right: 1px solid var(--line);
}

.pane-resizer {
  position: absolute;
  top: 0;
  right: -10px;
  bottom: 0;
  width: 10px;
  z-index: 8;
  cursor: col-resize;
  touch-action: none;
}

.pane-resizer::after {
  content: '';
  position: absolute;
  top: 0;
  bottom: 0;
  left: -1px;
  width: 2px;
  background: transparent;
  transition: background 0.12s ease;
}

.pane-resizer:hover::after,
.pane-resizer.dragging::after,
.pane-resizer:focus-visible::after {
  background: rgba(var(--blue-rgb), 0.55);
}

.pane-resizer:focus-visible {
  outline: none;
}

.ex-side .list-toolbar {
  height: 44px;
  padding: 0 12px;
  display: flex;
  align-items: center;
}

.ex-tree {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  scrollbar-gutter: stable;
  padding: 4px 8px 12px;
}

.ex-row {
  height: 30px;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 0 8px;
  border-radius: 6px;
  cursor: default;
  min-width: 0;
  content-visibility: auto;
  contain-intrinsic-size: auto 30px;
  transition: background 0.1s ease;
}

.ex-row:hover {
  background: var(--hover);
}

.ex-row:not(.sel):active {
  background: var(--hover-strong);
}

.ex-row.sel {
  background: var(--sel);
}

.ex-row.sel:hover {
  background: var(--sel-hover);
}

.ex-row.sel:active {
  background: var(--sel-press);
}

.ex-row.sel .ex-name {
  color: var(--ink);
  font-weight: 600;
}

.ex-chev {
  flex: none;
  color: var(--ink-3);
  transition: transform 0.12s ease, color 0.12s ease;
}

.ex-row.open .ex-chev {
  transform: rotate(90deg);
}

.ex-folder {
  flex: none;
  display: block;
  user-select: none;
}

.ex-name {
  flex: 0 1 auto;
  min-width: 0;
  font-size: 13px;
  font-weight: 450;
  color: var(--ink);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.ex-path-sub {
  flex: 1;
  min-width: 0;
  margin-left: 2px;
  font-size: 11.5px;
  color: var(--ink-3);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.ex-mid {
  position: relative;
  width: clamp(212px, 21vw, 280px);
  flex: none;
  min-height: 0;
  display: flex;
  flex-direction: column;
  border-right: 1px solid var(--line);
  background: var(--bg);
}

.ex-col-head {
  height: 44px;
  flex: none;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 0 12px;
  border-bottom: 1px solid var(--line-soft);
}

.ex-col-title {
  font-size: 12px;
  font-weight: 600;
  letter-spacing: 0.1px;
  color: var(--ink-3);
}

.ex-col-count {
  font-size: 11.5px;
  font-weight: 450;
  color: var(--ink-3);
  font-variant-numeric: tabular-nums;
}

.ex-commits {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  padding: 6px 8px 12px;
}

.ex-crow {
  width: 100%;
  max-width: 100%;
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 9px 8px;
  overflow: hidden;
  border-radius: 7px;
  text-align: left;
  content-visibility: auto;
  contain-intrinsic-size: auto 54px;
  transition: background 0.1s ease;
}

.ex-crow:hover {
  background: var(--hover);
}

.ex-crow:not(.sel):active {
  background: var(--hover-strong);
}

.ex-crow.sel {
  background: var(--sel);
}

.ex-crow.sel:hover {
  background: var(--sel-hover);
}

.ex-crow.sel:active {
  background: var(--sel-press);
}

.ex-crow.sel .ex-csubj {
  color: var(--ink);
  font-weight: 600;
}

.ex-crow.sel .ex-cmeta {
  color: var(--ink-3);
}

.ex-crow-top {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  min-width: 0;
  overflow: hidden;
}

.ex-type {
  flex: none;
  height: 17px;
  padding: 0 6px;
  border-radius: 4px;
  display: inline-flex;
  align-items: center;
  font-family: var(--mono);
  font-size: 10.5px;
  font-weight: 500;
  line-height: 1;
}

.ex-csubj {
  flex: 1;
  min-width: 0;
  font-size: 13px;
  font-weight: 450;
  color: var(--ink);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.ex-cmeta {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  font-size: 11.5px;
  color: var(--ink-3);
  white-space: nowrap;
  overflow: hidden;
}

.ex-author {
  overflow: hidden;
  text-overflow: ellipsis;
  min-width: 0;
}

.ex-dot {
  color: var(--ink-4);
  flex: none;
}

.ex-diff {
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: var(--bg);
}

.ex-count {
  flex: none;
  font-size: 12px;
  font-weight: 450;
  color: var(--ink-3);
  white-space: nowrap;
}

.ex-commit-head {
  flex: none;
  padding: 12px 16px 11px;
  border-bottom: 1px solid var(--line-soft);
  display: flex;
  flex-direction: column;
  gap: 5px;
  background: var(--bg);
}

.ex-ch-top {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}

.ex-ch-subj {
  flex: 1;
  min-width: 0;
  font-size: 13px;
  font-weight: 600;
  color: var(--ink);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.ex-ch-meta {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  font-size: 11.5px;
  color: var(--ink-3);
  white-space: nowrap;
  overflow: hidden;
}

.ex-avatar {
  width: 16px;
  height: 16px;
  border-radius: 50%;
  flex: none;
  display: inline-grid;
  place-items: center;
  background: var(--chip-neutral);
  color: var(--ink-2);
  font-size: 9px;
  font-weight: 600;
}

.ex-hash-pill {
  flex: none;
  padding: 0;
  border-radius: 0;
  background: transparent;
  font-family: var(--mono);
  font-size: 11px;
  color: var(--ink-3);
  line-height: 1.45;
}

.spacer {
  flex: 1;
  min-width: 0;
}

.ex-add {
  flex: none;
  color: var(--green);
  font-family: var(--font);
  font-size: 12px;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
}

.ex-del {
  flex: none;
  color: var(--red);
  font-family: var(--font);
  font-size: 12px;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
}

.ex-nums {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: flex-end;
  gap: 5px;
  min-width: 52px;
}

.ex-nums .zero {
  opacity: 0;
}

.ex-empty {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 32px;
  text-align: center;
  color: var(--ink-3);
  font-size: 13px;
}

.ex-empty-ico {
  width: auto;
  height: auto;
  margin-bottom: 2px;
  display: inline-grid;
  place-items: center;
  color: var(--ink-4);
  background: transparent;
}

.ex-empty-title {
  font-size: 13px;
  font-weight: 450;
  color: var(--ink-3);
  line-height: 1.4;
}

.ex-empty-small {
  padding: 36px 16px;
  text-align: center;
  color: var(--ink-3);
  font-size: 12.5px;
  line-height: 1.6;
}

.ex-seg button {
  width: auto;
  padding: 0 10px;
  font-size: 12px;
  font-weight: 500;
}

/* ---------- 逐行归属 ---------- */

.ex-blame {
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background: var(--bg);
}

.ex-bl-head {
  flex: none;
  height: 44px;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 14px 0 16px;
  border-bottom: 1px solid var(--line-soft);
}

.ex-bl-path {
  flex: 0 1 auto;
  min-width: 0;
  font-family: var(--mono);
  font-size: 12px;
  font-weight: 500;
  color: var(--ink);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.bl-body {
  flex: 1;
  min-height: 0;
  overflow: auto;
}

.bl-canvas {
  position: relative;
  width: 100%;
  min-width: 480px;
}

.bl-row {
  position: absolute;
  left: 0;
  right: 0;
  height: 28px;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 12px 0 0;
  text-align: left;
  border-bottom: none;
  transition: background 0.08s ease;
}

.bl-row::before {
  content: '';
  position: absolute;
  left: 0;
  top: 0;
  bottom: 0;
  width: 2px;
  background: var(--bl-tint);
}

.bl-row:hover {
  background: var(--soft);
}

.bl-row:active {
  background: var(--soft-2);
}

.bl-row.un {
  background: rgba(var(--amber-rgb), 0.05);
}

.bl-no {
  flex: none;
  width: 46px;
  padding-right: 8px;
  text-align: right;
  font-family: var(--mono);
  font-size: 11px;
  color: var(--ink-4);
  font-variant-numeric: tabular-nums;
}

.bl-code {
  flex: 1;
  min-width: 0;
  font-family: var(--mono);
  font-size: 12px;
  color: var(--ink);
  white-space: pre;
  overflow: hidden;
  text-overflow: ellipsis;
  font-variant-ligatures: none;
}

.bl-row.un .bl-code {
  color: var(--ink-2);
}

.bl-author {
  flex: none;
  width: 96px;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  font-size: 11.5px;
  color: var(--ink-2);
  white-space: nowrap;
  overflow: hidden;
}

.bl-avatar {
  flex: none;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  display: inline-grid;
  place-items: center;
  font-size: 9px;
  font-weight: 600;
}

.bl-author-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}

.bl-date {
  flex: none;
  width: 72px;
  font-size: 11px;
  color: var(--ink-3);
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}

.bl-hash {
  flex: none;
  width: 52px;
  text-align: right;
  font-family: var(--mono);
  font-size: 10.5px;
  color: var(--ink-3);
  white-space: nowrap;
}

.bl-row.un .bl-hash {
  font-family: var(--font);
  color: var(--amber);
}

.bl-trunc {
  flex: none;
  padding: 7px 16px;
  font-size: 11.5px;
  color: var(--ink-3);
  border-top: 1px solid var(--line-soft);
  background: var(--bg);
}
</style>