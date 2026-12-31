<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { binaryPreviewKind, binaryPreviewUrl, type BinarySource } from '../binaryPreview'

// PDF 渲染库体积大，只在真正预览 PDF 时按需加载，避免拖慢启动与切换
const PdfPreview = defineAsyncComponent(() => import('./PdfPreview.vue'))

interface DLine {
  type: 'ctx' | 'add' | 'del'
  oldNo: number | null
  newNo: number | null
  text: string
}

interface DHunk {
  header: string
  lines: DLine[]
  raw: string[]
}

interface VRow {
  kind: 'hunk' | 'line' | 'split'
  key: string
  y: number
  h: number
  hunkIndex: number
  block: number
  header?: string
  line?: DLine
  left?: DLine | null
  right?: DLine | null
  lh?: number
  rh?: number
}

const LINE_H = 23
const HUNK_H = 28
const OVERSCAN = 10
const MAX_CHARS = 600
const STACK_WIDTH = 620
const GUTTER_W = 120
const SPLIT_GUTTER_W = 58
const STACKED_GUTTER_W = 68
const SCROLLBAR_W = 10
const MIN_WRAP_W = 80

const props = defineProps<{
  text: string
  mode: 'inline' | 'split'
  binary?: boolean
  previewSource?: BinarySource | null
  note?: string
  loading?: boolean
  pending?: boolean
  staged?: boolean
  canHunk?: boolean
  busy?: boolean
}>()

const emit = defineEmits<{
  (e: 'hunk', patch: string): void
  (e: 'nav', info: { count: number; index: number }): void
}>()

const bodyEl = ref<HTMLElement | null>(null)
const scrollTop = ref(0)
const viewH = ref(600)
const bodyW = ref(800)
const currentChange = ref(-1)

const previewKind = computed(() => (props.previewSource ? binaryPreviewKind(props.previewSource.path) : 'other'))
const showPreview = computed(() => props.binary || (!!props.previewSource && previewKind.value === 'image'))
const previewUrl = computed(() => (showPreview.value && props.previewSource ? binaryPreviewUrl(props.previewSource) : ''))
const previewReady = ref(false)
const previewFailed = ref(false)

watch(previewUrl, () => {
  previewReady.value = false
  previewFailed.value = false
})

function onPreviewLoad(): void {
  previewReady.value = true
}

function onPreviewError(): void {
  previewFailed.value = true
}

function measure(): void {
  const el = bodyEl.value
  if (!el) return
  viewH.value = el.clientHeight
  bodyW.value = el.clientWidth
}

let ro: ResizeObserver | null = null

onMounted(() => {
  measure()
  if (typeof ResizeObserver !== 'undefined' && bodyEl.value) {
    ro = new ResizeObserver(measure)
    ro.observe(bodyEl.value)
  } else {
    window.addEventListener('resize', measure)
  }
})

onBeforeUnmount(() => {
  ro?.disconnect()
  window.removeEventListener('resize', measure)
})

watch(
  () => props.text,
  () => {
    currentChange.value = -1
    scrollTop.value = 0
    modeAnchor.value = { block: 0, offset: 0 }
    void nextTick(() => {
      if (bodyEl.value) bodyEl.value.scrollTop = 0
      measure()
    })
  }
)

const modeAnchor = ref<{ block: number; offset: number }>({ block: 0, offset: 0 })

function captureAnchor(): void {
  const ys = layout.value.blockYs
  if (!ys.length) return
  let lo = 0
  let hi = ys.length - 1
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (ys[mid] <= scrollTop.value) lo = mid
    else hi = mid - 1
  }
  modeAnchor.value = { block: lo, offset: scrollTop.value - ys[lo] }
}

watch(
  () => props.mode,
  () => {
    const anchor = { ...modeAnchor.value }
    void nextTick(() => {
      measure()
      const el = bodyEl.value
      const ys = layout.value.blockYs
      if (!el || !ys.length) return
      const i = Math.min(ys.length - 1, Math.max(0, anchor.block))
      const maxTop = Math.max(0, layout.value.totalH - el.clientHeight)
      const top = Math.min(maxTop, Math.max(0, ys[i] + anchor.offset))
      el.scrollTop = top
      scrollTop.value = top
      captureAnchor()
    })
  }
)

