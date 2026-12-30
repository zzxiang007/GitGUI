<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import * as pdfjs from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import type { PDFDocumentLoadingTask, PDFDocumentProxy, RenderTask } from 'pdfjs-dist'
import Icon from './Icon.vue'

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl

const props = defineProps<{ src: string }>()

const doc = shallowRef<PDFDocumentProxy | null>(null)
const loading = ref(true)
const error = ref('')
const pageNum = ref(1)
const pageCount = ref(0)
const zoom = ref(100)
const fit = ref(true)
const stageEl = ref<HTMLElement | null>(null)
const canvasEl = ref<HTMLCanvasElement | null>(null)

let loadTask: PDFDocumentLoadingTask | null = null
let renderTask: RenderTask | null = null
let renderSeq = 0
let disposed = false
let ro: ResizeObserver | null = null
let resizeTimer: number | undefined

const canPrev = computed(() => pageNum.value > 1)
const canNext = computed(() => pageNum.value < pageCount.value)

async function renderPage(): Promise<void> {
  const d = doc.value
  const canvas = canvasEl.value
  const stage = stageEl.value
  if (!d || !canvas || !stage) return
  const seq = ++renderSeq
  renderTask?.cancel()
  try {
    const page = await d.getPage(pageNum.value)
    if (seq !== renderSeq || disposed) return
    const base = page.getViewport({ scale: 1 })
    const available = Math.max(120, stage.clientWidth - 48)
    const scale = fit.value ? Math.max(0.2, Math.min(3, available / base.width)) : zoom.value / 100
    if (fit.value) zoom.value = Math.round(scale * 100)
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    const cssVp = page.getViewport({ scale })
    const vp = page.getViewport({ scale: scale * dpr })
    canvas.width = Math.max(1, Math.floor(vp.width))
    canvas.height = Math.max(1, Math.floor(vp.height))
    canvas.style.width = `${Math.floor(cssVp.width)}px`
    canvas.style.height = `${Math.floor(cssVp.height)}px`
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    renderTask = page.render({ canvasContext: ctx, viewport: vp })
    await renderTask.promise
    if (seq === renderSeq) error.value = ''
  } catch (e) {
    if ((e as { name?: string })?.name === 'RenderingCancelledException') return
    if (seq === renderSeq && !disposed) error.value = 'PDF 页面渲染失败'
  }
}

async function loadPdf(): Promise<void> {
  disposed = false
  loading.value = true
  error.value = ''
  pageNum.value = 1
  pageCount.value = 0
  zoom.value = 100
  fit.value = true
  renderTask?.cancel()
  renderTask = null
  try {
    await loadTask?.destroy()
    await doc.value?.destroy()
  } catch {
    /* 忽略旧文档销毁错误 */
  }
  doc.value = null
  let task: PDFDocumentLoadingTask | null = null
  try {
    task = pdfjs.getDocument({ url: props.src, isEvalSupported: false })
    loadTask = task
    const d = await task.promise
    if (disposed || task !== loadTask) {
      void d.destroy()
      return
    }
    doc.value = d
    pageCount.value = d.numPages
    loading.value = false
    await nextTick()
    await renderPage()
  } catch {
    if (disposed || (task && task !== loadTask)) return
    loading.value = false
    error.value = '无法加载 PDF 预览'
  }
}

function goPage(delta: number): void {
  const next = pageNum.value + delta
  if (next < 1 || next > pageCount.value) return
  pageNum.value = next
  if (stageEl.value) stageEl.value.scrollTop = 0
  void renderPage()
}

function zoomBy(delta: number): void {
  if (loading.value || error.value) return
  fit.value = false
  zoom.value = Math.max(50, Math.min(300, zoom.value + delta))
  void renderPage()
}

function fitWidth(): void {
  if (loading.value || error.value) return
  fit.value = true
  void renderPage()
}

watch(
  () => props.src,
  () => {
    void loadPdf()
  }
)

