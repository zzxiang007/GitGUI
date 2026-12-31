<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import {
  state,
  visibleStaged,
  visibleUnstaged,
  visibleRows,
  activeRow,
  selectedSet,
  canCommit,
  commitBlockReason,
  activateRow,
  toggleStageKey,
  toggleStageSelection,
  moveActive,
  stageAll,
  unstageAll,
  discardChanges,
  doCommit,
  openCtxMenu,
  toast,
  errText,
  pendingUnmergedCount,
  openPendingResolve,
  finishPendingAction,
  abortPendingAction,
  applyHunk,
  setCommitType,
  prefetchDiff,
  cancelPrefetch,
  isModalOpen
} from '../store'
import { usePaneResize } from '../usePaneResize'
import { COMMIT_TYPES } from '../commitTypes'
import Icon from './Icon.vue'
import DiffView from './DiffView.vue'
import DiffToolbar from './DiffToolbar.vue'
import FileIcon from './FileIcon.vue'

const titleEl = ref<HTMLInputElement | null>(null)
const filterEl = ref<HTMLInputElement | null>(null)
const fileScrollEl = ref<HTMLElement | null>(null)
const listPaneEl = ref<HTMLElement | null>(null)

const {
  style: listPaneStyle,
  resizing: listResizing,
  widthPx: listWidthPx,
  onPointerDown: onListResizeStart,
  onKeyDown: onListResizeKey,
  reset: resetListWidth
} = usePaneResize(listPaneEl, 'gitgui.changesListWidth', { min: 220, max: 560, reserve: 520 })
const diffRef = ref<InstanceType<typeof DiffView> | null>(null)
const diffNav = ref({ count: 0, index: -1 })

function onDiffNav(v: { count: number; index: number }): void {
  diffNav.value = v
}

const selectedType = computed(() => COMMIT_TYPES.find((t) => t.code === state.commitType) ?? null)

const pfLineText = computed(() => {
  if (state.commitPhase === 'pull') return '正在拉取远程更新'
  if (state.commitPhase === 'checks') {
    const running = state.precommitSteps.find((s) => s.status === 'running')
    return running ? `正在${running.label}` : '正在执行提交前检查'
  }
  if (state.commitPhase === 'commit') return '正在提交'
  if (state.precommitNotice) return state.precommitNotice
  if (commitBlockReason.value) return commitBlockReason.value
  return '提交前自动拉取，仅检查暂存文件'
})

const commitBtnLabel = computed(() => {
  if (state.commitPhase === 'pull') return '拉取中'
  if (state.commitPhase === 'checks') return '检查中'
  if (state.commitPhase === 'commit') return '提交中'
  return `提交到 ${state.status?.branch ?? ''}`
})

const checkDetailText = computed(() =>
  state.precommitSteps
    .filter((s) => s.output)
    .map((s) => {
      const cmd = s.command ? ` · ${s.command}` : ''
      const status = s.status === 'skip' ? '已跳过' : s.status === 'fail' ? '未通过' : ''
      return `${s.label}${cmd}${status ? ` [${status}]` : ''}\n${s.output}`
    })
    .join('\n\n')
)

/** 仅在检查进行中、失败或有输出时展示，避免静态提示堆在提交框底部 */
const showPreflight = computed(
  () =>
    !!state.commitPhase ||
    !!state.precommitNotice ||
    state.precommitSteps.length > 0 ||
    (!!checkDetailText.value && !state.busy)
)

function toggleTypeMenu(): void {
  state.commitTypeMenu = !state.commitTypeMenu
}

function pickType(code: string): void {
  setCommitType(code)
  void nextTick(() => titleEl.value?.focus())
}

const isFiltering = computed(() => state.fileFilter.trim().length > 0)

const hasChanges = computed(() => !!state.status && state.status.staged.length + state.status.unstaged.length > 0)

const noMatch = computed(() => isFiltering.value && hasChanges.value)

