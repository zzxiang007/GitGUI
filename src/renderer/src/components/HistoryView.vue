<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { CommitSummary, DiffResult } from '@shared/types'
import { translateError } from '../errors'
import {
  state,
  visibleCommits,
  visibleDetailFiles,
  activeDetailFile,
  selectCommit,
  selectDetailFile,
  moveDetailFile,
  prefetchCommit,
  cancelCommitPrefetch,
  toast,
  errText,
  openFileCtxMenu,
  clearFileHistory,
  isModalOpen
} from '../store'
import { usePaneResize } from '../usePaneResize'
import Icon from './Icon.vue'
import DiffView from './DiffView.vue'
import DiffToolbar from './DiffToolbar.vue'
import FileContentView from './FileContentView.vue'
import FileIcon from './FileIcon.vue'
import { LANE_W, ROW_H, layoutGraph, graphGeometry, type GraphGeom } from '../graph'
import { avatarInitial, avatarStyle } from '../avatar'
import { splitStyledSubject, typeColor } from '../commitTypes'

const MAX_GRAPH_W = 96

const graph = computed(() => {
  const layout = layoutGraph(state.commits)
  const lanes = Math.max(1, layout.lanes)
  const laneW = lanes > 32 ? Math.max(2.8, 108 / lanes) : Math.max(4, Math.min(14, MAX_GRAPH_W / lanes))
  const width = Math.max(LANE_W, Math.ceil(lanes * laneW))
  const strokeW = laneW >= 10 ? 1.05 : laneW >= 6 ? 0.95 : laneW >= 4 ? 0.85 : 0.75
  const nodeR = laneW >= 10 ? 3.3 : laneW >= 6 ? 2.8 : laneW >= 4 ? 2.3 : 1.8
  const map = new Map<string, GraphGeom>()
  for (const row of layout.rows) map.set(row.hash, graphGeometry(row, laneW, ROW_H))
  return { width, laneW, strokeW, nodeR, map }
})

const REF_ORDER: Record<string, number> = { head: 0, branch: 1, tag: 2, remote: 3 }

function refsByPriority(refs: CommitSummary['refs']): CommitSummary['refs'] {
  return refs.filter((r) => r.type !== 'tag').sort((a, b) => (REF_ORDER[a.type] ?? 9) - (REF_ORDER[b.type] ?? 9))
}

const commitList = computed(() => {
  const g = graph.value
  const items = visibleCommits.value.map((commit) => ({
    commit,
    geom: g.map.get(commit.hash) ?? null,
    parts: splitStyledSubject(commit.subject),
    refs: refsByPriority(commit.refs)
  }))
  return {
    width: g.width,
    laneW: g.laneW,
    strokeW: g.strokeW,
    nodeR: g.nodeR,
    items
  }
})

/** 每个提交的文案起点对齐到本行最近（最右）的分支线之后，避免压线或留出多余空隙 */
function rowTextInset(item: CommitItem): number {
  const geom = item.geom
  const rightX = geom ? geom.maxX : commitList.value.laneW / 2
  return Math.round(8 + rightX + 13)
}

const DAY_H = 26

type CommitItem = (typeof commitList.value.items)[number]

function dayKey(d: Date): string {
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`
}

function dayLabel(d: Date): string {
  const now = new Date()
  const yst = new Date(now)
  yst.setDate(now.getDate() - 1)
  if (dayKey(d) === dayKey(now)) return '今天'
  if (dayKey(d) === dayKey(yst)) return '昨天'
  if (d.getFullYear() === now.getFullYear()) return `${d.getMonth() + 1}月${d.getDate()}日`
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`
}

