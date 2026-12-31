<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import * as s from './store'
import { state } from './store'
import Icon from './components/Icon.vue'
import WelcomeView from './components/WelcomeView.vue'
import WorkspaceView from './components/WorkspaceView.vue'
import HistoryView from './components/HistoryView.vue'
import ExplorerView from './components/ExplorerView.vue'
import BranchMenu from './components/BranchMenu.vue'
import CloneModal from './components/CloneModal.vue'
import FolderPickerModal from './components/FolderPickerModal.vue'
import ConflictModal from './components/ConflictModal.vue'
import CompareModal from './components/CompareModal.vue'
import FileBranchCompareModal from './components/FileBranchCompareModal.vue'
import ConfirmModal from './components/ConfirmModal.vue'
import StatsView from './components/StatsView.vue'
import AboutModal from './components/AboutModal.vue'

const root = ref<HTMLElement | null>(null)
const windowFocused = ref(true)
const aboutOpen = ref(false)

function openAbout(): void {
  state.repoMenu = false
  state.branchMenu = false
  state.moreMenu = false
  aboutOpen.value = true
}

const toastExpanded = ref(false)
watch(
  () => state.toast,
  () => {
    toastExpanded.value = false
  }
)

function toggleToastRaw(): void {
  toastExpanded.value = !toastExpanded.value
  if (toastExpanded.value) s.pinToast()
}

function pauseToast(): void {
  s.pauseToast()
}

function resumeToast(): void {
  s.resumeToast()
}

/** 切页时给内容区一个短促的淡入，让视图切换有明确的落点 */
const mainEnter = ref(false)
let viewEnterTimer: number | undefined
watch(
  () => state.view,
  () => {
    if (viewEnterTimer !== undefined) window.clearTimeout(viewEnterTimer)
    mainEnter.value = false
    requestAnimationFrame(() => {
      mainEnter.value = true
      viewEnterTimer = window.setTimeout(() => {
        mainEnter.value = false
        viewEnterTimer = undefined
      }, 180)
    })
  }
)

const pulling = computed(() => state.syncAction === 'pull')
const pushing = computed(() => state.syncAction === 'push')
const fetching = computed(() => state.syncAction === 'fetch')
const updatePromptVisible = computed(() => s.shouldShowUpdatePrompt())

function onWinBlur(): void {
  windowFocused.value = false
}
function onWinFocusChrome(): void {
  windowFocused.value = true
}

function winMin(): void {
  window.api.winMin()
}
function winMax(): void {
  window.api.winMax()
}
function winClose(): void {
  window.api.winClose()
}

function toggleRepoMenu(): void {
  state.repoMenu = !state.repoMenu
  state.branchMenu = false
  state.moreMenu = false
}
function toggleMoreMenu(): void {
  state.moreMenu = !state.moreMenu
  state.repoMenu = false
  state.branchMenu = false
}
function openFromMenu(): void {
  state.repoMenu = false
  void s.openRepoDialog()
}
function cloneFromMenu(): void {
  state.repoMenu = false
  state.cloneModal = true
}
function openRecent(path: string): void {
  state.repoMenu = false
  void s.openPath(path)
}
function removeRecent(path: string): void {
  void s.removeRecent(path)
}
function closeMenus(): void {
  state.repoMenu = false
  state.branchMenu = false
  state.moreMenu = false
  state.ctxMenu = null
  state.fileCtxMenu = null
  state.commitTypeMenu = false
}
const headerMenuOpen = computed(() => state.repoMenu || state.branchMenu || state.moreMenu)
const anyMenuOpen = computed(
  () => headerMenuOpen.value || !!state.ctxMenu || !!state.fileCtxMenu || state.commitTypeMenu
)
function closeRepo(): void {
  state.repoMenu = false
  state.moreMenu = false
  void s.closeRepo()
}
function doFetch(): void {
  state.moreMenu = false
  void s.doSync('fetch')
}
function revealRepo(): void {
  state.moreMenu = false
  void window.api.reveal()
}
const publish = computed(() => !!state.status && !state.status.upstream && !state.status.unborn)
const canPush = computed(
  () =>
    !!state.status &&
    !state.status.unborn &&
    state.status.pending === '' &&
    state.status.behind === 0 &&
    (publish.value || state.status.ahead > 0)
)

