<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { BranchCompare, CompareFile, DiffResult } from '@shared/types'
import { state, closeCompare, doMergeBranch, loadBranches, loadRemoteRefs, errText, isScrolling } from '../store'
import { runBackground } from '../gitQueue'
import { translateError } from '../errors'
import DiffToolbar from './DiffToolbar.vue'
import DiffView from './DiffView.vue'
import FileIcon from './FileIcon.vue'
import Icon from './Icon.vue'

const base = ref(state.compare?.base ?? '')
const head = ref(state.compare?.head ?? '')
const q = ref('')
const loading = ref(true)
const error = ref('')
const data = ref<BranchCompare | null>(null)
const selectedPath = ref('')
const diffText = ref('')
const diffBinary = ref(false)
const diffNote = ref('')
const diffLoading = ref(false)
const diffRequesting = ref(false)
const diffNav = ref({ count: 0, index: -1 })
const diffRef = ref<InstanceType<typeof DiffView> | null>(null)
const searchEl = ref<HTMLInputElement | null>(null)

let compareToken = 0
let diffToken = 0
let diffSlowTimer: number | undefined
const fileDiffCache = new Map<string, DiffResult>()
const fileDiffInflight = new Map<string, { promise: Promise<DiffResult>; background: boolean }>()
let hoverTimer: number | undefined
let hoverPath = ''

function clearDiffSlowTimer(): void {
  if (diffSlowTimer !== undefined) {
    window.clearTimeout(diffSlowTimer)
    diffSlowTimer = undefined
  }
}

function fileDiffKey(b: string, h: string, path: string): string {
  return `${b}\0${h}\0${path}`
}

function fetchFileDiff(b: string, h: string, path: string, mergeBase?: string, background = false): Promise<DiffResult> {
  const key = fileDiffKey(b, h, path)
  const hit = fileDiffCache.get(key)
  if (hit) {
    fileDiffCache.delete(key)
    fileDiffCache.set(key, hit)
    return Promise.resolve(hit)
  }
  const inflight = fileDiffInflight.get(key)
  if (inflight && (inflight.background || !background)) return inflight.promise
  const request = (): Promise<DiffResult> => window.api.compareFileDiff(b, h, path, mergeBase)
  const promise = (background ? runBackground(request) : request()).then((res) => {
    fileDiffCache.set(key, res)
    if (fileDiffCache.size > 80) {
      const oldest = fileDiffCache.keys().next().value
      if (oldest) fileDiffCache.delete(oldest)
    }
    return res
  })
  fileDiffInflight.set(key, { promise, background })
  promise.then(
    () => {
      if (fileDiffInflight.get(key)?.promise === promise) fileDiffInflight.delete(key)
    },
    () => {
      if (fileDiffInflight.get(key)?.promise === promise) fileDiffInflight.delete(key)
    }
  )
  return promise
}

function hoverFile(path: string): void {
  if (path === selectedPath.value) return
  if (hoverTimer !== undefined) window.clearTimeout(hoverTimer)
  hoverPath = path
  hoverTimer = window.setTimeout(() => {
    hoverTimer = undefined
    if (hoverPath !== path || path === selectedPath.value || !data.value) return
    if (isScrolling()) {
      hoverFile(path)
      return
    }
    void fetchFileDiff(base.value, head.value, path, data.value.mergeBase, true).catch(() => {})
  }, 100)
}

function cancelHoverTimer(): void {
  if (hoverTimer !== undefined) {
    window.clearTimeout(hoverTimer)
    hoverTimer = undefined
  }
  hoverPath = ''
}

watch(
  () => state.compare,
  (c) => {
    if (!c) return
    base.value = c.base
    head.value = c.head
    q.value = ''
    selectedPath.value = ''
    void load()
  }
)

const options = computed(() => {
  const locals = state.branches.map((b) => b.name)
  const remotes = state.remoteBranches.map((b) => b.fullName)
  return [
    { group: '本地分支', items: locals },
    { group: '远程分支', items: remotes }
  ]
})

const validPair = computed(() => !!base.value && !!head.value && base.value !== head.value)