function onScroll(e: Event): void {
  scrollTop.value = (e.target as HTMLElement).scrollTop
  captureAnchor()
}

const headerText = computed(() => parsed.value.header)

function clipDisplay(raw: string): string {
  return raw.length > MAX_CHARS ? raw.slice(0, MAX_CHARS) + ' …' : raw
}

// 头部与 hunk 一次扫描完成，避免对大 diff 文本切分两遍
const parsed = computed<{ header: string; hunks: DHunk[] }>(() => {
  const out: DHunk[] = []
  const head: string[] = []
  if (!props.text) return { header: '', hunks: out }
  const rawLines = props.text.split(/\r?\n/)
  if (rawLines.length && rawLines[rawLines.length - 1] === '') rawLines.pop()
  let cur: DHunk | null = null
  let oldNo = 0
  let newNo = 0
  for (let li = 0; li < rawLines.length; li++) {
    const ln = rawLines[li]
    if (!cur) {
      if (ln.startsWith('@@')) {
        const m = ln.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/)
        oldNo = m ? parseInt(m[1], 10) : 1
        newNo = m ? parseInt(m[2], 10) : 1
        cur = { header: ln, lines: [], raw: [ln] }
        out.push(cur)
      } else if (ln !== '' && head.length < 64) {
        head.push(ln)
      }
      continue
    }
    if (ln.startsWith('@@')) {
      const m = ln.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/)
      oldNo = m ? parseInt(m[1], 10) : 1
      newNo = m ? parseInt(m[2], 10) : 1
      cur = { header: ln, lines: [], raw: [ln] }
      out.push(cur)
      continue
    }
    if (ln === '') continue
    cur.raw.push(ln)
    if (ln.charCodeAt(0) === 43) {
      cur.lines.push({ type: 'add', oldNo: null, newNo: newNo++, text: clipDisplay(ln.slice(1)) })
      continue
    }
    if (ln.charCodeAt(0) === 45) {
      cur.lines.push({ type: 'del', oldNo: oldNo++, newNo: null, text: clipDisplay(ln.slice(1)) })
      continue
    }
    if (ln.charCodeAt(0) === 32) {
      cur.lines.push({ type: 'ctx', oldNo: oldNo++, newNo: newNo++, text: clipDisplay(ln.slice(1)) })
    }
  }
  return { header: head.join('\n'), hunks: out }
})

const hunks = computed<DHunk[]>(() => parsed.value.hunks)

function emitHunk(h: DHunk): void {
  if (!props.canHunk || props.busy || !headerText.value) return
  emit('hunk', headerText.value + '\n' + h.raw.join('\n') + '\n')
}

const stackSplit = computed(() => bodyW.value <= STACK_WIDTH)

let measureCtx: CanvasRenderingContext2D | null = null
let spaceW = 7.5
let asciiUniform = false
// 以 UTF-16 码元为索引的宽度表：-1 表示尚未测量；等宽字体 ASCII 直接取空格宽度
const codeW = new Float32Array(65536).fill(-1)
const astralW = new Map<number, number>()

function ensureMeasure(): CanvasRenderingContext2D | null {
  if (measureCtx) return measureCtx
  const el = bodyEl.value
  const cs = el ? getComputedStyle(el) : null
  const ctx = document.createElement('canvas').getContext('2d')
  if (!ctx) return null
  if (cs) ctx.font = `${cs.fontSize} ${cs.fontFamily}`
  measureCtx = ctx
  spaceW = ctx.measureText(' ').width || 7.5
  // 等宽字体所有 ASCII 字宽一致；抽样校验通过才走整宽快路径
  const sw = spaceW
  asciiUniform = ['i', 'W', 'm', '@', '0', 'M', '_', '~', 'l'].every((s) => Math.abs(ctx.measureText(s).width - sw) < 0.01)
  if (asciiUniform) {
    for (let c = 0x20; c < 0x7f; c++) codeW[c] = sw
    codeW[9] = sw
  }
  return ctx
}

function codeWidth(code: number): number {
  let w = codeW[code]
  if (w >= 0) return w
  const ctx = ensureMeasure()
  w = ctx ? ctx.measureText(String.fromCharCode(code)).width : spaceW
  codeW[code] = w
  return w
}

