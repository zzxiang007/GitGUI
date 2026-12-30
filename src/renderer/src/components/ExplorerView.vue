<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import type { CommitSummary, DiffResult } from '@shared/types'
import { errText, state, toast } from '../store'
import { splitTypePrefix, typeStyle } from '../commitTypes'
import { avatarInitial, avatarStyle } from '../avatar'
import Icon from './Icon.vue'
import FileIcon from './FileIcon.vue'
import DiffView from './DiffView.vue'
import DiffToolbar from './DiffToolbar.vue'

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
const diffError = ref('')
const diffRef = ref<InstanceType<typeof DiffView> | null>(null)
const diffNav = ref({ count: 0, index: -1 })

function onDiffNav(v: { count: number; index: number }): void {
  diffNav.value = v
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
  if (filesLoading.value) return '加载中…'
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

function cacheSet<T>(map: Map<string, T>, key: string, value: T, limit: number): void {
  map.delete(key)
  map.set(key, value)
  if (map.size > limit) {
    const oldest = map.keys().next().value
    if (oldest !== undefined) map.delete(oldest)
  }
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
  diffError.value = ''
  commitsError.value = ''
  filesError.value = ''
  commitsCache.clear()
  diffCache.clear()
}

async function loadCommitDiff(hash: string, path: string): Promise<void> {
  const seq = ++diffSeq
  const key = path + '\0' + hash
  const hit = diffCache.get(key)
  if (hit) {
    diffPending.value = false
    diffError.value = ''
    diffText.value = hit.text
    diffBinary.value = hit.binary
    diffNote.value = hit.note ?? ''
    return
  }
  diffPending.value = true
  diffError.value = ''
  diffText.value = ''
  diffBinary.value = false
  diffNote.value = ''
  try {
    const res = await window.api.commitFileDiff(hash, path)
    cacheSet(diffCache, key, res, 80)
    if (seq !== diffSeq) return
    diffText.value = res.text
    diffBinary.value = res.binary
    diffNote.value = res.note ?? ''
    diffPending.value = false
  } catch (e) {
    if (seq !== diffSeq) return
    diffPending.value = false
    diffText.value = ''
    diffBinary.value = false
    diffNote.value = ''
    diffError.value = errText(e)
  }
}

async function loadFileHistory(path: string): Promise<void> {
  const seq = ++historySeq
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
  diffError.value = ''
  try {
    const list = await window.api.fileCommits(path, 200)
    if (seq !== historySeq) return
    cacheSet(commitsCache, path, list, 100)
    commits.value = list
    selectedHash.value = list[0]?.hash ?? null
    historyLoading.value = false
    if (list[0]) void loadCommitDiff(list[0].hash, path)
  } catch (e) {
    if (seq !== historySeq) return
    historyLoading.value = false
    commitsError.value = errText(e)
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
      await loadFileHistory(pick)
    } else {
      historyLoading.value = false
      commits.value = []
      selectedHash.value = null
      diffText.value = ''
      diffBinary.value = false
      diffNote.value = ''
      diffPending.value = false
    }
  } catch (e) {
    if (seq !== filesSeq) return
    filesError.value = errText(e)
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
})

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

onMounted(() => {
  if (state.view === 'explorer' && state.status) void loadTree()
})

onBeforeUnmount(() => {
  filesSeq++
  historySeq++
  diffSeq++
})
</script>