const detailEmpty = computed(() => {
  if (!hasChanges.value) return { icon: 'check', tone: 'clean', title: '没有待提交的改动', sub: '工作区是干净的，可以切换分支或拉取更新' }
  if (!visibleRows.value.length) return { icon: 'search', tone: 'muted', title: '没有匹配的文件', sub: '调整筛选关键词后再试试' }
  return { icon: 'file', tone: 'muted', title: '选择一个文件查看改动', sub: '支持行内与并排对比' }
})

function discardAllUnstaged(): void {
  const st = state.status
  if (!st || !st.unstaged.length) return
  void discardChanges(st.unstaged.map((f) => f.path))
}

const pendingMeta = computed(() => {
  const p = state.status?.pending
  if (!p) return null
  if (p === 'revert') return { label: '撤销', title: '正在撤销提交' }
  if (p === 'cherry-pick') return { label: '拣选', title: '正在拣选提交' }
  if (p === 'rebase') return { label: '变基', title: '正在变基' }
  return { label: '合并', title: '正在合并' }
})

function pendingPrimary(): void {
  if (state.status?.pending === 'rebase') return
  if (pendingUnmergedCount.value > 0) void openPendingResolve()
  else void finishPendingAction()
}

function onHunk(patch: string): void {
  const row = activeRow.value
  if (!row) return
  void applyHunk(row.staged, patch, row.path)
}

function groupCount(visible: number, total: number): string {
  return isFiltering.value ? `${visible} / ${total}` : String(total)
}

function isTyping(e: KeyboardEvent): boolean {
  const t = e.target as HTMLElement | null
  return !!t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)
}

function focusFilter(): void {
  filterEl.value?.focus()
  filterEl.value?.select()
}

function clearFilter(): void {
  if (state.fileFilter) state.fileFilter = ''
  else filterEl.value?.blur()
}

function pageStep(): number {
  const h = fileScrollEl.value?.clientHeight ?? 400
  return Math.max(1, Math.floor(h / 34) - 1)
}

function onFilterEsc(e: KeyboardEvent): void {
  e.preventDefault()
  e.stopPropagation()
  if (state.fileFilter) {
    state.fileFilter = ''
    filterEl.value?.select()
  } else {
    filterEl.value?.blur()
  }
}

function onWinKey(e: KeyboardEvent): void {
  if (state.view !== 'changes' || !state.status) return
  if (state.commitTypeMenu || state.repoMenu || state.branchMenu || state.moreMenu || state.ctxMenu || state.fileCtxMenu || isModalOpen()) return
  if (e.ctrlKey || e.metaKey) {
    if (!e.altKey && e.key.toLowerCase() === 'f') {
      e.preventDefault()
      focusFilter()
    }
    return
  }
  if (e.altKey) {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      diffRef.value?.nextChange()
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      diffRef.value?.prevChange()
    }
    return
  }
  if (isTyping(e)) return
  const target = e.target as HTMLElement | null
  const onControl = !!target?.closest('button, select, a, [role="button"]')
  const key = e.key
  if (key === 'ArrowDown' || key === 'j') {
    e.preventDefault()
    moveActive(1)
  } else if (key === 'ArrowUp' || key === 'k') {
    e.preventDefault()
    moveActive(-1)
  } else if (key === 'PageDown') {
    e.preventDefault()
    moveActive(pageStep())
  } else if (key === 'PageUp') {
    e.preventDefault()
    moveActive(-pageStep())
  } else if (key === 'Home') {
    e.preventDefault()
    moveActive(-visibleRows.value.length)
  } else if (key === 'End') {
    e.preventDefault()
    moveActive(visibleRows.value.length)
  } else if (key === ' ') {
    if (onControl) return
    e.preventDefault()
    void toggleStageSelection()
  } else if (key === 'Enter') {
    if (onControl) return
    e.preventDefault()
    void openInEditor()
  } else if (key === 'Escape') {
    if (state.fileFilter) {
      e.preventDefault()
      state.fileFilter = ''
    }
  }
}

onMounted(() => window.addEventListener('keydown', onWinKey))
onBeforeUnmount(() => window.removeEventListener('keydown', onWinKey))

function scrollActiveIntoView(): void {
  void nextTick(() => {
    fileScrollEl.value?.querySelector('.file-row.active')?.scrollIntoView({ block: 'nearest' })
  })
}