function onPairChange(): void {
  void load()
}

function swapPair(): void {
  if (base.value === 'HEAD' || !base.value || !head.value) return
  const oldBase = base.value
  base.value = head.value
  head.value = oldBase
  onPairChange()
}

const files = computed(() => data.value?.files ?? [])

const shownFiles = computed(() => {
  const k = q.value.trim().toLowerCase()
  const list = k ? files.value.filter((f) => f.path.toLowerCase().includes(k)) : files.value
  return list.map((f) => {
    const sp = splitPath(f.path)
    return { ...f, name: sp.name, dir: sp.dir }
  })
})

const selectedFile = computed<CompareFile | null>(() => files.value.find((f) => f.path === selectedPath.value) ?? null)

const totalAdd = computed(() => files.value.reduce((n, f) => n + f.additions, 0))
const totalDel = computed(() => files.value.reduce((n, f) => n + f.deletions, 0))

const canMergeIntoCurrent = computed(() => {
  const st = state.status
  if (!st || st.detached || !st.branch || !validPair.value) return false
  return base.value === st.branch
})

const mergeDisabledHint = computed(() => {
  const st = state.status
  if (!st || st.detached || !st.branch) return '当前处于游离 HEAD，不能合并分支'
  return `当前在「${st.branch}」，合并只能合入当前所在分支；切到「${base.value}」后可合并`
})

const mergeBlockedReason = computed(() => {
  if (!data.value) return loading.value ? '正在对比' : ''
  if (data.value.ahead === 0) return `${head.value} 没有需要合入 ${base.value} 的新提交`
  const st = state.status
  if (st?.pending) return '当前还有未完成的合并，先收尾再合并'
  if (st && st.staged.length + st.unstaged.length > 0) return '当前有未提交的改动，请先提交后再合并'
  return ''
})

function splitPath(p: string): { name: string; dir: string } {
  const i = p.lastIndexOf('/')
  return i < 0 ? { name: p, dir: '' } : { name: p.slice(i + 1), dir: p.slice(0, i) }
}

function statusText(s: string): string {
  switch (s) {
    case 'A':
      return '新增'
    case 'D':
      return '删除'
    case 'R':
      return '重命名'
    case 'C':
      return '复制'
    default:
      return '修改'
  }
}

async function load(): Promise<void> {
  const tok = ++compareToken
  diffToken++
  clearDiffSlowTimer()
  cancelHoverTimer()
  fileDiffCache.clear()
  fileDiffInflight.clear()
  diffLoading.value = false
  diffRequesting.value = false
  data.value = null
  error.value = ''
  diffText.value = ''
  diffNote.value = ''
  diffBinary.value = false
  diffNav.value = { count: 0, index: -1 }
  if (!validPair.value) {
    loading.value = false
    return
  }
  loading.value = true
  try {
    const res = await window.api.compareBranches(base.value, head.value)
    if (tok !== compareToken) return
    data.value = res
    const keep = res.files.find((f) => f.path === selectedPath.value)
    await selectFile(keep ? keep.path : (res.files[0]?.path ?? ''))
  } catch (e) {
    if (tok !== compareToken) return
    data.value = null
    error.value = translateError(errText(e))
  } finally {
    if (tok === compareToken) loading.value = false
  }
}

async function selectFile(path: string): Promise<void> {
  selectedPath.value = path
  const tok = ++diffToken
  clearDiffSlowTimer()
  diffNav.value = { count: 0, index: -1 }
  if (!path) {
    diffLoading.value = false
    diffRequesting.value = false
    diffText.value = ''
    diffBinary.value = false
    diffNote.value = ''
    return
  }
  const b = base.value
  const h = head.value
  const mergeBase = data.value?.mergeBase
  diffLoading.value = false
  diffRequesting.value = true
  diffSlowTimer = window.setTimeout(() => {
    diffSlowTimer = undefined
    if (tok === diffToken) diffLoading.value = true
  }, 110)
  try {
    const res: DiffResult = await fetchFileDiff(b, h, path, mergeBase)
    clearDiffSlowTimer()
    if (tok !== diffToken) return
    diffRequesting.value = false
    diffText.value = res.text
    diffBinary.value = res.binary
    diffNote.value = res.note || ''
  } catch (e) {
    clearDiffSlowTimer()
    if (tok !== diffToken) return
    diffRequesting.value = false
    diffNote.value = translateError(errText(e))
  } finally {
    if (tok === diffToken) diffLoading.value = false
  }
}