const ctxRows = computed(() => {
  const m = state.ctxMenu
  if (!m) return []
  const set = new Set(m.keys)
  return s.visibleRows.value.filter((r) => set.has(r.key))
})
const ctxUnstaged = computed(() => ctxRows.value.filter((r) => !r.staged).map((r) => r.path))
const ctxStaged = computed(() => ctxRows.value.filter((r) => r.staged).map((r) => r.path))
const ctxUntracked = computed(() => ctxRows.value.filter((r) => r.untracked).map((r) => r.path))

function openStatsFromMenu(): void {
  s.openStatsModal()
}

function onWindowFocus(): void {
  if (state.status) s.scheduleAutoRefresh()
}

function onVisibility(): void {
  if (!document.hidden && state.status) s.scheduleAutoRefresh()
}

function revealFile(): void {
  const row = ctxRows.value[0]
  if (!row) return
  void window.api.reveal(row.path)
  state.ctxMenu = null
}
async function copyPath(): Promise<void> {
  const paths = ctxRows.value.map((r) => r.path)
  if (!paths.length) return
  await window.api.copyText(paths.join('\n'))
  state.ctxMenu = null
  s.toast('已复制路径')
}

function compareRowWithBranch(): void {
  const row = ctxRows.value[0]
  if (!row) return
  s.openFileBranchCompare(row.path)
}

function compareFileCtxWithBranch(): void {
  const m = state.fileCtxMenu
  if (!m) return
  s.openFileBranchCompare(m.path)
}

async function copyFileCtxPath(): Promise<void> {
  const m = state.fileCtxMenu
  if (!m) return
  await window.api.copyText(m.path)
  state.fileCtxMenu = null
  s.toast('已复制路径')
}

function revealFileCtx(): void {
  const m = state.fileCtxMenu
  if (!m) return
  void window.api.reveal(m.path)
  state.fileCtxMenu = null
}

function onKey(e: KeyboardEvent): void {
  if (state.confirmReq) return
  if (aboutOpen.value) return
  if (state.compare) {
    if (e.key === 'Escape') s.closeCompare()
    return
  }
  if (state.fileCompare) {
    if (e.key === 'Escape') s.closeFileBranchCompare()
    return
  }
  if (state.statsOpen) {
    if (e.key === 'Escape') s.closeStatsModal()
    return
  }
  if (state.folderPickerTarget) {
    if (e.key === 'Escape') state.folderPickerTarget = null
    return
  }
  if (state.conflictPayload) return
  if (e.ctrlKey && !e.altKey) {
    const k = e.key.toLowerCase()
    if (!e.shiftKey && (k === '1' || k === '2' || k === '3')) {
      if (state.status) {
        e.preventDefault()
        s.setView(k === '1' ? 'changes' : k === '2' ? 'history' : 'explorer')
      }
      return
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      const t = e.target as HTMLElement | null
      const typing = !!t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)
      if (!typing && state.status && state.view === 'changes') {
        e.preventDefault()
        void s.doCommit()
      }
      return
    }
  }
  if (e.key === 'F5') {
    e.preventDefault()
    if (state.status) void s.manualRefresh()
    return
  }
  if (e.ctrlKey && !e.shiftKey && e.key.toLowerCase() === 'o') {
    e.preventDefault()
    void s.openRepoDialog()
    return
  }
  if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'o') {
    e.preventDefault()
    state.cloneModal = true
    return
  }
  if (e.key === 'Escape') {
    state.repoMenu = false
    state.branchMenu = false
    state.moreMenu = false
    state.ctxMenu = null
    state.fileCtxMenu = null
    state.commitTypeMenu = false
    state.cloneModal = false
  }
}