watch([() => state.activeKey, () => state.fileFilter, () => visibleRows.value.length], scrollActiveIntoView)

function onKey(e: KeyboardEvent, fromTextarea: boolean): void {
  if (e.isComposing) return
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey || (!fromTextarea && !e.shiftKey))) {
    e.preventDefault()
    void doCommit()
  }
}

async function openInEditor(): Promise<void> {
  if (!activeRow.value) return
  try {
    await window.api.openFile(activeRow.value.path)
  } catch (e) {
    toast(errText(e), true)
  }
}
</script>

<template>
  <div v-if="state.status" class="workspace-wrap">
    <div v-if="pendingMeta" class="pending-bar" :class="state.status.pending">
      <span class="pb-dot"></span>
      <div class="pb-text">
        <span class="pb-title">{{ pendingMeta.title }}</span>
        <span class="pb-sub">
          {{
            state.status.pending === 'rebase'
              ? '请在终端完成或中止变基'
              : pendingUnmergedCount > 0
                ? `${pendingUnmergedCount} 个文件存在冲突`
                : '冲突已解决，等待完成提交'
          }}
        </span>
      </div>
      <span class="pb-spacer"></span>
      <button class="btn-ghost pb-btn" :disabled="state.busy" @click="abortPendingAction">
        放弃{{ pendingMeta.label }}
      </button>
      <button
        v-if="state.status.pending !== 'rebase'"
        class="btn-primary pb-btn"
        :disabled="state.busy"
        @click="pendingPrimary"
      >
        {{ pendingUnmergedCount > 0 ? '解决冲突' : '完成提交' }}
      </button>
    </div>
    <div class="workspace">
    <aside ref="listPaneEl" class="list-pane" :style="listPaneStyle">
      <div class="list-toolbar">
        <div class="search-wrap">
          <Icon name="search" :size="14" class="search-ico" />
          <input
            ref="filterEl"
            v-model="state.fileFilter"
            class="search-input"
            placeholder="筛选文件（Ctrl+F）"
            spellcheck="false"
            @keydown.esc="onFilterEsc"
          />
          <button v-if="state.fileFilter" class="search-clear" title="清除" @click="state.fileFilter = ''">
            <Icon name="x" :size="12" />
          </button>
        </div>
      </div>
      <div ref="fileScrollEl" class="file-scroll" tabindex="-1" aria-label="变更文件列表">
        <template v-if="visibleRows.length">
          <template v-if="visibleStaged.length">
            <div class="group-head">
              <span class="gh-title">已暂存 <em>{{ groupCount(visibleStaged.length, state.status.staged.length) }}</em></span>
              <button class="gh-btn" @click="unstageAll">全部取消暂存</button>
            </div>
            <div
              v-for="r in visibleStaged"
              :key="r.key"
              class="file-row"
              :class="{ sel: selectedSet.has(r.key), active: state.activeKey === r.key }"
              :title="'双击或按 Enter 打开编辑器 · 空格' + (r.staged ? '取消暂存' : '暂存')"
              @click="activateRow(r.key, $event)"
              @dblclick="openInEditor"
              @contextmenu.prevent="openCtxMenu($event, r.key)"
              @mouseenter="prefetchDiff(r)"
              @mouseleave="cancelPrefetch()"
            >
              <button class="cb checked" @click.stop="toggleStageKey(r.key)" @dblclick.stop>
                <Icon name="check" :size="11" :stroke="2.8" />
              </button>
              <FileIcon :name="r.name" :size="18" />
              <span class="f-name">{{ r.name }}</span>
              <span class="f-dir">{{ r.dir }}</span>
              <span v-if="r.file.status !== 'M' && r.file.status !== '?'" class="f-st" :class="'st-' + r.file.status">{{ r.file.status }}</span>
            </div>
          </template>
          <template v-if="visibleUnstaged.length">
            <div class="group-head">
              <span class="gh-title">未暂存 <em>{{ groupCount(visibleUnstaged.length, state.status.unstaged.length) }}</em></span>
              <span class="gh-actions">
                <button class="gh-btn danger" :disabled="state.busy" @click="discardAllUnstaged">全部丢弃</button>
                <button class="gh-btn" @click="stageAll">全部暂存</button>
              </span>
            </div>
            <div
              v-for="r in visibleUnstaged"
              :key="r.key"
              class="file-row"
              :class="{ sel: selectedSet.has(r.key), active: state.activeKey === r.key }"
              :title="'双击或按 Enter 打开编辑器 · 空格' + (r.staged ? '取消暂存' : '暂存')"
              @click="activateRow(r.key, $event)"
              @dblclick="openInEditor"
              @contextmenu.prevent="openCtxMenu($event, r.key)"
              @mouseenter="prefetchDiff(r)"
              @mouseleave="cancelPrefetch()"
            >
              <button class="cb" @click.stop="toggleStageKey(r.key)" @dblclick.stop></button>
              <FileIcon :name="r.name" :size="18" />
              <span class="f-name">{{ r.name }}</span>
              <span class="f-dir">{{ r.dir }}</span>
              <span v-if="r.file.status !== 'M' && r.file.status !== '?'" class="f-st" :class="'st-' + r.file.status">{{ r.file.status }}</span>
            </div>
          </template>
        </template>
        <div v-else class="list-empty">
          <span class="le-ico" :class="{ clean: !noMatch }">
            <Icon :name="noMatch ? 'search' : 'check'" :size="15" :stroke="2.2" />
          </span>
          <span class="le-title">{{ noMatch ? '没有匹配的文件' : '工作区干净' }}</span>
        </div>
      </div>

      <div class="commit-box">
        <div class="commit-fields">
          <div class="title-field">
            <div class="type-anchor" data-type-menu>
              <button
                type="button"
                class="type-prefix"
                :class="{ empty: !selectedType }"
                :disabled="state.busy"
                title="提交类型"
                @click.stop="toggleTypeMenu"
              >
                <span>{{ selectedType ? selectedType.code : '类型' }}</span>
                <Icon name="chevron-down" :size="11" :stroke="2" />
              </button>
              <div v-if="state.commitTypeMenu" class="popover type-pop" @mousedown.stop>
                <button
                  v-for="t in COMMIT_TYPES"
                  :key="t.code"
                  type="button"
                  class="type-option"
                  :class="{ sel: state.commitType === t.code }"
                  @click="pickType(t.code)"
                >
                  <span class="type-code">{{ t.code }}</span>
                  <span class="type-label">{{ t.label }}</span>
                  <Icon v-if="state.commitType === t.code" name="check" :size="13" :stroke="2.2" class="type-check" />
                </button>
              </div>
            </div>
            <input
              ref="titleEl"
              v-model="state.commitTitle"
              class="input"
              :disabled="state.busy"
              placeholder="提交说明（必填）"
              spellcheck="false"
              @keydown="onKey($event, false)"
            />
          </div>
          <input
            v-model="state.commitScope"
            class="scope-input"
            :disabled="state.busy"
            placeholder="模块（选填）"
            spellcheck="false"
            @keydown="onKey($event, false)"
          />
          <textarea
            v-model="state.commitDesc"
            class="textarea"
            :disabled="state.busy"
            placeholder="补充说明（选填）"
            spellcheck="false"
            @keydown="onKey($event, true)"
          ></textarea>
        </div>
        <div
          v-if="showPreflight"
          class="preflight"
          :class="{ failed: !!state.precommitNotice && !state.busy, running: !!state.commitPhase }"
        >
          <div class="pf-line">
            <span v-if="state.commitPhase" class="pf-spin"></span>
            <span
              v-else
              class="pf-dot"
              :class="{ err: !!state.precommitNotice, ok: !commitBlockReason && !state.precommitNotice }"
            ></span>
            <span class="pf-text" :title="pfLineText">{{ pfLineText }}</span>
          </div>
          <div v-if="state.precommitSteps.length" class="pf-steps">
            <span
              v-for="st in state.precommitSteps"
              :key="st.id"
              class="pf-chip"
              :class="st.status"
              :title="st.command || st.output || st.label"
            >
              <span v-if="st.status === 'running'" class="pf-chip-dot"></span>
              <Icon v-else-if="st.status === 'pass'" name="check" :size="10" :stroke="2.4" />
              <Icon v-else-if="st.status === 'fail'" name="x" :size="10" :stroke="2.4" />
              <Icon v-else name="minus" :size="10" :stroke="2.2" />
              {{ st.label }}
            </span>
            <button
              v-if="checkDetailText && !state.busy"
              type="button"
              class="pf-detail"
              @click="state.precommitExpanded = !state.precommitExpanded"
            >
              {{ state.precommitExpanded ? '收起' : '详情' }}
            </button>
          </div>
          <pre v-if="state.precommitExpanded && checkDetailText && !state.busy" class="pf-output">{{ checkDetailText }}</pre>
        </div>
        <div class="commit-actions">
          <button
            class="btn-primary"
            :disabled="!canCommit"
            :aria-busy="!!state.commitPhase"
            :title="commitBlockReason || undefined"
            @click="doCommit"
          >
            <span v-if="state.commitPhase" class="spinner sm"></span>
            {{ commitBtnLabel }}
          </button>
        </div>
      </div>
      <div
        class="pane-resizer"
        :class="{ dragging: listResizing }"
        role="separator"
        aria-orientation="vertical"
        aria-label="调整变更文件列表宽度"
        :aria-valuenow="listWidthPx ?? undefined"
        tabindex="0"
        title="拖拽调整文件列表宽度，双击恢复默认"
        @pointerdown="onListResizeStart"
        @keydown="onListResizeKey"
        @dblclick="resetListWidth"
      ></div>
    </aside>

    <section class="detail-pane">
      <template v-if="activeRow">
        <DiffToolbar
          :path="activeRow.path"
          :nav="diffNav"
          :mode="state.diffMode"
          @prev="diffRef?.prevChange()"
          @next="diffRef?.nextChange()"
          @open="openInEditor"
        >
          <span class="f-count">
            <span class="add" :class="{ zero: !state.diffAdditions }">+{{ state.diffAdditions }}</span>
            <span class="del" :class="{ zero: !state.diffDeletions }">−{{ state.diffDeletions }}</span>
          </span>
          <template #actions>
            <button
              class="icon-btn"
              :title="activeRow.staged ? '取消暂存（空格）' : '暂存文件（空格）'"
              @click="toggleStageKey(activeRow.key)"
            >
              <Icon :name="activeRow.staged ? 'circle-minus' : 'circle-plus'" :size="16" />
            </button>
          </template>
        </DiffToolbar>
        <DiffView
          ref="diffRef"
          :text="state.diffText"
          :mode="state.diffMode"
          :binary="state.diffBinary"
          :preview-source="{ path: activeRow.path, staged: activeRow.staged, untracked: activeRow.untracked }"
          :note="state.diffNote"
          :loading="state.diffLoading"
          :pending="state.diffPending"
          :staged="activeRow.staged"
          :can-hunk="!activeRow.untracked && activeRow.file.status !== 'U'"
          :busy="state.hunkBusy || state.busy"
          @hunk="onHunk"
          @nav="onDiffNav"
        />
      </template>
      <div v-else class="diff-empty">
        <span class="de-ico" :class="detailEmpty.tone">
          <Icon :name="detailEmpty.icon" :size="18" :stroke="2.2" />
        </span>
        <div class="de-title">{{ detailEmpty.title }}</div>
      </div>
    </section>
    </div>
  </div>
