import { computed, onBeforeUnmount, onMounted, ref, type CSSProperties, type Ref } from 'vue'

interface PaneResizeOptions {
  min: number
  max: number
  reserve: number
}

/**
 * 可拖拽分栏宽度：拖拽 / 方向键调整，双击恢复默认，宽度持久化到 localStorage。
 * reserve 为同窗口内需要留给其余区域的宽度。
 */
export function usePaneResize(paneEl: Ref<HTMLElement | null>, storageKey: string, opts: PaneResizeOptions) {
  function readSaved(): number | null {
    try {
      const v = Number(window.localStorage.getItem(storageKey))
      return Number.isFinite(v) && v > 0 ? v : null
    } catch {
      return null
    }
  }

  const saved = ref<number | null>(readSaved())
  const winW = ref(window.innerWidth)
  const resizing = ref(false)
  let startX = 0
  let startW = 0
  let dragW: number | null = null
  let captureEl: HTMLElement | null = null
  let rafId = 0
  let pendingX = 0

  const maxAllowed = computed(() => Math.max(opts.min, Math.min(opts.max, winW.value - opts.reserve)))
  const widthPx = computed(() =>
    saved.value == null ? null : Math.round(Math.min(maxAllowed.value, Math.max(opts.min, saved.value)))
  )
  const style = computed<CSSProperties>(() => (widthPx.value == null ? {} : { width: `${widthPx.value}px` }))

  function persist(v: number | null): void {
    try {
      if (v == null) window.localStorage.removeItem(storageKey)
      else window.localStorage.setItem(storageKey, String(v))
    } catch {}
  }

  function setWidth(v: number, save: boolean): void {
    const next = Math.round(Math.min(maxAllowed.value, Math.max(opts.min, v)))
    saved.value = next
    if (save) persist(next)
  }

  function currentPx(): number {
    const rect = paneEl.value?.getBoundingClientRect()
    return Math.round(rect?.width ?? widthPx.value ?? opts.min)
  }

  function onPointerDown(e: PointerEvent): void {
    if (e.button !== 0) return
    e.preventDefault()
    resizing.value = true
    startX = e.clientX
    startW = currentPx()
    captureEl = e.currentTarget as HTMLElement | null
    try {
      captureEl?.setPointerCapture(e.pointerId)
    } catch {
      captureEl = null
    }
    document.body.classList.add('col-resizing')
    window.addEventListener('pointermove', onPointerMove)
    window.addEventListener('pointerup', onPointerUp)
    window.addEventListener('pointercancel', onPointerUp)
  }

  function applyDrag(): void {
    rafId = 0
    if (!resizing.value) return
    const next = Math.round(Math.min(maxAllowed.value, Math.max(opts.min, startW + pendingX - startX)))
    dragW = next
    // 拖拽中直接写 DOM 宽度，按帧合并，避免触发响应式重渲染
    const el = paneEl.value
    if (el) el.style.width = `${next}px`
  }

  function onPointerMove(e: PointerEvent): void {
    if (!resizing.value) return
    pendingX = e.clientX
    if (!rafId) rafId = window.requestAnimationFrame(applyDrag)
  }

  function onPointerUp(e?: PointerEvent): void {
    if (!resizing.value) return
    if (rafId) {
      window.cancelAnimationFrame(rafId)
      rafId = 0
    }
    if (e?.type === 'pointerup') {
      pendingX = e.clientX
      const next = Math.round(Math.min(maxAllowed.value, Math.max(opts.min, startW + pendingX - startX)))
      dragW = next
      const el = paneEl.value
      if (el) el.style.width = `${next}px`
    }
    resizing.value = false
    if (dragW != null) {
      saved.value = dragW
      dragW = null
    }
    if (e && captureEl?.hasPointerCapture(e.pointerId)) captureEl.releasePointerCapture(e.pointerId)
    captureEl = null
    document.body.classList.remove('col-resizing')
    window.removeEventListener('pointermove', onPointerMove)
    window.removeEventListener('pointerup', onPointerUp)
    window.removeEventListener('pointercancel', onPointerUp)
    if (saved.value != null) persist(widthPx.value)
  }

  function reset(): void {
    saved.value = null
    persist(null)
  }

  function onKeyDown(e: KeyboardEvent): void {
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault()
      const step = e.shiftKey ? 48 : 16
      setWidth(currentPx() + (e.key === 'ArrowRight' ? step : -step), true)
    } else if (e.key === 'Home') {
      e.preventDefault()
      reset()
    }
  }

  function onWinResize(): void {
    winW.value = window.innerWidth
  }

  onMounted(() => window.addEventListener('resize', onWinResize))
  onBeforeUnmount(() => {
    onPointerUp()
    window.removeEventListener('resize', onWinResize)
  })

  return {
    style,
    resizing,
    widthPx,
    maxAllowed,
    onPointerDown,
    onKeyDown,
    reset
  }
}