function onDocMouseDown(e: MouseEvent): void {
  const t = e.target as HTMLElement | null
  if (!t) return
  if (!t.closest('.popover') && !t.closest('[data-pop]')) {
    state.repoMenu = false
    state.branchMenu = false
    state.moreMenu = false
  }
  if (!t.closest('.ctx-menu')) {
    state.ctxMenu = null
    state.fileCtxMenu = null
  }
  if (!t.closest('[data-type-menu]')) state.commitTypeMenu = false
}

onMounted(async () => {
  await s.boot()
  s.startAutoFetch()
  window.addEventListener('keydown', onKey)
  document.addEventListener('mousedown', onDocMouseDown)
  window.addEventListener('focus', onWindowFocus)
  window.addEventListener('blur', onWinBlur)
  window.addEventListener('focus', onWinFocusChrome)
  document.addEventListener('visibilitychange', onVisibility)
  window.api.onMaximized((v) => {
    state.maximized = v
  })
  window.api.onUpdateState((u) => {
    state.update = u
  })
  window.api.onSecondInstance((path) => {
    if (path) void s.openPath(path)
  })
  state.maximized = await window.api.isMaximized()
  state.update = await window.api.updateState()
})

onBeforeUnmount(() => {
  s.stopAutoFetch()
  if (viewEnterTimer !== undefined) window.clearTimeout(viewEnterTimer)
  window.removeEventListener('keydown', onKey)
  document.removeEventListener('mousedown', onDocMouseDown)
  window.removeEventListener('focus', onWindowFocus)
  window.removeEventListener('blur', onWinBlur)
  window.removeEventListener('focus', onWinFocusChrome)
  document.removeEventListener('visibilitychange', onVisibility)
})
</script>