</template>

<style scoped>
.workspace-wrap {
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.pending-bar {
  flex: none;
  display: flex;
  align-items: center;
  gap: 9px;
  min-height: 40px;
  padding: 6px 14px;
  background: var(--warm-bg);
  border-bottom: 1px solid rgba(var(--amber-rgb), 0.16);
}

.pb-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--amber);
  box-shadow: 0 0 0 3px rgba(var(--amber-rgb), 0.18);
  flex: none;
}

.pb-text {
  display: flex;
  align-items: baseline;
  gap: 8px;
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
}

.pb-title {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--ink);
  flex: none;
}

.pb-sub {
  font-size: 12px;
  color: var(--ink-2);
  overflow: hidden;
  text-overflow: ellipsis;
}

.pb-spacer {
  flex: 1;
  min-width: 0;
}

.pb-btn {
  flex: none;
  height: 27px;
  padding: 0 11px;
  font-size: 12px;
  border-radius: 8px;
}

.workspace {
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: flex;
  overflow: hidden;
}

.workspace .list-pane {
  position: relative;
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

.file-scroll {
  flex: 1;
  overflow-y: auto;
  overflow-x: hidden;
  scrollbar-gutter: stable;
  padding: 0 8px 12px;
  min-height: 0;
}

.group-head {
  position: sticky;
  top: 0;
  z-index: 2;
  display: flex;
  align-items: center;
  justify-content: space-between;
  height: 32px;
  padding: 0 4px 0 8px;
  margin: 4px 0 2px;
  background: var(--sidebar);
  border-radius: 6px;
}

.gh-title {
  font-size: 11.5px;
  font-weight: 500;
  letter-spacing: 0.1px;
  color: var(--ink-3);
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.gh-title em {
  font-style: normal;
  font-family: var(--font);
  font-variant-numeric: tabular-nums;
  font-weight: 450;
  font-size: 11.5px;
  color: var(--ink-3);
  line-height: 1.45;
}

.gh-btn {
  font-size: 11.5px;
  font-weight: 500;
  color: var(--ink-3);
  padding: 2px 6px;
  border-radius: 5px;
  transition: background 0.12s ease, color 0.12s ease, transform 0.1s ease;
}

.gh-btn:hover:not(:disabled) {
  background: var(--hover);
  color: var(--ink);
}

.gh-btn:active:not(:disabled) {
  transform: scale(0.94);
}

.gh-actions {
  display: inline-flex;
  align-items: center;
  gap: 1px;
}

.gh-btn.danger:hover:not(:disabled) {
  color: var(--red);
  background: var(--red-tint);
}

.gh-btn:disabled {
  opacity: 0.45;
}

.file-row {
  height: 32px;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 8px;
  border-radius: 6px;
  cursor: default;
  content-visibility: auto;
  contain-intrinsic-size: auto 32px;
  transition: background 0.1s ease;
}

.file-row:hover {
  background: var(--hover);
}

.file-row:not(.sel):active {
  background: var(--hover-strong);
}

/* 轻量选中：淡蓝底，保留文字与状态色 */
.file-row.sel {
  background: var(--sel);
}

.file-row.sel:hover {
  background: var(--sel-hover);
}

.file-row.sel:active {
  background: var(--sel-press);
}

.file-row.sel .f-name {
  color: var(--ink);
  font-weight: 600;
}

.cb {
  position: relative;
  width: 16px;
  height: 16px;
  flex: none;
  border: 1px solid var(--line-check);
  border-radius: 4px;
  background: var(--field);
  display: inline-grid;
  place-items: center;
  color: var(--on-accent);
  transition: border-color 0.12s ease, background 0.12s ease, transform 0.1s ease;
}

.cb::before {
  content: '';
  position: absolute;
  inset: -7px;
}

.cb:hover {
  border-color: rgba(var(--blue-rgb), 0.6);
}

.cb:active {
  transform: scale(0.88);
}

.cb.checked {
  background: var(--blue-fill);
  border-color: transparent;
  animation: cbPop 0.16s ease-out;
}

.file-row.sel .cb.checked {
  background: var(--blue-fill);
  border-color: transparent;
  color: var(--on-accent);
}

@keyframes cbPop {
  0% {
    transform: scale(0.84);
  }
  65% {
    transform: scale(1.08);
  }
  100% {
    transform: scale(1);
  }
}

.f-name {
  font-size: 13px;
  font-weight: 450;
  color: var(--ink);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  flex: none;
  max-width: 66%;
}

.f-dir {
  font-size: 12px;
  font-weight: 450;
  color: var(--ink-3);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  flex: 1;
  min-width: 0;
}

.commit-box {
  flex: none;
  min-width: 0;
  border-top: 1px solid var(--line);
  padding: 12px 12px 14px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  background: var(--surface);
}

.commit-fields {
  display: flex;
  flex-direction: column;
  background: var(--soft);
  border-radius: 8px;
  transition: background 0.12s ease, box-shadow 0.12s ease;
}

.commit-fields:focus-within {
  background: var(--field);
  box-shadow: 0 0 0 2px var(--blue-ring), inset 0 0 0 1px rgba(var(--blue-rgb), 0.55);
}

.title-field {
  position: relative;
  display: flex;
  align-items: center;
  height: 34px;
  background: transparent;
  border: none;
  border-radius: 8px 8px 0 0;
  transition: background 0.12s ease, box-shadow 0.12s ease;
}

.type-anchor {
  position: relative;
  flex: none;
  display: flex;
  align-items: center;
  padding-left: 5px;
}

.type-prefix {
  height: 24px;
  padding: 0 5px 0 7px;
  border-radius: 5px;
  display: inline-flex;
  align-items: center;
  gap: 3px;
  font-family: var(--mono);
  font-size: 12px;
  font-weight: 500;
  letter-spacing: -0.1px;
  color: var(--ink-2);
  transition: background 0.12s ease, transform 0.1s ease;
}

.type-prefix svg {
  color: var(--ink-3);
}

.type-prefix:hover {
  background: var(--chip-neutral);
}

.type-prefix:active:not(:disabled) {
  transform: scale(0.95);
}

.type-prefix.empty {
  background: var(--chip-neutral);
  color: var(--ink-3);
  font-family: var(--font);
  font-size: 12px;
  padding: 0 6px;
}

.type-pop {
  left: -3px;
  bottom: calc(100% + 10px);
  width: 214px;
  max-height: min(360px, 48vh);
  overflow-y: auto;
  padding: 5px;
  transform-origin: bottom left;
  animation-name: typePopIn;
}

@keyframes typePopIn {
  from {
    opacity: 0;
    transform: translateY(4px) scale(0.985);
  }
  to {
    opacity: 1;
    transform: translateY(0) scale(1);
  }
}

.type-option {
  width: 100%;
  height: 30px;
  padding: 0 7px 0 6px;
  border-radius: 5px;
  display: flex;
  align-items: center;
  gap: 8px;
  transition: background 0.1s ease;
}

.type-option:hover {
  background: var(--hover);
}

.type-option:active {
  background: var(--hover-strong);
}

.type-code {
  width: 62px;
  flex: none;
  height: 20px;
  padding: 0 0 0 2px;
  display: inline-flex;
  align-items: center;
  justify-content: flex-start;
  font-family: var(--mono);
  font-size: 11.5px;
  font-weight: 500;
  line-height: 1;
  color: var(--ink-3);
}

.type-option.sel .type-code {
  color: var(--blue-press);
}

.type-option.sel {
  background: rgba(var(--blue-rgb), 0.09);
}

.type-label {
  flex: 1;
  text-align: left;
  font-size: 13px;
  color: var(--ink-2);
}

.type-option.sel .type-label {
  color: var(--ink);
  font-weight: 500;
}

.type-check {
  flex: none;
  color: var(--blue);
}

.title-field .input {
  flex: 1;
  min-width: 0;
  height: 34px;
  padding: 0 9px 0 5px;
  font-size: 13px;
  font-weight: 450;
  background: transparent;
  border: none;
  box-shadow: none;
}

.title-field .input:focus {
  background: transparent;
  border: none;
  box-shadow: none;
}

.scope-input {
  height: 30px;
  width: 100%;
  background: transparent;
  border: none;
  border-top: 1px solid var(--line-soft);
  border-radius: 0;
  padding: 0 10px;
  font-size: 13px;
  font-weight: 450;
  user-select: text;
  box-shadow: none;
}

.scope-input:focus {
  background: transparent;
  box-shadow: none;
}

.scope-input:disabled {
  opacity: 0.65;
}

.textarea:focus {
  background: transparent;
  box-shadow: none;
}

.textarea {
  height: 46px;
  width: 100%;
  resize: none;
  background: transparent;
  border: none;
  border-top: 1px solid var(--line-soft);
  border-radius: 0 0 8px 8px;
  padding: 7px 10px;
  font-size: 13px;
  line-height: 1.5;
  user-select: text;
  box-shadow: none;
}

.commit-fields input::placeholder,
.commit-fields textarea::placeholder {
  font-size: 12px;
  font-weight: 450;
  letter-spacing: 0.1px;
  color: var(--ink-4);
}

.commit-actions {
  display: flex;
  justify-content: stretch;
  align-items: center;
  gap: 7px;
}

.commit-actions .btn-primary {
  flex: 1;
  min-width: 0;
  max-width: 100%;
  height: 30px;
  border-radius: 7px;
  font-size: 13px;
  overflow: hidden;
  text-overflow: ellipsis;
}

.preflight {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.pf-line {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  min-width: 0;
  font-size: 11.5px;
  line-height: 16px;
  color: var(--ink-3);
}

.pf-dot {
  flex: none;
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--ink-4);
  margin-top: 5px;
}

.pf-dot.ok {
  background: var(--green);
}

.pf-dot.err {
  background: var(--red);
}

.pf-spin {
  flex: none;
  width: 10px;
  height: 10px;
  margin-top: 2px;
  border: 1.5px solid var(--spinner-track);
  border-top-color: var(--blue);
  border-radius: 50%;
  animation: pf-spin 0.8s linear infinite;
}

@keyframes pf-spin {
  to {
    transform: rotate(360deg);
  }
}

.pf-text {
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
}

.preflight.failed .pf-text {
  color: var(--red);
}

.pf-steps {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
}

.pf-chip {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  height: 20px;
  padding: 0 7px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 500;
  background: var(--chip-neutral);
  color: var(--ink-2);
  white-space: nowrap;
}

.pf-chip.pass {
  color: var(--green);
  background: var(--green-tint);
}

.pf-chip.fail {
  color: var(--red);
  background: var(--red-tint);
}

.pf-chip.skip {
  color: var(--ink-3);
}

.pf-chip.running {
  color: var(--blue);
  background: var(--blue-tint);
}

.pf-chip-dot {
  width: 8px;
  height: 8px;
  border: 1.5px solid rgba(var(--blue-rgb), 0.25);
  border-top-color: var(--blue);
  border-radius: 50%;
  animation: pf-spin 0.8s linear infinite;
}

.pf-detail {
  margin-left: auto;
  height: 20px;
  padding: 0 2px;
  font-size: 11.5px;
  color: var(--ink-3);
}

.pf-detail:hover {
  color: var(--blue);
}

.pf-output {
  margin: 0;
  max-height: 72px;
  overflow: auto;
  padding: 6px 7px;
  border-radius: 6px;
  background: var(--field);
  border: 1px solid var(--line-soft);
  font-family: var(--mono);
  font-size: 11.5px;
  line-height: 1.5;
  color: var(--ink-2);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.title-field .input:disabled,
.textarea:disabled,
.type-prefix:disabled {
  opacity: 0.65;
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

.diff-empty {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 32px;
  text-align: center;
  background: var(--bg);
}

.de-ico {
  width: auto;
  height: auto;
  margin-bottom: 2px;
  display: inline-grid;
  place-items: center;
  color: var(--ink-4);
  background: transparent;
}

.de-ico.clean {
  color: var(--green);
  background: transparent;
}

.de-title {
  font-size: 14px;
  font-weight: 500;
  color: var(--ink-2);
  letter-spacing: -0.1px;
  line-height: 1.35;
}

.list-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  padding: 56px 16px;
  text-align: center;
}

.le-ico {
  width: auto;
  height: auto;
  margin-bottom: 2px;
  display: inline-grid;
  place-items: center;
  color: var(--ink-4);
  background: transparent;
}

.le-ico.clean {
  color: var(--green);
  background: transparent;
}

.le-title {
  font-size: 12.5px;
  font-weight: 450;
  color: var(--ink-3);
  line-height: 1.4;
}
</style>