function astralWidth(text: string, i: number, cp: number): number {
  let w = astralW.get(cp)
  if (w === undefined) {
    const ctx = ensureMeasure()
    w = ctx ? ctx.measureText(text.slice(i, i + 2)).width : spaceW
    astralW.set(cp, w)
  }
  return w
}

// 等宽 ASCII 快路径：每行可容纳的字符格数（按 maxW 缓存）
let cellMaxW = -1
let cellK = 0
function cellsPerLine(maxW: number): number {
  if (maxW !== cellMaxW) {
    cellMaxW = maxW
    cellK = Math.floor((maxW + 0.01) / spaceW + 1e-9)
  }
  return cellK
}
const NON_PRINTABLE_ASCII = /[^\x20-\x7e]/

function wrapCount(text: string, maxW: number): number {
  const len = text.length
  if (!len) return 1
  if (!measureCtx) ensureMeasure()
  if (asciiUniform) {
    const k = cellsPerLine(maxW)
    // 纯可打印 ASCII：每格等宽，行数直接整除得出
    if (k > 0 && !NON_PRINTABLE_ASCII.test(text)) return Math.floor((len - 1) / k) + 1
  }
  return wrapCountSlow(text, maxW)
}

function wrapCountSlow(text: string, maxW: number): number {
  const len = text.length
  if (asciiUniform) {
    const k = cellsPerLine(maxW)
    if (k > 0) {
      let lines = 1
      let col = 0
      for (let i = 0; i < len; i++) {
        const code = text.charCodeAt(i)
        if (code < 0x80) {
          if (code === 9) {
            const step = 2 - (col & 1)
            col += step
            if (col > k) {
              lines++
              col = 2
            }
          } else {
            col++
            if (col > k) {
              lines++
              col = 1
            }
          }
        } else {
          return wrapCountFloat(text, maxW)
        }
      }
      return lines
    }
  }
  return wrapCountFloat(text, maxW)
}

function wrapCountFloat(text: string, maxW: number): number {
  const len = text.length
  if (!len) return 1
  if (!measureCtx) ensureMeasure()
  let lines = 1
  let x = 0
  let col = 0
  for (let i = 0; i < len; i++) {
    const code = text.charCodeAt(i)
    let w: number
    let step = 1
    if (code === 9) {
      step = 2 - (col % 2)
      w = step * spaceW
    } else if (code < 0x80 && asciiUniform) {
      w = spaceW
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < len) {
      const cp = text.codePointAt(i)!
      w = astralWidth(text, i, cp)
      i++
    } else {
      w = codeWidth(code)
    }
    if (x > 0 && x + w > maxW + 0.01) {
      lines++
      x = 0
      col = 0
      if (code === 9) {
        step = 2
        w = step * spaceW
      }
    }
    x += w
    col += step
  }
  return lines
}