function onNav(v: { count: number; index: number }): void {
  diffNav.value = v
}

function focusSearch(): void {
  searchEl.value?.focus()
  searchEl.value?.select()
}

function onSearchEsc(e: KeyboardEvent): void {
  e.preventDefault()
  e.stopPropagation()
  if (q.value) {
    q.value = ''
    focusSearch()
    return
  }
  closeCompare()
}

function moveFile(delta: number): void {
  const list = shownFiles.value
  if (!list.length) return
  const idx = list.findIndex((f) => f.path === selectedPath.value)
  const baseIdx = idx < 0 ? 0 : idx
  const next = list[Math.min(list.length - 1, Math.max(0, baseIdx + delta))]
  if (next && next.path !== selectedPath.value) void selectFile(next.path)
}

function onWinKey(e: KeyboardEvent): void {
  if (!state.compare) return
  if (state.confirmReq || state.cloneModal || state.statsOpen || state.folderPickerTarget || state.conflictPayload) return
  if (state.ctxMenu || state.fileCtxMenu) return
  const t = e.target as HTMLElement | null
  const tag = t?.tagName ?? ''
  const typing = tag === 'INPUT' || tag === 'TEXTAREA' || !!t?.isContentEditable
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
  if (e.key === 'Escape') {
    e.preventDefault()
    closeCompare()
    return
  }
  if (tag === 'SELECT') return
  const list = shownFiles.value
  if (!list.length) return
  const page = Math.max(1, Math.floor((document.querySelector('.cmp-list')?.clientHeight ?? 360) / 38) - 1)
  let delta = 0
  if (e.key === 'ArrowDown' || e.key === 'j') delta = 1
  else if (e.key === 'ArrowUp' || e.key === 'k') delta = -1
  else if (e.key === 'PageDown') delta = page
  else if (e.key === 'PageUp') delta = -page
  else if (e.key === 'Home') delta = -list.length
  else if (e.key === 'End') delta = list.length
  if (!delta) return
  e.preventDefault()
  moveFile(delta)
}

function mergeNow(): void {
  if (!canMergeIntoCurrent.value || state.busy || mergeBlockedReason.value) return
  const target = head.value
  closeCompare()
  void doMergeBranch(target)
}

onMounted(async () => {
  window.addEventListener('keydown', onWinKey)
  if (!state.branches.length) void loadBranches()
  if (!state.remoteBranches.length) void loadRemoteRefs()
  await load()
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onWinKey)
  clearDiffSlowTimer()
  cancelHoverTimer()
})
</script>