<template>
  <div ref="root" class="app" :class="{ inactive: !windowFocused }">
    <!-- welcome -->
    <template v-if="!state.status">
      <header class="topbar">
        <div class="tb-left">
          <button class="mark mark-btn" type="button" title="关于 GitGUI" aria-label="关于 GitGUI" @click="openAbout"><Icon name="branch" :size="14" :stroke="2" /></button>
          <span class="repo-name plain">GitGUI</span>
        </div>
        <div class="tb-center"></div>
        <div class="tb-right">
          <button
            v-if="state.update.status === 'ready'"
            class="update-pill"
            :title="`点击重启并安装 v${state.update.version}`"
            @click="s.installUpdate()"
          >
            <Icon name="update" :size="12" :stroke="1.9" />重启更新 v{{ state.update.version }}
          </button>
          <span v-else-if="state.update.status === 'downloading'" class="update-pill is-downloading" :title="`正在下载 v${state.update.version}（${state.update.percent}%）`">
            <Icon name="update" :size="12" :stroke="1.9" class="upd-spin" />正在下载 v{{ state.update.version }} · {{ state.update.percent }}%
          </span>
          <button
            v-else-if="updatePromptVisible"
            class="update-pill"
            :title="`发现新版本 v${state.update.version}`"
            @click="s.promptUpdate()"
          >
            <Icon name="update" :size="12" :stroke="1.9" />发现新版本 v{{ state.update.version }}
          </button>
          <div class="caps">
            <button class="cap min" title="最小化" aria-label="最小化" @click="winMin"><Icon name="win-min" :size="12" :stroke="1.9" /></button>
            <button class="cap max" :title="state.maximized ? '还原' : '最大化'" :aria-label="state.maximized ? '还原' : '最大化'" @click="winMax"><Icon :name="state.maximized ? 'win-restore' : 'win-max'" :size="12" :stroke="1.9" /></button>
            <button class="cap close" title="关闭" aria-label="关闭" @click="winClose"><Icon name="win-close" :size="12" :stroke="1.9" /></button>
          </div>
        </div>
      </header>
      <WelcomeView v-if="state.booted" />
    </template>

    <!-- repo -->
    <template v-else>
      <header class="topbar" :class="{ 'menu-open': headerMenuOpen }">
        <div class="tb-left">
          <button class="mark mark-btn" type="button" title="关于 GitGUI" aria-label="关于 GitGUI" @click="openAbout"><Icon name="branch" :size="14" :stroke="2" /></button>
          <div class="pop-anchor">
            <button class="repo-btn" data-pop title="仓库菜单" @click="toggleRepoMenu">
              <span>{{ state.status.name }}</span>
              <Icon name="chevron-down" :size="14" :stroke="1.8" />
            </button>
            <div v-if="state.repoMenu" class="popover repo-pop">
              <template v-if="state.recent.length">
                <div class="menu-label">最近仓库</div>
                <div v-for="r in state.recent" :key="r.path" class="repo-mi">
                  <button class="menu-item repo-mi-open" :title="r.path" @click="openRecent(r.path)">
                    <span class="repo-mi-name">{{ r.name }}</span>
                    <span class="repo-mi-path">{{ r.path }}</span>
                  </button>
                  <button class="repo-mi-x" title="从列表移除" aria-label="从列表移除" @click="removeRecent(r.path)">
                    <Icon name="x" :size="11" :stroke="2.2" />
                  </button>
                </div>
                <div class="menu-sep"></div>
              </template>
              <button class="menu-item" @click="openFromMenu"><Icon name="folder" :size="15" />打开仓库</button>
              <button class="menu-item" @click="cloneFromMenu"><Icon name="download" :size="15" />克隆仓库</button>
              <div class="menu-sep"></div>
              <button class="menu-item" @click="closeRepo"><Icon name="x" :size="15" />关闭仓库</button>
            </div>
          </div>
          <div class="pop-anchor">
            <button class="branch-chip" data-pop title="切换分支" @click="s.toggleBranchMenu">
              <Icon name="branch" :size="14" />
              <span>{{ state.status.branch }}</span>
              <Icon name="chevron-down" :size="13" :stroke="1.8" />
            </button>
            <BranchMenu v-if="state.branchMenu" />
          </div>
        </div>

        <div class="tb-center">
          <nav class="tabs">
            <button class="tab" :class="{ on: state.view === 'changes' }" title="变更（Ctrl+1）" @click="s.setView('changes')">
              变更<span v-if="s.totalChanges.value">{{ s.totalChanges.value }}</span>
            </button>
            <button class="tab" :class="{ on: state.view === 'history' }" title="历史（Ctrl+2）" @click="s.setView('history')">历史</button>
            <button class="tab" :class="{ on: state.view === 'explorer' }" title="文件（Ctrl+3）" @click="s.setView('explorer')">文件</button>
          </nav>
        </div>

        <div class="tb-right">
          <button
            class="sync-btn"
            :class="{ active: state.status.behind > 0, running: pulling }"
            :disabled="state.busy"
            :title="pulling ? '正在拉取远程更新' : state.status.behind > 0 ? `拉取 ${state.status.behind} 个提交` : '抓取远程更新并拉取当前分支'"
            @click="s.doSync('pull')"
          >
            <span v-if="pulling" class="spinner sm"></span>
            <template v-if="pulling">拉取中</template>
            <template v-else>拉取<template v-if="state.status.behind > 0"> ↓{{ state.status.behind }}</template></template>
          </button>
          <button
            class="sync-btn"
            :class="{ active: publish || state.status.ahead > 0, running: pushing }"
            :disabled="!canPush || state.busy"
            :title="
              pushing
                ? publish
                  ? '正在发布分支'
                  : '正在推送提交'
                : state.status.behind > 0
                  ? '远端有新提交，请先拉取'
                  : publish
                    ? '将当前分支发布到远程'
                    : state.status.ahead > 0
                      ? `推送 ${state.status.ahead} 个提交`
                      : '没有待推送的提交'
            "
            @click="s.doSync('push')"
          >
            <span v-if="pushing" class="spinner sm"></span>
            <template v-if="pushing">{{ publish ? '发布中' : '推送中' }}</template>
            <template v-else>{{ publish ? '发布分支' : '推送' }}<template v-if="state.status.ahead > 0"> ↑{{ state.status.ahead }}</template></template>
          </button>
          <div class="pop-anchor">
            <button
              class="icon-btn"
              :class="{ 'is-syncing': fetching }"
              data-pop
              :title="fetching ? '正在抓取远程更新' : '更多'"
              @click="toggleMoreMenu"
            >
              <span v-if="fetching" class="spinner sm"></span>
              <Icon v-else name="more" :size="16" :stroke="3" />
            </button>
            <div v-if="state.moreMenu" class="popover more-pop">
              <button class="menu-item" :disabled="state.busy" @click="doFetch">
                <span v-if="fetching" class="spinner sm"></span>
                <Icon v-else name="refresh" :size="15" />
                {{ fetching ? '正在抓取' : '抓取' }}
              </button>
              <button class="menu-item" @click="openStatsFromMenu"><Icon name="trend" :size="15" />仓库统计</button>
              <button class="menu-item" @click="revealRepo"><Icon name="folder" :size="15" />在资源管理器中打开</button>
              <div class="menu-sep"></div>
              <button class="menu-item" @click="closeRepo"><Icon name="x" :size="15" />关闭仓库</button>
            </div>
          </div>
          <button
            v-if="state.update.status === 'ready'"
            class="update-pill"
            :title="`点击重启并安装 v${state.update.version}`"
            @click="s.installUpdate()"
          >
            <Icon name="update" :size="12" :stroke="1.9" />重启更新 v{{ state.update.version }}
          </button>
          <span v-else-if="state.update.status === 'downloading'" class="update-pill is-downloading" :title="`正在下载 v${state.update.version}（${state.update.percent}%）`">
            <Icon name="update" :size="12" :stroke="1.9" class="upd-spin" />正在下载 v{{ state.update.version }} · {{ state.update.percent }}%
          </span>
          <button
            v-else-if="updatePromptVisible"
            class="update-pill"
            :title="`发现新版本 v${state.update.version}`"
            @click="s.promptUpdate()"
          >
            <Icon name="update" :size="12" :stroke="1.9" />发现新版本 v{{ state.update.version }}
          </button>
          <div class="caps">
            <button class="cap min" title="最小化" aria-label="最小化" @click="winMin"><Icon name="win-min" :size="12" :stroke="1.9" /></button>
            <button class="cap max" :title="state.maximized ? '还原' : '最大化'" :aria-label="state.maximized ? '还原' : '最大化'" @click="winMax"><Icon :name="state.maximized ? 'win-restore' : 'win-max'" :size="12" :stroke="1.9" /></button>
            <button class="cap close" title="关闭" aria-label="关闭" @click="winClose"><Icon name="win-close" :size="12" :stroke="1.9" /></button>
          </div>
        </div>
        <div v-if="state.syncAction" class="sync-progress" aria-hidden="true"></div>
      </header>

      <div v-if="anyMenuOpen" class="menu-backdrop" @mousedown="closeMenus" @contextmenu.prevent="closeMenus"></div>

      <main class="main" :class="{ 'view-enter': mainEnter }">
        <WorkspaceView v-show="state.view === 'changes'" />
        <HistoryView v-show="state.view === 'history'" />
        <ExplorerView v-show="state.view === 'explorer'" />
      </main>
    </template>

    <AboutModal v-if="aboutOpen" @close="aboutOpen = false" />
    <CloneModal v-if="state.cloneModal" />
    <FolderPickerModal v-if="state.folderPickerTarget" />
    <ConflictModal v-if="state.conflictPayload" />
    <CompareModal v-if="state.compare" />
    <FileBranchCompareModal v-if="state.fileCompare" />
    <ConfirmModal v-if="state.confirmReq" />
    <StatsView v-if="state.statsOpen" />

    <div
      v-if="state.ctxMenu"
      class="popover ctx-menu"
      :style="{ left: state.ctxMenu.x + 'px', top: state.ctxMenu.y + 'px' }"
    >
      <button v-if="ctxUnstaged.length" class="menu-item" @click="s.stagePaths(ctxUnstaged)">
        暂存{{ ctxUnstaged.length > 1 ? ` ${ctxUnstaged.length} 个文件` : '' }}
      </button>
      <button v-if="ctxStaged.length" class="menu-item" @click="s.unstagePaths(ctxStaged)">
        取消暂存{{ ctxStaged.length > 1 ? ` ${ctxStaged.length} 个文件` : '' }}
      </button>
      <button v-if="ctxUnstaged.length" class="menu-item danger" @click="s.discardChanges(ctxUnstaged)">
        {{ ctxUnstaged.length > 1 ? `丢弃 ${ctxUnstaged.length} 个未暂存文件的更改` : '丢弃更改' }}
      </button>
      <template v-if="ctxUntracked.length">
        <div class="menu-sep"></div>
        <button class="menu-item" @click="s.ignorePaths(ctxUntracked)">
          {{ ctxUntracked.length > 1 ? `将 ${ctxUntracked.length} 个文件加入 .gitignore` : '加入 .gitignore' }}
        </button>
      </template>
      <div class="menu-sep"></div>
      <button v-if="ctxRows.length === 1" class="menu-item" @click="compareRowWithBranch">
        与分支对比
      </button>
      <button v-if="ctxRows.length === 1" class="menu-item" @click="s.showFileHistory(ctxRows[0].path)">
        查看文件历史
      </button>
      <button class="menu-item" @click="copyPath">复制路径</button>
      <button v-if="ctxRows.length === 1" class="menu-item" @click="revealFile">在资源管理器中显示</button>
    </div>

    <div
      v-if="state.fileCtxMenu"
      class="popover ctx-menu"
      :style="{ left: state.fileCtxMenu.x + 'px', top: state.fileCtxMenu.y + 'px' }"
    >
      <button class="menu-item" @click="compareFileCtxWithBranch">与分支对比</button>
      <div class="menu-sep"></div>
      <button class="menu-item" @click="copyFileCtxPath">复制路径</button>
      <button class="menu-item" @click="revealFileCtx">在资源管理器中显示</button>
    </div>

    <Transition name="toast">
      <div
        v-if="state.toast"
        class="toast"
        :class="{ err: state.toast.err, expanded: toastExpanded }"
        :role="state.toast.err ? 'alert' : 'status'"
        @mouseenter="pauseToast"
        @mouseleave="resumeToast"
        @focusin="pauseToast"
        @focusout="resumeToast"
      >
        <span class="toast-ico">
          <Icon :name="state.toast.err ? 'x' : 'check'" :size="11" :stroke="2.6" />
        </span>
        <div class="toast-main">
          <span class="toast-msg">{{ state.toast.msg }}</span>
          <pre v-if="toastExpanded && state.toast.raw" class="toast-raw">{{ state.toast.raw }}</pre>
        </div>
        <button
          v-if="state.toast.raw"
          class="toast-more"
          :title="toastExpanded ? '收起原始报错' : '查看原始报错（展开后不自动消失）'"
          @click="toggleToastRaw"
        >
          {{ toastExpanded ? '收起' : '原文' }}
        </button>
        <button class="toast-close" type="button" title="关闭提示" aria-label="关闭提示" @click="s.dismissToast()">
          <Icon name="x" :size="11" :stroke="2.2" />
        </button>
      </div>
    </Transition>
  </div>
</template>