const layout = computed(() => {
  const rows: VRow[] = []
  const blockYs: number[] = []
  const blockHunks: number[] = []
  const hs = hunks.value
  const split = props.mode === 'split'
  const stack = stackSplit.value
  const usable = Math.max(0, bodyW.value - SCROLLBAR_W)
  const maxW = split
    ? stack
      ? Math.max(MIN_WRAP_W, usable - STACKED_GUTTER_W)
      : Math.max(MIN_WRAP_W, Math.floor(usable / 2) - SPLIT_GUTTER_W)
    : Math.max(MIN_WRAP_W, usable - GUTTER_W)
  let y = 0
  let blockCount = 0
  for (let hi = 0; hi < hs.length; hi++) {
    const h = hs[hi]
    rows.push({ kind: 'hunk', key: `h${hi}`, y, h: HUNK_H, hunkIndex: hi, block: -1, header: h.header })
    y += HUNK_H
    if (!split) {
      let block = -1
      for (let li = 0; li < h.lines.length; li++) {
        const line = h.lines[li]
        if (line.type === 'ctx') {
          block = -1
        } else if (block < 0) {
          block = blockCount++
          blockYs.push(y)
          blockHunks.push(hi)
        }
        const rowH = wrapCount(line.text, maxW) * LINE_H
        rows.push({ kind: 'line', key: `l${hi}-${li}`, y, h: rowH, hunkIndex: hi, block, line })
        y += rowH
      }
      continue
    }
    const ls = h.lines
    let i = 0
    let ri = 0
    while (i < ls.length) {
      const l = ls[i]
      if (l.type === 'ctx') {
        const lh = wrapCount(l.text, maxW) * LINE_H
        rows.push({ kind: 'split', key: `s${hi}-${ri}`, y, h: lh, hunkIndex: hi, block: -1, left: l, right: l, lh, rh: lh })
        y += lh
        i++
        ri++
        continue
      }
      const block = blockCount++
      blockYs.push(y)
      blockHunks.push(hi)
      const dels: DLine[] = []
      const adds: DLine[] = []
      while (i < ls.length && ls[i].type !== 'ctx') {
        if (ls[i].type === 'del') dels.push(ls[i])
        else adds.push(ls[i])
        i++
      }
      const n = Math.max(dels.length, adds.length)
      for (let k = 0; k < n; k++) {
        const left = dels[k] ?? null
        const right = adds[k] ?? null
        const lh = left ? wrapCount(left.text, maxW) * LINE_H : 0
        const rh = right ? wrapCount(right.text, maxW) * LINE_H : 0
        const rowH = stack ? lh + rh : Math.max(lh, rh, LINE_H)
        rows.push({ kind: 'split', key: `s${hi}-${ri}`, y, h: rowH, hunkIndex: hi, block, left, right, lh, rh })
        y += rowH
        ri++
      }
    }
  }
  return { rows, totalH: y, stack, blockYs, blockHunks }
})

function lowerBound(rows: VRow[], y: number): number {
  let lo = 0
  let hi = rows.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (rows[mid].y + rows[mid].h <= y) lo = mid + 1
    else hi = mid
  }
  return lo
}

const visibleRows = computed<VRow[]>(() => {
  if (props.binary || props.note) return []
  if (props.loading && !props.text) return []
  const rows = layout.value.rows
  if (!rows.length) return []
  const top = Math.max(0, scrollTop.value - OVERSCAN * LINE_H)
  const bottom = scrollTop.value + viewH.value + OVERSCAN * LINE_H
  const start = lowerBound(rows, top)
  let end = start
  while (end < rows.length && rows[end].y < bottom) end++
  return rows.slice(start, end)
})

const contentStyle = computed(() => ({
  height: `${layout.value.totalH}px`
}))

const changeCount = computed(() => {
  if (props.loading || props.binary || props.note || !hunks.value.length) return 0
  return layout.value.blockYs.length
})

const safeChangeIndex = computed(() =>
  currentChange.value >= 0 && currentChange.value < changeCount.value ? currentChange.value : -1
)

const activeHunkIndex = computed(() => {
  const i = safeChangeIndex.value
  return i >= 0 ? (layout.value.blockHunks[i] ?? -1) : -1
})

watch(
  [changeCount, safeChangeIndex],
  ([count, index]) => {
    emit('nav', { count, index })
  },
  { immediate: true }
)

function goToChange(index: number): void {
  const count = changeCount.value
  const el = bodyEl.value
  if (!el || count <= 0) return
  const i = ((index % count) + count) % count
  currentChange.value = i
  const y = layout.value.blockYs[i]
  if (y === undefined) return
  const offset = Math.min(96, Math.max(24, Math.floor(viewH.value * 0.28)))
  const maxTop = Math.max(0, layout.value.totalH - viewH.value)
  const top = Math.min(maxTop, Math.max(0, y - offset))
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches
  el.scrollTo({ top, behavior: reduce ? 'auto' : 'smooth' })
}

function nextChange(): void {
  const count = changeCount.value
  if (!count) return
  const cur = safeChangeIndex.value
  goToChange(cur < 0 ? 0 : cur + 1)
}

function prevChange(): void {
  const count = changeCount.value
  if (!count) return
  const cur = safeChangeIndex.value
  goToChange(cur < 0 ? count - 1 : cur - 1)
}

defineExpose({ nextChange, prevChange })
</script>