<template>
  <div v-if="state.compare" class="overlay">
    <div class="dialog cmp-dialog">
      <div class="dialog-head cmp-head">
        <div class="dialog-title">对比分支</div>
        <button class="icon-btn" title="关闭" @click="closeCompare">
          <Icon name="x" :size="15" />
        </button>
      </div>
      <div class="cmp-pickers">
        <label class="cmp-pick">
          <span class="cmp-pick-label">基准</span>
          <select v-model="base" class="cmp-select" aria-label="基准分支" @change="onPairChange">
            <option v-if="base === 'HEAD'" value="HEAD">当前提交（HEAD）</option>
            <optgroup v-for="g in options" :key="g.group" :label="g.group">
              <option v-for="name in g.items" :key="name" :value="name">{{ name }}</option>
            </optgroup>
          </select>
        </label>
        <button
          class="cmp-swap"
          :disabled="base === 'HEAD'"
          :title="base === 'HEAD' ? '当前提交不能作为对比对象' : '交换基准与对比'"
          @click="swapPair"
        >
          <Icon name="compare" :size="15" />
        </button>
        <label class="cmp-pick">
          <span class="cmp-pick-label">对比</span>
          <select v-model="head" class="cmp-select" aria-label="对比分支" @change="onPairChange">
            <optgroup v-for="g in options" :key="g.group" :label="g.group">
              <option v-for="name in g.items" :key="name" :value="name">{{ name }}</option>
            </optgroup>
          </select>
        </label>
        <span class="cmp-spacer"></span>
        <div v-if="data && validPair" class="cmp-stats">
          <span class="cmp-chip" :title="`${head} 独有、尚未进入 ${base} 的提交`">领先 <b>{{ data.ahead }}</b> 个提交</span>
          <span class="cmp-chip" :title="`${base} 独有、${head} 还没有的提交`">落后 <b>{{ data.behind }}</b> 个提交</span>
          <span v-if="files.length" class="cmp-chip">
            <b>{{ files.length }}</b> 个文件
            <span v-if="totalAdd" class="add">+{{ totalAdd }}</span>
            <span v-if="totalDel" class="del">−{{ totalDel }}</span>
          </span>
        </div>
      </div>
      <div v-if="!validPair" class="cmp-banner">请选择两个不同的分支</div>
      <div v-else-if="error" class="cmp-banner err">{{ error }}</div>
      <div v-else-if="data && files.length && !q" class="cmp-banner">
        <template v-if="data.fallback">两个分支没有共同历史，按两端直接比较</template>
        <template v-else>
          以下列出「{{ head }}」自分叉点以来的全部改动，也就是合并进「{{ base }}」会带入的内容
          <template v-if="data.behind">；「{{ base }}」另有 {{ data.behind }} 个提交是「{{ head }}」没有的</template>
        </template>
      </div>
      <div class="cmp-body">
        <aside class="cmp-files">
          <div class="cmp-search-wrap">
            <Icon name="search" :size="13" class="cmp-search-ico" />
            <input
              ref="searchEl"
              v-model="q"
              class="cmp-search"
              placeholder="筛选文件（Ctrl+F）"
              spellcheck="false"
              @keydown.esc="onSearchEsc"
            />
            <button v-if="q" class="cmp-search-clear" title="清除" @click="q = ''">
              <Icon name="x" :size="12" />
            </button>
          </div>
          <div class="cmp-list">
            <button
              v-for="f in shownFiles"
              :key="f.path"
              class="cmp-file"
              :class="{ on: f.path === selectedPath }"
              :title="f.path"
              @click="selectFile(f.path)"
              @mouseenter="hoverFile(f.path)"
            >
              <FileIcon :name="f.name" :size="17" />
              <span class="cmp-file-text">
                <span class="cmp-file-name">{{ f.name }}</span>
                <span v-if="f.dir" class="cmp-file-dir">{{ f.dir }}</span>
              </span>
              <span class="cmp-file-nums">
                <span class="add" :class="{ zero: !f.additions }">+{{ f.additions }}</span>
                <span class="del" :class="{ zero: !f.deletions }">−{{ f.deletions }}</span>
              </span>
              <span v-if="f.status !== 'M'" class="cmp-st" :class="'st-' + f.status">{{ statusText(f.status) }}</span>
            </button>
            <div v-if="loading" class="cmp-list-empty">
              <span class="spinner"></span><span>正在对比</span>
            </div>
            <div v-else-if="error" class="cmp-list-empty">对比失败</div>
            <div v-else-if="!files.length && validPair" class="cmp-list-empty">
              {{ data?.fallback ? '两个分支没有文件差异' : '两个分支内容一致，没有差异' }}
            </div>
            <div v-else-if="!shownFiles.length" class="cmp-list-empty">没有匹配的文件</div>
          </div>
        </aside>
        <section class="cmp-diff">
          <template v-if="selectedFile">
            <DiffToolbar
              :path="selectedFile.path"
              :nav="diffNav"
              :mode="state.diffMode"
              hide-open
              @prev="diffRef?.prevChange()"
              @next="diffRef?.nextChange()"
            >
              <span class="cmp-tb-nums">
                <span class="add" :class="{ zero: !selectedFile.additions }">+{{ selectedFile.additions }}</span>
                <span class="del" :class="{ zero: !selectedFile.deletions }">−{{ selectedFile.deletions }}</span>
              </span>
            </DiffToolbar>
            <DiffView
              ref="diffRef"
              :text="diffText"
              :mode="state.diffMode"
              :binary="diffBinary"
              :note="diffNote"
              :loading="diffLoading"
              :pending="diffRequesting"
              :can-hunk="false"
              @nav="onNav"
            />
          </template>
          <div v-else class="cmp-diff-empty">
            <template v-if="loading">正在对比</template>
            <template v-else-if="validPair && data && !files.length">没有可看的差异</template>
            <template v-else-if="validPair && !error">选择左侧文件查看具体改动</template>
          </div>
        </section>
      </div>
      <div class="cmp-foot">
        <template v-if="canMergeIntoCurrent">
          <span class="cmp-foot-hint">{{ mergeBlockedReason || `确认差异后，可直接把「${head}」合并进当前分支「${base}」` }}</span>
          <button
            class="btn-primary"
            :disabled="state.busy || !!mergeBlockedReason || loading"
            :title="mergeBlockedReason"
            @click="mergeNow"
          >
            合并 {{ head }} 到 {{ base }}
          </button>
        </template>
        <span v-else-if="!validPair" class="cmp-foot-hint">请选择两个不同的分支</span>
        <span v-else class="cmp-foot-hint">{{ mergeDisabledHint }}</span>
        <button class="btn-ghost" @click="closeCompare">关闭</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.cmp-dialog {
  width: min(1080px, calc(100vw - 40px));
  height: min(700px, calc(100vh - 48px));
  display: flex;
  flex-direction: column;
}