<template>
  <div class="explorer">
    <aside class="ex-side">
      <div class="list-toolbar">
        <div class="search-wrap">
          <Icon name="search" :size="14" class="search-ico" />
          <input v-model="query" class="search-input" placeholder="搜索文件" spellcheck="false" />
          <button v-if="query" class="search-clear" title="清除" @click="query = ''">
            <Icon name="x" :size="12" />
          </button>
        </div>
      </div>
      <div class="ex-tree">
        <template v-if="rows.length">
          <div
            v-for="r in rows"
            :key="r.kind + ':' + r.path"
            class="ex-row"
            :class="{ dir: r.kind === 'dir', sel: r.kind === 'file' && selectedPath === r.path, open: r.expanded }"
            :style="{ paddingLeft: 8 + r.depth * 14 + 'px' }"
            :title="r.path"
            @click="onRowClick(r)"
          >
            <template v-if="r.kind === 'dir'">
              <Icon name="chevron-right" :size="11" :stroke="2" class="ex-chev" />
              <Icon name="folder" :size="14" class="ex-folder" />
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
    </aside>

    <section class="ex-mid">
      <div class="ex-col-head">
        <span class="ex-col-title">文件历史</span>
        <span v-if="commits.length" class="ex-col-count">{{ commits.length }}</span>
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
        <div v-else-if="historyLoading" class="ex-empty-small">加载中…</div>
        <div v-else-if="commitsError" class="ex-empty-small">{{ commitsError }}</div>
        <div v-else-if="selectedPath" class="ex-empty-small">该文件暂无提交记录</div>
        <div v-else-if="!filesLoading && !filesError" class="ex-empty-small">选择左侧文件查看历史</div>
      </div>
    </section>

    <section class="ex-diff">
      <template v-if="selectedPath">
        <DiffToolbar
          :path="selectedPath"
          :nav="diffNav"
          :mode="state.diffMode"
          @prev="diffRef?.prevChange()"
          @next="diffRef?.nextChange()"
          @open="openExplorerFile"
        >
          <span v-if="commits.length" class="ex-count">{{ commits.length }} 次提交</span>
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
              <span v-if="diffStats.additions" class="ex-add">+{{ diffStats.additions }}</span>
              <span v-if="diffStats.deletions" class="ex-del">−{{ diffStats.deletions }}</span>
            </div>
          </div>
          <div v-if="diffError" class="ex-empty">{{ diffError }}</div>
          <DiffView
            v-else
            ref="diffRef"
            :text="diffText"
            :mode="state.diffMode"
            :binary="diffBinary"
            :preview-source="{ path: selectedPath, hash: selectedCommit.hash }"
            :note="diffNote"
            :loading="diffPending"
            :can-hunk="false"
            @nav="onDiffNav"
          />
        </template>
        <div v-else class="ex-empty">
          <template v-if="historyLoading">正在加载…</template>
          <template v-else-if="commitsError">{{ commitsError }}</template>
          <template v-else-if="!commits.length">该文件还没有提交记录</template>
          <template v-else>
            <span class="ex-empty-ico"><Icon name="commit" :size="18" :stroke="1.8" /></span>
            <span class="ex-empty-title">选择一条提交查看改动</span>
          </template>
        </div>
      </template>
      <div v-else class="ex-empty">
        <template v-if="filesLoading">正在加载…</template>
        <template v-else>
          <span class="ex-empty-ico"><Icon name="file" :size="18" :stroke="1.8" /></span>
          <span class="ex-empty-title">选择一个文件查看历史</span>
          <span class="ex-empty-sub">在左侧文件树中选择，或搜索文件名定位</span>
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
  background: #fff;
}

.ex-side {
  width: clamp(196px, 21vw, 276px);
  flex: none;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background: var(--sidebar);
  border-right: 1px solid var(--line);
}

.ex-tree {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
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
  transition: background 0.1s ease;
}

.ex-row:hover {
  background: rgba(0, 0, 0, 0.045);
}

.ex-row:not(.sel):active {
  background: rgba(0, 0, 0, 0.075);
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
  color: var(--blue);
  transition: color 0.12s ease;
}

.ex-name {
  flex: 0 1 auto;
  min-width: 0;
  font-size: 13px;
  font-weight: 500;
  color: var(--ink-2);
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
  width: clamp(216px, 23vw, 306px);
  flex: none;
  min-height: 0;
  display: flex;
  flex-direction: column;
  border-right: 1px solid var(--line);
  background: #fff;
}

.ex-col-head {
  height: 40px;
  flex: none;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 0 16px;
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
  font-weight: 400;
  color: var(--ink-3);
  font-variant-numeric: tabular-nums;
}

.ex-commits {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  padding: 8px 8px 12px;
}

.ex-crow {
  width: 100%;
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 10px 8px;
  border-radius: 8px;
  text-align: left;
  transition: background 0.1s ease;
}

.ex-crow:hover {
  background: rgba(0, 0, 0, 0.045);
}

.ex-crow:not(.sel):active {
  background: rgba(0, 0, 0, 0.075);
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
  min-width: 0;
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
  font-weight: 500;
  color: var(--ink);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.ex-cmeta {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  font-size: 12px;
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
  background: #fff;
}

.ex-count {
  flex: none;
  font-size: 12px;
  font-weight: 400;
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
  background: #fff;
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
  font-size: 13.5px;
  font-weight: 600;
  color: var(--ink);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.ex-ch-meta {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  font-size: 12px;
  color: var(--ink-3);
  white-space: nowrap;
  overflow: hidden;
}

.ex-avatar {
  width: 18px;
  height: 18px;
  border-radius: 50%;
  flex: none;
  display: inline-grid;
  place-items: center;
  background: rgba(0, 0, 0, 0.06);
  color: var(--ink-2);
  font-size: 10px;
  font-weight: 700;
}

.ex-hash-pill {
  flex: none;
  padding: 1px 6px;
  border-radius: 5px;
  background: rgba(0, 0, 0, 0.055);
  font-family: var(--mono);
  font-size: 11px;
  color: var(--ink-2);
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

.ex-empty {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 4px;
  padding: 32px;
  text-align: center;
  color: var(--ink-3);
  font-size: 13px;
}

.ex-empty-ico {
  width: 48px;
  height: 48px;
  margin-bottom: 10px;
  border-radius: 50%;
  display: inline-grid;
  place-items: center;
  color: var(--ink-3);
  background: var(--sidebar);
  box-shadow: inset 0 0 0 0.5px rgba(0, 0, 0, 0.05);
}

.ex-empty-title {
  font-size: 14px;
  font-weight: 600;
  color: var(--ink-2);
  line-height: 1.4;
}

.ex-empty-sub {
  font-size: 12px;
  color: var(--ink-3);
  line-height: 1.5;
}

.ex-empty-small {
  padding: 36px 16px;
  text-align: center;
  color: var(--ink-3);
  font-size: 12.5px;
  line-height: 1.6;
}
</style>