<template>
  <div ref="bodyEl" class="diff-body" :class="[mode, { binary: showPreview, 'is-loading': loading && !!text }]" :aria-busy="loading || pending" @scroll.passive="onScroll">
    <div v-if="loading" class="diff-progress" aria-hidden="true"><span></span></div>
    <div v-if="loading && !text" class="diff-skeleton" aria-label="正在加载差异">
      <div v-for="(w, i) in ['72%', '46%', '88%', '58%', '80%', '36%', '64%', '50%']" :key="i" class="ds-row" :style="{ width: w }"></div>
    </div>
    <div v-else-if="note && !loading && !pending" class="diff-empty">{{ note }}</div>
    <div v-else-if="showPreview && !loading && !pending" class="binary-preview">
      <template v-if="previewUrl && previewKind !== 'other' && !previewFailed">
        <div v-if="previewKind === 'image'" class="bp-stage">
          <img
            :key="previewUrl"
            :src="previewUrl"
            class="bp-image"
            :class="{ ready: previewReady }"
            alt=""
            @load="onPreviewLoad"
            @error="onPreviewError"
          />
          <div v-if="!previewReady" class="bp-loading"><span class="spinner"></span><span>正在加载预览</span></div>
        </div>
        <PdfPreview v-else-if="previewKind === 'pdf'" :key="previewUrl" :src="previewUrl" />
        <div v-else-if="previewKind === 'video'" class="bp-stage">
          <video
            :key="previewUrl"
            class="bp-video"
            :src="previewUrl"
            controls
            preload="metadata"
            @error="onPreviewError"
          ></video>
        </div>
        <div v-else-if="previewKind === 'audio'" class="bp-audio">
          <span class="bp-audio-title">音频预览</span>
          <audio :key="previewUrl" :src="previewUrl" controls preload="metadata" @error="onPreviewError"></audio>
        </div>
      </template>
      <div v-else-if="previewFailed" class="diff-empty">无法显示该文件预览</div>
      <div v-else class="diff-empty">{{ previewUrl ? '暂不支持预览该类型的二进制文件' : '二进制文件' }}</div>
    </div>
    <div v-else-if="!loading && !pending && !hunks.length" class="diff-empty">没有可显示的差异</div>
    <div v-else-if="hunks.length" class="v-content" :style="contentStyle">
      <template v-for="r in visibleRows" :key="r.key">
        <div
          v-if="r.kind === 'hunk'"
          class="hunk-head v-row"
          :class="{ 'hunk-cur': r.hunkIndex === activeHunkIndex }"
          :style="{ transform: `translateY(${r.y}px)`, height: r.h + 'px' }"
        >
          <span class="hh-text">{{ r.header }}</span>
          <button v-if="canHunk" class="hunk-btn" :disabled="busy" @click="emitHunk(hunks[r.hunkIndex])">
            {{ staged ? '取消暂存此块' : '暂存此块' }}
          </button>
        </div>
        <div
          v-else-if="r.kind === 'line'"
          class="dline v-row"
          :class="[r.line?.type, { 'chg-cur': r.block >= 0 && r.block === safeChangeIndex }]"
          :style="{ transform: `translateY(${r.y}px)`, height: r.h + 'px' }"
        >
          <span class="no">{{ r.line?.oldNo ?? '' }}</span>
          <span class="no">{{ r.line?.newNo ?? '' }}</span>
          <span class="sign">{{ r.line?.type === 'add' ? '+' : r.line?.type === 'del' ? '−' : ' ' }}</span>
          <span class="code">{{ r.line?.text ?? '' }}</span>
        </div>
        <div
          v-else
          class="split-row v-row"
          :class="{ stacked: layout.stack, 'chg-cur': r.block >= 0 && r.block === safeChangeIndex }"
          :style="{ transform: `translateY(${r.y}px)`, height: r.h + 'px' }"
        >
          <div
            class="side"
            :class="r.left ? r.left.type : 'empty'"
            :style="layout.stack && r.left ? { height: r.lh + 'px' } : undefined"
          >
            <span class="no">{{ r.left?.oldNo ?? '' }}</span>
            <span class="code">{{ r.left ? r.left.text : '' }}</span>
          </div>
          <div
            class="side right"
            :class="layout.stack && r.right === r.left ? 'empty' : r.right ? r.right.type : 'empty'"
            :style="layout.stack && r.right && r.right !== r.left ? { height: r.rh + 'px' } : undefined"
          >
            <span class="no">{{ r.right?.newNo ?? '' }}</span>
            <span class="code">{{ r.right ? r.right.text : '' }}</span>
          </div>
        </div>
      </template>
    </div>
  </div>