.cmp-head {
  height: 48px;
  flex: none;
  padding: 0 8px 0 18px;
  align-items: center;
}

.cmp-pickers {
  flex: none;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 12px 16px;
}

.cmp-pick {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.cmp-pick-label {
  flex: none;
  font-size: 12px;
  color: var(--ink-3);
}

.cmp-select {
  height: 28px;
  min-width: 140px;
  max-width: 220px;
  padding: 0 8px;
  border-radius: 6px;
  border: 1px solid transparent;
  background: var(--soft);
  font-family: var(--font);
  font-size: 12.5px;
  font-weight: 500;
  color: var(--ink);
  cursor: pointer;
  transition: background 0.12s ease, border-color 0.12s ease, box-shadow 0.12s ease;
}

.cmp-select:hover {
  background: var(--hover);
}

.cmp-select:focus {
  background: var(--field);
  border-color: var(--blue);
  box-shadow: 0 0 0 3px var(--blue-ring);
  outline: none;
}

.cmp-swap {
  flex: none;
  width: 26px;
  height: 26px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--ink-3);
  cursor: pointer;
  transition: background-color 0.12s ease, color 0.12s ease;
}

.cmp-swap:hover:not(:disabled) {
  background: var(--soft);
  color: var(--ink);
}

.cmp-swap:focus-visible {
  outline: none;
  box-shadow: 0 0 0 3px var(--blue-ring);
}

.cmp-swap:disabled {
  opacity: 0.35;
  cursor: default;
}

.cmp-spacer {
  flex: 1;
  min-width: 0;
}

.cmp-stats {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: none;
}

.cmp-chip {
  height: auto;
  padding: 0;
  border-radius: 0;
  background: transparent;
  font-size: 11.5px;
  color: var(--ink-3);
  display: inline-flex;
  align-items: center;
  gap: 4px;
  white-space: nowrap;
}

.cmp-chip b {
  font-family: var(--mono);
  font-weight: 500;
  color: var(--ink-2);
}

.cmp-chip .add,
.cmp-tb-nums .add,
.cmp-file-nums .add {
  font-family: var(--mono);
  font-size: 11px;
  color: var(--green);
}

.cmp-chip .del,
.cmp-tb-nums .del,
.cmp-file-nums .del {
  font-family: var(--mono);
  font-size: 11px;
  color: var(--red);
}