onMounted(() => {
  void loadPdf()
  if (typeof ResizeObserver !== 'undefined' && stageEl.value) {
    ro = new ResizeObserver(() => {
      if (!fit.value || loading.value || error.value) return
      window.clearTimeout(resizeTimer)
      resizeTimer = window.setTimeout(() => void renderPage(), 80)
    })
    ro.observe(stageEl.value)
  }
})

onBeforeUnmount(() => {
  disposed = true
  window.clearTimeout(resizeTimer)
  ro?.disconnect()
  renderTask?.cancel()
  void loadTask?.destroy()
  void doc.value?.destroy()
})
</script>

<template>
  <div class="pdf-preview">
    <div class="pdf-bar">
      <button type="button" class="pdf-btn flip" :disabled="loading || !canPrev" title="上一页" @click="goPage(-1)">
        <Icon name="chevron-right" :size="13" :stroke="2" />
      </button>
      <span class="pdf-count">{{ loading ? '– / –' : pageCount ? `${pageNum} / ${pageCount}` : '0 / 0' }}</span>
      <button type="button" class="pdf-btn" :disabled="loading || !canNext" title="下一页" @click="goPage(1)">
        <Icon name="chevron-right" :size="13" :stroke="2" />
      </button>
      <span class="pdf-sep"></span>
      <button type="button" class="pdf-btn" :disabled="loading || !!error" title="缩小" @click="zoomBy(-25)">
        <Icon name="minus" :size="13" :stroke="2" />
      </button>
      <button type="button" class="pdf-zoom" :disabled="loading || !!error" title="适合宽度" @click="fitWidth">
        {{ zoom }}%
      </button>
      <button type="button" class="pdf-btn" :disabled="loading || !!error" title="放大" @click="zoomBy(25)">
        <Icon name="plus" :size="13" :stroke="2" />
      </button>
    </div>
    <div ref="stageEl" class="pdf-stage">
      <div v-if="loading" class="pdf-state"><span class="spinner"></span><span>正在加载预览</span></div>
      <div v-else-if="error" class="pdf-state">{{ error }}</div>
      <canvas v-show="!loading && !error" ref="canvasEl" class="pdf-canvas"></canvas>
    </div>
  </div>
</template>

<style scoped>
.pdf-preview {
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background: #fff;
}

.pdf-bar {
  flex: none;
  height: 38px;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 2px;
  border-bottom: 1px solid var(--line-soft);
  background: #fff;
  font-family: var(--font);
}

.pdf-btn {
  width: 24px;
  height: 24px;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  border: 0;
  border-radius: 5px;
  color: var(--ink-2);
  background: transparent;
  transition: background 0.12s ease, color 0.12s ease;
}

.pdf-btn:hover:not(:disabled),
.pdf-zoom:hover:not(:disabled) {
  background: rgba(0, 0, 0, 0.055);
  color: var(--ink);
}

.pdf-btn:active:not(:disabled) {
  background: rgba(0, 0, 0, 0.09);
}

.pdf-btn:disabled,
.pdf-zoom:disabled {
  opacity: 0.32;
}

.pdf-btn.flip {
  transform: rotate(180deg);
}

.pdf-count {
  min-width: 52px;
  text-align: center;
  font-size: 12px;
  font-weight: 500;
  color: var(--ink);
  font-variant-numeric: tabular-nums;
}

.pdf-sep {
  width: 1px;
  height: 14px;
  margin: 0 6px;
  background: var(--line-strong, rgba(0, 0, 0, 0.12));
}

.pdf-zoom {
  min-width: 46px;
  height: 24px;
  padding: 0 4px;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--ink-2);
  font-family: var(--font);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}

.pdf-stage {
  position: relative;
  flex: 1;
  min-height: 0;
  overflow: auto;
  display: flex;
  align-items: flex-start;
  justify-content: center;
  padding: 24px;
  background: var(--sidebar);
}

.pdf-canvas {
  flex: none;
  display: block;
  background: #fff;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.12), 0 10px 28px rgba(0, 0, 0, 0.07);
}

.pdf-state {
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
</style>