</template>

<style scoped>
.diff-body {
  position: relative;
  flex: 1;
  min-width: 0;
  min-height: 0;
  overflow: auto;
  scrollbar-gutter: stable;
  container-type: inline-size;
  font-family: var(--mono);
  font-size: 13.5px;
  font-weight: 450;
  line-height: 23px;
  font-variant-ligatures: none;
  font-feature-settings: "liga" 0, "calt" 0;
  padding-bottom: 28px;
  background: var(--bg);
  tab-size: 2;
}

.diff-progress {
  position: sticky;
  top: 0;
  left: 0;
  right: 0;
  height: 2px;
  margin-bottom: -2px;
  overflow: hidden;
  z-index: 12;
  pointer-events: none;
}

.diff-progress span {
  display: block;
  width: 42%;
  height: 100%;
  background: var(--blue);
  opacity: 0.72;
  transform: translateX(-110%);
  animation: diffIndet 1.05s linear infinite;
}

@keyframes diffIndet {
  from {
    transform: translateX(-110%);
  }
  to {
    transform: translateX(340%);
  }
}

.diff-body.is-loading .v-content {
  opacity: 0.55;
  transition: opacity 0.12s ease;
}

.diff-skeleton {
  padding: 22px 24px;
  display: flex;
  flex-direction: column;
  gap: 12px;
  font-family: var(--font);
}

.ds-row {
  height: 12px;
  border-radius: 4px;
  background: var(--soft);
  opacity: 0.55;
  animation: dsPulse 1.2s ease-in-out infinite;
}

@keyframes dsPulse {
  0%,
  100% {
    opacity: 0.35;
  }
  50% {
    opacity: 0.68;
  }
}

@media (prefers-reduced-motion: reduce) {
  .diff-progress span,
  .ds-row {
    animation: none;
  }
  .diff-progress span {
    transform: translateX(28%);
  }
}

.v-content {
  position: relative;
  min-width: 100%;
  width: 100%;
}

.v-row {
  position: absolute;
  left: 0;
  top: 0;
  will-change: transform;
}

.dline.chg-cur::before,
.split-row.chg-cur::before {
  content: '';
  position: absolute;
  left: 0;
  top: 0;
  bottom: 0;
  width: 3px;
  z-index: 1;
  background: var(--blue);
  pointer-events: none;
  transform-origin: center top;
  animation: chgBar 0.22s var(--ease-out);
}

.dline.chg-cur,
.split-row.chg-cur {
  box-shadow: inset 0 0 0 999px var(--diff-cur);
}

@keyframes chgBar {
  from {
    transform: scaleY(0.4);
    opacity: 0.5;
  }
  to {
    transform: scaleY(1);
    opacity: 1;
  }
}

.hunk-head {
  width: 100%;
  box-sizing: border-box;
  background: var(--diff-hunk-bg);
  color: var(--ink-3);
  font-size: 12px;
  font-weight: 500;
  line-height: 28px;
  padding: 0 10px 0 14px;
  height: 28px;
  white-space: pre;
  border-bottom: 1px solid var(--line-soft);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  transition: background-color 0.12s ease, color 0.12s ease;
}

.hunk-head.hunk-cur {
  background: color-mix(in srgb, var(--blue) 8%, var(--diff-hunk-bg));
  color: var(--ink-2);
  box-shadow: inset 3px 0 0 rgba(var(--blue-rgb), 0.7);
}

.hh-text {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  letter-spacing: 0.1px;
}

.hunk-btn {
  flex: none;
  height: 22px;
  padding: 0 7px;
  border-radius: 5px;
  font-family: var(--font);
  font-size: 11.5px;
  font-weight: 450;
  color: var(--blue);
  background: transparent;
  border: none;
  white-space: nowrap;
  opacity: 0;
  transition: opacity 0.12s ease, background 0.12s ease;
}

.hunk-head:hover .hunk-btn,
.hunk-btn:focus-visible {
  opacity: 1;
}