function rowTime(iso: string): string {
  const d = new Date(iso)
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${p(d.getHours())}:${p(d.getMinutes())}`
}

/* 按自然日分组，行与分组头累计出 SVG 所需的纵向偏移 */
interface DayGroup {
  key: string
  label: string
  y: number
  endY: number
  items: { item: CommitItem; y: number }[]
}

const dayGroups = computed(() => {
  const groups: DayGroup[] = []
  let y = 0
  let last = ''
  for (const item of commitList.value.items) {
    const d = new Date(item.commit.date)
    const key = dayKey(d)
    if (key !== last) {
      groups.push({ key, label: dayLabel(d), y, endY: 0, items: [] })
      last = key
      y += DAY_H
    }
    groups[groups.length - 1].items.push({ item, y })
    y += ROW_H
  }
  for (let i = 0; i < groups.length; i++) groups[i].endY = i + 1 < groups.length ? groups[i + 1].y : y
  return { groups, totalH: y }
})

// 提交列表只渲染视口附近的行与分支线段，其余按几何位置留白
const listScrollTop = ref(0)
const listViewH = ref(Math.max(320, window.innerHeight - 220))
const V_OVERSCAN = 6

function onListScroll(e: Event): void {
  listScrollTop.value = (e.target as HTMLElement).scrollTop
}

const vGroups = computed(() => {
  const top = Math.max(0, listScrollTop.value - V_OVERSCAN * ROW_H)
  const bottom = listScrollTop.value + listViewH.value + V_OVERSCAN * ROW_H
  const out: { group: DayGroup; items: { item: CommitItem; y: number }[] }[] = []
  for (const g of dayGroups.value.groups) {
    if (g.endY < top) continue
    if (g.y > bottom) break
    const items = g.items.filter((it) => it.y + ROW_H >= top && it.y <= bottom)
    if (g.y + DAY_H >= top || items.length) out.push({ group: g, items })
  }
  return out
})

// 吸附在顶部的当日分组头：位置算法与原生 position: sticky 一致（到组尾被下一组头顶出）
const stickyDay = computed(() => {
  const st = listScrollTop.value
  const groups = dayGroups.value.groups
  if (!groups.length) return null
  let cur: DayGroup | null = null
  for (const g of groups) {
    if (g.y <= st + 0.5) cur = g
    else break
  }
  if (!cur) return null
  const top = Math.min(Math.max(st, cur.y), cur.endY - DAY_H)
  return { group: cur, top }
})

const vHeaders = computed<DayGroup[]>(() => {
  const active = stickyDay.value?.group
  const out: DayGroup[] = []
  for (const vg of vGroups.value) {
    if (vg.group !== active) out.push(vg.group)
  }
  return out
})

const rowYByHash = computed(() => {
  const m = new Map<string, number>()
  for (const g of dayGroups.value.groups) for (const it of g.items) m.set(it.item.commit.hash, it.y)
  return m
})

const listEmptyText = computed(() => {
  if (!state.commitsLoaded) return '加载中'
  if (!state.commits.length) return '还没有提交'
  return '没有匹配的提交'
})

const REF_KINDS: Record<string, string> = {
  head: '当前分支',
  branch: '本地分支',
  remote: '远程分支',
  tag: '标签'
}

function refsTitle(c: CommitSummary): string {
  return c.refs.map((r) => `${REF_KINDS[r.type] ?? '引用'} ${r.name}`).join('\n')
}

function commitTooltip(c: CommitSummary): string {
  return `${c.subject}\n${c.author} · ${fmtDate(c.date)}`
}

const listPaneEl = ref<HTMLElement | null>(null)
const filesPaneEl = ref<HTMLElement | null>(null)
const searchEl = ref<HTMLInputElement | null>(null)
const commitListEl = ref<HTMLElement | null>(null)
const fileListEl = ref<HTMLElement | null>(null)
const detailDiffRef = ref<InstanceType<typeof DiffView> | null>(null)
const detailDiffNav = ref({ count: 0, index: -1 })

// 完整文件视图：在不离开客户端的前提下核对某个历史版本的整份原文
const fullMode = ref(false)
const fullData = ref<DiffResult | null>(null)
const fullLoading = ref(false)
let fullSeq = 0

watch(
  () => [state.detail?.hash ?? '', state.detailFile] as const,
  () => {
    fullSeq++
    fullMode.value = false
    fullData.value = null
    fullLoading.value = false
  }
)

async function toggleFull(): Promise<void> {
  const d = state.detail
  const p = state.detailFile
  if (!d || !p) return
  if (fullMode.value) {
    fullMode.value = false
    return
  }
  fullMode.value = true
  const seq = ++fullSeq
  fullLoading.value = true
  fullData.value = null
  try {
    const res = await window.api.fileAtCommit(d.hash, p)
    if (seq === fullSeq) fullData.value = res
  } catch (e) {
    if (seq === fullSeq) fullData.value = { text: '', binary: false, note: translateError(errText(e)), additions: 0, deletions: 0 }
  } finally {
    if (seq === fullSeq) fullLoading.value = false
  }
}

const {
  style: listPaneStyle,
  resizing: listResizing,
  widthPx: listWidthPx,
  onPointerDown: onListResizeStart,
  onKeyDown: onListResizeKey,
  reset: resetListWidth
} = usePaneResize(listPaneEl, 'gitgui.historyListWidth', { min: 240, max: 640, reserve: 480 })

const {
  style: filesPaneStyle,
  resizing: filesResizing,
  widthPx: filesWidthPx,
  onPointerDown: onFilesResizeStart,
  onKeyDown: onFilesResizeKey,
  reset: resetFilesWidth
} = usePaneResize(filesPaneEl, 'gitgui.historyFilesWidth', { min: 180, max: 420, reserve: 640 })

function onDetailDiffNav(v: { count: number; index: number }): void {
  detailDiffNav.value = v
}

const detailParts = computed(() => (state.detail ? splitStyledSubject(state.detail.subject) : null))

function fmtDate(iso: string): string {
  const d = new Date(iso)
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

const detailFileRows = computed(() =>
  visibleDetailFiles.value.map((f) => {
    const i = f.path.lastIndexOf('/')
    return { ...f, name: i < 0 ? f.path : f.path.slice(i + 1), dir: i < 0 ? '' : f.path.slice(0, i) }
  })
)

const NAV_KEYS = new Set(['ArrowDown', 'ArrowUp', 'PageUp', 'PageDown', 'Home', 'End', 'j', 'k'])

function onCommitClick(hash: string): void {
  commitListEl.value?.focus({ preventScroll: true })
  void selectCommit(hash)
}

function handleCommitNav(key: string): boolean {
  const list = visibleCommits.value
  if (!list.length) return false
  const cur = list.findIndex((c) => c.hash === state.selectedCommit)
  const base = cur < 0 ? 0 : cur
  const page = Math.max(1, Math.floor((commitListEl.value?.clientHeight ?? ROW_H * 10) / ROW_H) - 1)
  let next = base
  if (key === 'ArrowDown' || key === 'j') next = cur < 0 ? 0 : cur + 1
  else if (key === 'ArrowUp' || key === 'k') next = cur < 0 ? 0 : cur - 1
  else if (key === 'PageDown') next = cur + page
  else if (key === 'PageUp') next = cur - page
  else if (key === 'Home') next = 0
  else if (key === 'End') next = list.length - 1
  else return false
  next = Math.min(list.length - 1, Math.max(0, next))
  if (next !== cur) void selectCommit(list[next].hash)
  return true
}

function onCommitKey(e: KeyboardEvent): void {
  if (!NAV_KEYS.has(e.key)) return
  e.preventDefault()
  e.stopPropagation()
  handleCommitNav(e.key)
}

function focusFilter(): void {
  searchEl.value?.focus()
  searchEl.value?.select()
}

function onSearchKey(e: KeyboardEvent): void {
  if (e.key === 'Escape') {
    e.preventDefault()
    if (state.commitFilter) state.commitFilter = ''
    else searchEl.value?.blur()
    commitListEl.value?.focus({ preventScroll: true })
  } else if (e.key === 'ArrowDown') {
    e.preventDefault()
    commitListEl.value?.focus({ preventScroll: true })
  }
}

function onWinKey(e: KeyboardEvent): void {
  if (state.view !== 'history') return
  if (state.repoMenu || state.branchMenu || state.moreMenu || state.ctxMenu || state.fileCtxMenu || isModalOpen()) return
  const t = e.target as HTMLElement | null
  const typing = !!t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)
  if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'f') {
    e.preventDefault()
    focusFilter()
    return
  }
  if (e.ctrlKey || e.metaKey) return
  if (e.altKey) {
    if (typing) return
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      detailDiffRef.value?.nextChange()
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      detailDiffRef.value?.prevChange()
    }
    return
  }
  if (typing) return
  if (e.key === 'Escape') {
    if (state.commitFilter) {
      e.preventDefault()
      state.commitFilter = ''
    }
    return
  }
  const onControl = !!t?.closest('button, select, a, [role="button"]')
  if (e.key === 'Enter') {
    if (onControl || t?.closest('.cd-file-list')) return
    e.preventDefault()
    void openDetailFile()
    return
  }
  if (!NAV_KEYS.has(e.key) || onControl) return
  if (t?.closest('.cd-file-list')) return
  if (handleCommitNav(e.key)) e.preventDefault()
}

function onFileClick(path: string): void {
  fileListEl.value?.focus({ preventScroll: true })
  selectDetailFile(path)
}

function onFileContextMenu(e: MouseEvent, path: string): void {
  onFileClick(path)
  openFileCtxMenu(e, path)
}

function onFileKey(e: KeyboardEvent): void {
  if (e.key === 'Enter') {
    e.preventDefault()
    e.stopPropagation()
    void openDetailFile()
    return
  }
  if (!NAV_KEYS.has(e.key)) return
  e.preventDefault()
  e.stopPropagation()
  let delta = 0
  const page = Math.max(1, Math.floor((fileListEl.value?.clientHeight ?? 300) / 30) - 1)
  if (e.key === 'ArrowDown' || e.key === 'j') delta = 1
  else if (e.key === 'ArrowUp' || e.key === 'k') delta = -1
  else if (e.key === 'PageDown') delta = page
  else if (e.key === 'PageUp') delta = -page
  else if (e.key === 'Home') delta = -visibleDetailFiles.value.length
  else if (e.key === 'End') delta = visibleDetailFiles.value.length
  if (delta) moveDetailFile(delta)
}

async function copyHash(): Promise<void> {
  if (!state.detail) return
  await window.api.copyText(state.detail.hash)
  toast('已复制完整 hash')
}

async function openDetailFile(): Promise<void> {
  if (!state.detailFile) return
  try {
    await window.api.openFile(state.detailFile)
  } catch (e) {
    toast(String((e as Error)?.message || '打开失败'), true)
  }
}

let filterTimer: number | undefined
let listRO: ResizeObserver | null = null

function measureListView(): void {
  const el = commitListEl.value
  if (el && el.clientHeight > 0) listViewH.value = el.clientHeight
}

onMounted(() => {
  window.addEventListener('keydown', onWinKey)
  measureListView()
  if (typeof ResizeObserver !== 'undefined' && commitListEl.value) {
    listRO = new ResizeObserver(measureListView)
    listRO.observe(commitListEl.value)
  }
})
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onWinKey)
  window.clearTimeout(filterTimer)
  listRO?.disconnect()
})

function ensureSelectedCommitVisible(): void {
  void nextTick(() => {
    const el = commitListEl.value
    const hash = state.selectedCommit
    if (!el || !hash) return
    const y = rowYByHash.value.get(hash)
    if (y === undefined) return
    const top = el.scrollTop
    const bottom = top + el.clientHeight
    if (y < top) el.scrollTop = y
    else if (y + ROW_H > bottom) el.scrollTop = y + ROW_H - el.clientHeight
  })
}

watch(() => state.selectedCommit, ensureSelectedCommitVisible)

// 列表内容变短（筛选/刷新）时同步被浏览器收紧的滚动位置
watch(
  () => dayGroups.value.totalH,
  () => {
    void nextTick(() => {
      const el = commitListEl.value
      if (el && Math.abs(el.scrollTop - listScrollTop.value) > 0.5) listScrollTop.value = el.scrollTop
    })
  }
)

watch(
  () => state.detailFile,
  () => {
    void nextTick(() => fileListEl.value?.querySelector('.cd-file.active')?.scrollIntoView({ block: 'nearest' }))
  }
)

watch(
  () => state.commitFilter,
  (v) => {
    window.clearTimeout(filterTimer)
    filterTimer = window.setTimeout(() => {
      const list = visibleCommits.value
      if (!list.length) return
      if (!list.some((c) => c.hash === state.selectedCommit)) void selectCommit(list[0].hash)
      else ensureSelectedCommitVisible()
    }, 140)
    if (!v) ensureSelectedCommitVisible()
  }
)
</script>

<template>
  <div class="history">
    <aside ref="listPaneEl" class="list-pane" :style="listPaneStyle">
      <div class="list-toolbar">
        <div class="search-wrap">
          <Icon name="search" :size="14" class="search-ico" />
          <input
            ref="searchEl"
            v-model="state.commitFilter"
            class="search-input"
            placeholder="筛选提交"
            title="筛选提交（Ctrl+F）"
            spellcheck="false"
            @keydown="onSearchKey"
          />
          <button v-if="state.commitFilter" class="search-clear" title="清除" @click="state.commitFilter = ''">
            <Icon name="x" :size="12" />
          </button>
        </div>
      </div>
      <div v-if="state.historyPath" class="hist-chip-bar">
        <span class="hist-chip" :title="state.historyPath">
          <Icon name="drive" :size="12" />
          <span class="hc-text">仅看 {{ state.historyPath }} 的历史</span>
          <button class="hc-x" title="退出文件历史" @click="clearFileHistory()"><Icon name="x" :size="11" /></button>
        </span>
      </div>
      <div
        ref="commitListEl"
        class="commit-scroll"
        tabindex="0"
        role="listbox"
        aria-label="提交历史"
        @keydown="onCommitKey"
        @scroll.passive="onListScroll"
      >
        <div
          v-if="commitList.items.length"
          class="commit-rows"
          :style="{ '--graph-w': commitList.width + 'px', height: dayGroups.totalH + 'px' }"
        >
          <template v-for="vg in vGroups" :key="vg.group.key">
            <div
              v-for="x in vg.items"
              :key="x.item.commit.hash"
              class="commit-row"
              role="option"
              :aria-selected="state.selectedCommit === x.item.commit.hash"
              :class="{ sel: state.selectedCommit === x.item.commit.hash }"
              :style="{ height: ROW_H + 'px', top: x.y + 'px', paddingLeft: rowTextInset(x.item) + 'px' }"
              :title="commitTooltip(x.item.commit)"
              @click="onCommitClick(x.item.commit.hash)"
              @mouseenter="prefetchCommit(x.item.commit.hash)"
              @mouseleave="cancelCommitPrefetch"
            >
              <span class="c-row1">
                <span class="c-subject">
                  <template v-if="x.item.parts">
                    <span class="c-type" :style="{ color: typeColor(x.item.parts.code) }">{{ x.item.parts.code }}</span
                    ><span class="c-scope">{{ x.item.parts.scope }}</span
                    ><span class="c-rest">{{ x.item.parts.text }}</span>
                  </template>
                  <template v-else>{{ x.item.commit.subject }}</template>
                </span>
                <span v-if="x.item.refs.length" class="c-refs" :title="refsTitle(x.item.commit)">
                  <span class="c-ref" :class="x.item.refs[0].type">
                    <Icon
                      :name="x.item.refs[0].type === 'tag' ? 'tag' : 'branch'"
                      :size="9"
                      :stroke="2.1"
                      class="c-ref-ico"
                    />
                    <span class="c-ref-name">{{ x.item.refs[0].name }}</span>
                  </span>
                  <span v-if="x.item.refs.length > 1" class="c-ref-more">+{{ x.item.refs.length - 1 }}</span>
                </span>
              </span>
              <span class="c-row2">
                <span class="c-avatar" :style="avatarStyle(x.item.commit.author)">{{
                  avatarInitial(x.item.commit.author)
                }}</span>
                <span class="c-name">{{ x.item.commit.author }}</span>
                <span class="c-time">{{ rowTime(x.item.commit.date) }}</span>
              </span>
            </div>
          </template>
          <div
            v-for="g in vHeaders"
            :key="'d' + g.key"
            class="commit-day"
            :style="{ top: g.y + 'px' }"
          >
            {{ g.label }}
          </div>
          <div v-if="stickyDay" class="commit-day pinned" :style="{ top: stickyDay.top + 'px' }">
            {{ stickyDay.group.label }}
          </div>
          <svg
            class="commit-graph-all"
            :width="commitList.width"
            :height="dayGroups.totalH"
            aria-hidden="true"
          >
            <template v-for="vg in vGroups" :key="'g' + vg.group.key">
              <g v-for="x in vg.items" :key="x.item.commit.hash" :transform="`translate(0 ${x.y})`">
                <template v-if="x.item.geom">
                  <path
                    v-for="(p, pi) in x.item.geom.paths"
                    :key="pi"
                    :d="p.d"
                    :style="{ stroke: p.color }"
                    :stroke-width="commitList.strokeW"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                    fill="none"
                  />
                  <template v-if="state.selectedCommit === x.item.commit.hash">
                    <circle
                      :cx="x.item.geom.nodeX"
                      :cy="x.item.geom.nodeY"
                      :r="commitList.nodeR + 3.8"
                      :style="{ fill: x.item.geom.nodeColor }"
                      fill-opacity="0.16"
                    />
                    <circle
                      :cx="x.item.geom.nodeX"
                      :cy="x.item.geom.nodeY"
                      :r="commitList.nodeR + 0.4"
                      :style="{ fill: x.item.geom.nodeColor, stroke: 'var(--graph-halo)' }"
                      stroke-width="1.5"
                    />
                  </template>
                  <circle
                    v-else
                    :cx="x.item.geom.nodeX"
                    :cy="x.item.geom.nodeY"
                    :r="commitList.nodeR"
                    :style="{ fill: x.item.geom.nodeColor, stroke: 'var(--graph-halo)' }"
                    stroke-width="1.45"
                  />
                </template>
              </g>
            </template>
          </svg>
        </div>
        <div v-else class="list-empty">{{ listEmptyText }}</div>
      </div>
      <div
        class="pane-resizer"
        :class="{ dragging: listResizing }"
        role="separator"
        aria-orientation="vertical"
        aria-label="调整提交列表宽度"
        :aria-valuenow="listWidthPx ?? undefined"
        tabindex="0"
        title="拖拽调整列表宽度，双击恢复默认"
        @pointerdown="onListResizeStart"
        @keydown="onListResizeKey"
        @dblclick="resetListWidth"
      ></div>
    </aside>

    <section class="detail-pane">
      <template v-if="state.detail">
        <div class="cd-top">
          <div class="cd-head">
            <h2 class="cd-title">
              <template v-if="detailParts">
                <span class="cd-type" :style="{ color: typeColor(detailParts.code) }">{{ detailParts.code }}</span
                ><span class="cd-scope">{{ detailParts.scope }}</span
                ><span>{{ detailParts.text }}</span>
              </template>
              <template v-else>{{ state.detail.subject }}</template>
            </h2>
          </div>
          <div class="cd-meta">
            <span class="cd-author">
              <span class="cd-avatar" :style="avatarStyle(state.detail.author)">{{ avatarInitial(state.detail.author) }}</span>
              <span>{{ state.detail.author }}</span>
            </span>
            <span class="dot">·</span>
            <span>{{ fmtDate(state.detail.date) }}</span>
            <span class="dot">·</span>
            <button class="hash-btn" :title="`完整 hash：${state.detail.hash}`" @click="copyHash">{{ state.detail.hash.slice(0, 7) }}</button>
          </div>
          <pre v-if="state.detail.body" class="cd-body">{{ state.detail.body }}</pre>
        </div>

        <div class="cd-body-row">
          <div ref="filesPaneEl" class="cd-files" :style="filesPaneStyle">
            <div class="cd-files-head">
              <span>改动文件</span>
              <span class="cd-files-count">{{ state.detail.files.length }}</span>
            </div>
            <div v-if="state.detail.files.length > 8" class="cd-files-search">
              <div class="search-wrap">
                <Icon name="search" :size="13" class="search-ico" />
                <input
                  v-model="state.detailFilter"
                  class="search-input"
                  placeholder="筛选文件"
                  spellcheck="false"
                  @keydown.esc.stop.prevent="state.detailFilter = ''"
                />
                <button v-if="state.detailFilter" class="search-clear" title="清除" @click="state.detailFilter = ''">
                  <Icon name="x" :size="12" />
                </button>
              </div>
            </div>
            <div ref="fileListEl" class="cd-file-list" tabindex="0" @keydown="onFileKey">
              <button
                v-for="f in detailFileRows"
                :key="f.path"
                class="cd-file"
                :class="{ active: f.path === state.detailFile }"
                :title="f.path"
                @click="onFileClick(f.path)"
                @contextmenu.prevent.stop="onFileContextMenu($event, f.path)"
              >
                <FileIcon :name="f.name" :size="18" />
                <span class="cf-name">{{ f.name }}</span>
                <span class="cf-dir">{{ f.dir }}</span>
                <span v-if="f.status !== 'M'" class="f-st" :class="'st-' + f.status">{{ f.status }}</span>
              </button>
              <div v-if="!visibleDetailFiles.length" class="cd-file-empty">没有匹配的文件</div>
            </div>
            <div
              class="pane-resizer"
              :class="{ dragging: filesResizing }"
              role="separator"
              aria-orientation="vertical"
              aria-label="调整改动文件列表宽度"
              :aria-valuenow="filesWidthPx ?? undefined"
              tabindex="0"
              title="拖拽调整文件列表宽度，双击恢复默认"
              @pointerdown="onFilesResizeStart"
              @keydown="onFilesResizeKey"
              @dblclick="resetFilesWidth"
            ></div>
          </div>

          <div class="cd-diff">
            <DiffToolbar
              v-if="state.detailFile"
              :path="state.detailFile"
              :nav="fullMode ? { count: 0, index: -1 } : detailDiffNav"
              :mode="state.diffMode"
              @prev="detailDiffRef?.prevChange()"
              @next="detailDiffRef?.nextChange()"
              @open="openDetailFile"
            >
              <span v-if="state.detailFile" class="f-count">
                <span class="add" :class="{ zero: !state.detailDiffAdditions }">+{{ state.detailDiffAdditions }}</span>
                <span class="del" :class="{ zero: !state.detailDiffDeletions }">−{{ state.detailDiffDeletions }}</span>
              </span>
              <button
                class="fv-btn"
                :class="{ on: fullMode }"
                :title="fullMode ? '回到改动对比' : '查看这次提交里该文件的完整内容'"
                @click="toggleFull"
              >
                {{ fullMode ? '看差异' : '完整文件' }}
              </button>
            </DiffToolbar>
            <FileContentView
              v-if="state.detailFile && fullMode"
              :text="fullData?.text ?? ''"
              :path="state.detailFile"
              :binary="fullData?.binary"
              :note="fullData?.note"
              :loading="fullLoading"
            />
            <DiffView
              v-else-if="state.detailFile"
              ref="detailDiffRef"
              :text="state.detailDiffText"
              :mode="state.diffMode"
              :binary="state.detailDiffBinary"
              :preview-source="{ path: state.detailFile, hash: state.detail.hash }"
              :note="state.detailDiffNote"
              :loading="state.detailDiffLoading"
              :pending="state.detailDiffPending"
              @nav="onDetailDiffNav"
            />
            <div v-else class="cd-empty">
              <span class="cd-empty-ico"><Icon name="file" :size="20" :stroke="1.8" /></span>
              <span class="cd-empty-title">{{ state.detail.files.length ? '未选择文件' : '这次提交没有改动文件' }}</span>
            </div>
          </div>
        </div>
      </template>
      <div v-else class="cd-empty">
        <template v-if="state.detailLoading">
          <span class="spinner"></span>
          <span class="cd-empty-title">正在加载提交详情</span>
        </template>
        <template v-else>
          <span class="cd-empty-ico"><Icon name="commit" :size="20" :stroke="1.8" /></span>
          <span class="cd-empty-title">选择一条提交查看详情</span>
        </template>
      </div>
    </section>
  </div>
</template>

<style scoped>
.history {
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: flex;
  overflow: hidden;
}

.hist-chip-bar {
  flex: none;
  padding: 0 8px 6px;
  border-bottom: 1px solid var(--line);
  margin-bottom: 2px;
}

.hist-chip {
  display: flex;
  align-items: center;
  gap: 5px;
  height: 28px;
  padding: 0 4px 0 8px;
  border-radius: 7px;
  background: var(--blue-tint);
  color: var(--blue);
  font-size: 12px;
  font-weight: 500;
  min-width: 0;
}

.hc-text {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.hc-x {
  flex: none;
  width: 20px;
  height: 20px;
  border-radius: 5px;
  display: grid;
  place-items: center;
  color: var(--blue);
}

.hc-x:hover {
  background: rgba(var(--blue-rgb), 0.14);
}

.commit-scroll {
  flex: 1;
  overflow-y: auto;
  overflow-x: hidden;
  scrollbar-gutter: stable;
  padding: 0 8px 12px;
  min-height: 0;
}

.commit-scroll:focus-visible {
  outline: none;
  box-shadow: inset 0 0 0 2px var(--blue-ring);
  border-radius: 10px;
}

.commit-rows {
  position: relative;
}

.commit-row {
  position: absolute;
  left: 0;
  right: 0;
  z-index: 1;
  padding: 0 12px 0 28px;
  border-radius: 8px;
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 2px;
  cursor: default;
  overflow: hidden;
  transition: background 0.1s ease;
}

.c-row1 {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.c-row2 {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  height: 16px;
}

/* 日期分组头：滚动时吸附顶部，压住分支图线 */
.commit-day {
  position: absolute;
  left: 0;
  right: 0;
  z-index: 3;
  height: 26px;
  display: flex;
  align-items: center;
  padding: 0 10px;
  background: var(--sidebar);
  font-size: 11.5px;
  font-weight: 550;
  letter-spacing: 0.2px;
  color: var(--ink-3);
}

.commit-day.pinned {
  z-index: 5;
}

.commit-graph-all {
  position: absolute;
  left: 8px;
  top: 0;
  z-index: 2;
  display: block;
  overflow: hidden;
  pointer-events: none;
}

.c-refs {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  flex: 0 1 auto;
  max-width: 40%;
  min-width: 0;
  overflow: hidden;
}

.c-ref {
  flex: 0 1 auto;
  min-width: 0;
  max-width: 104px;
  height: 18px;
  padding: 0 6px;
  border-radius: 5px;
  display: inline-flex;
  align-items: center;
  gap: 3.5px;
  font-size: 11px;
  font-weight: 550;
  letter-spacing: 0;
  line-height: 1;
  background: var(--soft);
  color: var(--ink-2);
  white-space: nowrap;
  overflow: hidden;
}

.c-ref-ico {
  flex: none;
  opacity: 0.85;
}

.c-ref-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}

.c-ref.head {
  background: var(--blue-tint);
  color: var(--blue);
  font-weight: 600;
}

.c-ref.branch {
  background: var(--chip-neutral);
  color: var(--ink-2);
}

.c-ref.remote {
  background: transparent;
  color: var(--ink-3);
  padding: 0 2px;
}

.c-ref.tag {
  background: var(--amber-tint);
  color: var(--amber);
}

.c-ref-more {
  flex: none;
  font-size: 10.5px;
  font-weight: 500;
  color: var(--ink-3);
}

.commit-row:hover {
  background: var(--hover);
}

.commit-row:not(.sel):active {
  background: var(--hover-strong);
}

/* 轻量选中：淡蓝底，保留文字层级与分支标签颜色 */
.commit-row.sel {
  background: var(--sel);
}

.commit-row.sel:hover {
  background: var(--sel-hover);
}

.commit-row.sel:active {
  background: var(--sel-press);
}

.commit-row.sel .c-subject {
  color: var(--ink);
  font-weight: 600;
}

.commit-row.sel .c-ref-more {
  color: var(--ink-3);
}

.c-avatar {
  flex: none;
  width: 15px;
  height: 15px;
  border-radius: 50%;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 8.5px;
  font-weight: 600;
  line-height: 1;
}

.c-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12.5px;
  font-weight: 480;
  color: var(--ink-2);
}

.commit-row.sel .c-name {
  color: var(--ink);
}

.c-subject {
  flex: 1;
  min-width: 0;
  font-size: 13.5px;
  font-weight: 450;
  line-height: 19px;
  color: var(--ink);
  letter-spacing: -0.05px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.c-type {
  font-weight: 600;
}

.c-scope {
  color: var(--ink-3);
  font-weight: 500;
  margin-right: 4px;
}

.c-rest {
  margin-left: 3px;
}

.c-time {
  flex: none;
  margin-left: auto;
  text-align: right;
  font-size: 12px;
  font-weight: 450;
  font-variant-numeric: tabular-nums;
  color: var(--ink-3);
  white-space: nowrap;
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

.detail-pane {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  min-height: 0;
  overflow: hidden;
  background: var(--bg);
}

.cd-top {
  flex: none;
  padding: 16px 18px 14px;
  border-bottom: 1px solid var(--line-soft);
  background: var(--bg);
}

.cd-head {
  display: flex;
  align-items: flex-start;
  gap: 12px;
}

.cd-title {
  flex: 1;
  margin: 0;
  font-size: 16px;
  font-weight: 600;
  letter-spacing: -0.2px;
  line-height: 1.4;
  word-break: break-word;
  user-select: text;
}

.cd-type {
  font-weight: 600;
}

.cd-scope {
  color: var(--ink-3);
  font-weight: 500;
}

.cd-title > span:last-child:not(.cd-type):not(.cd-scope) {
  margin-left: 4px;
}

.cd-meta {
  margin-top: 6px;
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 11.5px;
  color: var(--ink-3);
  flex-wrap: wrap;
}

.cd-author {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--ink-2);
  font-weight: 500;
}

.cd-avatar {
  width: 20px;
  height: 20px;
  border-radius: 50%;
  display: inline-grid;
  place-items: center;
  background: var(--chip-neutral);
  color: var(--ink-2);
  font-size: 11px;
  font-weight: 600;
  line-height: 1;
}

.dot {
  color: var(--ink-4);
}

.hash-btn {
  font-family: var(--mono);
  font-size: 11px;
  color: var(--ink-3);
  background: transparent;
  padding: 2px 2px;
  border-radius: 4px;
  transition: color 0.12s ease;
}

.hash-btn:hover {
  color: var(--blue);
  background: transparent;
}

.hash-btn:active {
  color: var(--blue-press);
}

.cd-body {
  margin: 8px 0 0;
  font-family: var(--font);
  font-size: 13px;
  line-height: 1.65;
  color: var(--ink-2);
  white-space: pre-wrap;
  word-break: break-word;
  user-select: text;
  max-height: 66px;
  overflow-y: auto;
}

.history .list-pane {
  position: relative;
  width: clamp(272px, 24vw, 340px);
  background: var(--sidebar);
}

.history .list-toolbar {
  border-bottom: none;
  padding: 12px 12px 6px;
}

.cd-body-row {
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: flex;
  overflow: hidden;
}

.cd-files {
  position: relative;
  width: clamp(186px, 17vw, 248px);
  flex: none;
  display: flex;
  flex-direction: column;
  min-height: 0;
  border-right: 1px solid var(--line-soft);
  background: var(--bg);
}

.cd-files-head {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  height: 44px;
  padding: 0 16px;
  font-size: 11.5px;
  font-weight: 500;
  letter-spacing: 0.1px;
  color: var(--ink-3);
  border-bottom: 1px solid var(--line-soft);
}

.cd-files-count {
  font-variant-numeric: tabular-nums;
  color: var(--ink-4);
}

.cd-files-search {
  flex: none;
  padding: 8px 8px 4px;
}

.cd-file-list {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  scrollbar-gutter: stable;
  padding: 2px 7px 10px;
}

.cd-file {
  width: 100%;
  height: 40px;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 8px;
  border-radius: 7px;
  text-align: left;
  content-visibility: auto;
  contain-intrinsic-size: auto 40px;
  transition: background 0.1s ease;
}

.cd-file:hover {
  background: var(--hover);
}

.cd-file:not(.active):active {
  background: var(--hover-strong);
}

.cd-file.active {
  background: var(--sel);
}

.cd-file.active:hover {
  background: var(--sel-hover);
}

.cd-file.active:active {
  background: var(--sel-press);
}

.cf-name {
  flex: 0 1 auto;
  max-width: 70%;
  min-width: 0;
  font-family: var(--mono);
  font-size: 12.5px;
  font-weight: 450;
  color: var(--ink);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  transition: color 0.12s ease;
}

.cd-file.active .cf-name {
  color: var(--ink);
  font-weight: 600;
}

.cf-dir {
  flex: 1;
  min-width: 0;
  font-family: var(--mono);
  font-size: 11px;
  color: var(--ink-3);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  transition: color 0.12s ease;
}

.cd-file.active .cf-dir {
  color: var(--ink-3);
}

.cd-file.active .f-st {
  box-shadow: 0 0 0 1px var(--line);
}

.cd-file-empty {
  padding: 10px 8px;
  font-size: 12.5px;
  color: var(--ink-3);
}

.cd-diff {
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.cd-empty {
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

.cd-empty-ico {
  width: auto;
  height: auto;
  margin-bottom: 2px;
  display: inline-grid;
  place-items: center;
  color: var(--ink-4);
  background: transparent;
}

.cd-empty-title {
  font-size: 13px;
  font-weight: 450;
  color: var(--ink-3);
  line-height: 1.4;
}
</style>