.cmp-banner {
  flex: none;
  margin: 0 16px 10px;
  padding: 7px 10px;
  border-radius: 6px;
  background: var(--well);
  font-size: 11.5px;
  line-height: 1.5;
  color: var(--ink-3);
}

.cmp-banner.err {
  background: var(--red-tint);
  color: var(--red);
}

.cmp-body {
  flex: 1;
  min-height: 0;
  display: flex;
  border-top: 1px solid var(--line-soft);
}

.cmp-files {
  flex: none;
  width: clamp(220px, 26%, 280px);
  min-height: 0;
  display: flex;
  flex-direction: column;
  background: var(--surface);
  border-right: 1px solid var(--line-soft);
}

.cmp-search-wrap {
  flex: none;
  position: relative;
  padding: 10px 10px 6px;
}

.cmp-search-ico {
  position: absolute;
  left: 20px;
  top: 24px;
  transform: translateY(-50%);
  color: var(--ink-4);
  pointer-events: none;
}

.cmp-search {
  width: 100%;
  height: 28px;
  padding: 0 26px 0 28px;
  border-radius: 6px;
  border: 1px solid transparent;
  background: var(--soft);
  font-size: 12.5px;
  user-select: text;
}

.cmp-search:focus {
  background: var(--field);
  border-color: var(--blue);
  box-shadow: 0 0 0 3px var(--blue-ring);
}

.cmp-search-clear {
  position: absolute;
  right: 16px;
  top: 24px;
  transform: translateY(-50%);
  width: 20px;
  height: 20px;
  border-radius: 50%;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--ink-3);
}

.cmp-search-clear:hover {
  background: var(--hover-strong);
}

.cmp-list {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  scrollbar-gutter: stable;
  padding: 2px 6px 10px;
}

.cmp-file {
  width: 100%;
  min-height: 38px;
  padding: 4px 7px;
  border-radius: 6px;
  display: flex;
  align-items: center;
  gap: 7px;
  text-align: left;
  content-visibility: auto;
  contain-intrinsic-size: auto 40px;
  transition: background 0.1s ease;
}

.cmp-file:hover {
  background: var(--hover);
}

.cmp-file.on {
  background: var(--sel);
}

.cmp-file-text {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.cmp-file-name {
  font-size: 12.5px;
  line-height: 17px;
  font-weight: 500;
  color: var(--ink);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.cmp-file-dir {
  font-size: 11px;
  line-height: 14px;
  color: var(--ink-3);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.cmp-file-nums {
  flex: none;
  min-width: 34px;
  display: inline-flex;
  flex-direction: column;
  align-items: flex-end;
  line-height: 15px;
}

.cmp-file-nums .zero,
.cmp-tb-nums .zero {
  opacity: 0;
}

.cmp-st {
  flex: none;
  padding: 1px 5px;
  border-radius: 4px;
  font-size: 10.5px;
  font-weight: 500;
  background: var(--soft);
  color: var(--ink-3);
}

.cmp-st.st-A {
  background: var(--green-tint);
  color: var(--green);
}

.cmp-st.st-D {
  background: var(--red-tint);
  color: var(--red);
}

.cmp-list-empty {
  padding: 26px 10px;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  text-align: center;
  font-size: 12px;
  color: var(--ink-3);
}

.cmp-diff {
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background: var(--bg);
}

.cmp-diff :deep(.diff-head) {
  padding-left: 14px;
}

.cmp-tb-nums {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: flex-end;
  gap: 6px;
  min-width: 56px;
}

.cmp-diff-empty {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 12.5px;
  color: var(--ink-3);
}

.cmp-foot {
  flex: none;
  height: 52px;
  padding: 0 14px 0 18px;
  display: flex;
  align-items: center;
  gap: 10px;
  border-top: 1px solid var(--line-soft);
  background: var(--surface);
}

.cmp-foot-hint {
  flex: 1;
  min-width: 0;
  font-size: 11.5px;
  color: var(--ink-3);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.cmp-foot .btn-primary,
.cmp-foot .btn-ghost {
  flex: none;
  white-space: nowrap;
}
</style>