.hunk-btn:hover:not(:disabled) {
  background: rgba(var(--blue-rgb), 0.09);
}

.hunk-btn:active:not(:disabled) {
  background: rgba(var(--blue-rgb), 0.15);
}

.hunk-btn:disabled {
  opacity: 0.4;
}

.dline {
  width: 100%;
  box-sizing: border-box;
  display: flex;
  align-items: flex-start;
  white-space: normal;
}

.dline .no {
  width: 42px;
  flex: none;
  text-align: right;
  padding-right: 9px;
  font-size: 12px;
  line-height: 23px;
  color: var(--diff-no);
  user-select: none;
}

.dline .sign {
  width: 18px;
  flex: none;
  text-align: center;
  line-height: 23px;
  color: var(--ink-3);
  font-weight: 500;
}

.dline .code {
  flex: 1;
  min-width: 0;
  padding-right: 16px;
  line-height: 23px;
  color: var(--ink);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  word-break: break-all;
  line-break: anywhere;
}

.dline.add {
  background: var(--diff-add-bg);
}

.dline.add .code,
.dline.add .sign {
  color: var(--diff-add-ink);
}

.dline.add .no {
  color: var(--diff-add-no);
}

.dline.del {
  background: var(--diff-del-bg);
}

.dline.del .code,
.dline.del .sign {
  color: var(--diff-del-ink);
}

.dline.del .no {
  color: var(--diff-del-no);
}

.diff-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  height: 100%;
  color: var(--ink-3);
  font-family: var(--font);
  font-size: 13px;
  letter-spacing: 0.1px;
}

.diff-empty.loading {
  flex-direction: row;
  gap: 8px;
}

.diff-body.binary {
  overflow: hidden;
  padding-bottom: 0;
}

.binary-preview {
  width: 100%;
  height: 100%;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background: var(--bg);
}

.bp-stage {
  position: relative;
  flex: 1;
  min-height: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  overflow: auto;
  background: var(--sidebar);
}

.bp-image {
  display: block;
  max-width: 100%;
  max-height: 100%;
  object-fit: contain;
  border-radius: 3px;
  opacity: 0;
  background: repeating-conic-gradient(var(--checker-a) 0% 25%, var(--checker-b) 0% 50%) 50% / 14px 14px;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.1), 0 12px 32px rgba(0, 0, 0, 0.08);
}

.bp-image.ready {
  opacity: 1;
}

.bp-loading {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  color: var(--ink-3);
  font-family: var(--font);
  font-size: 13px;
}

.bp-video {
  display: block;
  max-width: 100%;
  max-height: 100%;
  border-radius: 4px;
  background: var(--video-bg);
}

.bp-audio {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 14px;
  padding: 24px;
}

.bp-audio-title {
  color: var(--ink-2);
  font-family: var(--font);
  font-size: 13px;
  font-weight: 500;
}

.bp-audio audio {
  width: min(380px, 80%);
}

.split-row {
  width: 100%;
  box-sizing: border-box;
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
}

.split-row .side {
  display: flex;
  align-items: flex-start;
  white-space: normal;
  min-width: 0;
  overflow: hidden;
}

.split-row .side.right {
  border-left: 1px solid var(--line);
}

.split-row .no {
  width: 42px;
  flex: none;
  text-align: right;
  padding-right: 9px;
  font-size: 12px;
  line-height: 23px;
  color: var(--diff-no);
  user-select: none;
}

.split-row .code {
  flex: 1;
  min-width: 0;
  padding-right: 12px;
  line-height: 23px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  word-break: break-all;
  line-break: anywhere;
}

.split-row.stacked {
  display: flex;
  flex-direction: column;
}

.split-row.stacked .side {
  flex: none;
}

.split-row.stacked .side.right {
  border-left: none;
}

.split-row.stacked .side.empty {
  display: none;
}

.side.add {
  background: var(--diff-add-bg);
}

.side.add .code {
  color: var(--diff-add-ink);
}

.side.add .no {
  color: var(--diff-add-no);
}

.side.del {
  background: var(--diff-del-bg);
}

.side.del .code {
  color: var(--diff-del-ink);
}

.side.del .no {
  color: var(--diff-del-no);
}

.side.empty {
  background: var(--diff-empty-bg);
}
</style>