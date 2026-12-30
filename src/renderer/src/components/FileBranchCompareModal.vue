<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import type { FileBranchDiff } from '@shared/types'
import { closeFileBranchCompare, errText, loadBranches, loadRemoteRefs, state } from '../store'
import { translateError } from '../errors'
import DiffToolbar from './DiffToolbar.vue'
import DiffView from './DiffView.vue'
import Icon from './Icon.vue'

const BRANCH_MEMO_KEY = 'gitgui.fileCompareBranch'

const path = ref(state.fileCompare?.path ?? '')
const branch = ref('')
const loading = ref(true)
const error = ref('')
const data = ref<FileBranchDiff | null>(null)
const diffNav = ref({ count: 0, index: -1 })
const diffRef = ref<InstanceType<typeof DiffView> | null>(null)
let loadToken = 0

const curBranch = computed(() => state.status?.branch ?? '')

const options = computed(() => {
  const groups = [
    { group: '本地分支', items: state.branches.map((b) => b.name) },
    { group: '远程分支', items: state.remoteBranches.map((b) => b.fullName) }
  ]
  return groups.filter((g) => g.items.length)
})

const allRefs = computed(() => [...state.branches.map((b) => b.name), ...state.remoteBranches.map((b) => b.fullName)])

function pickDefaultBranch(): string {
  const cur = curBranch.value
  const all = allRefs.value
  const remembered = localStorage.getItem(BRANCH_MEMO_KEY) ?? ''
  if (remembered && all.includes(remembered)) return remembered
  for (const name of ['master', 'main']) {
    if (name !== cur && all.includes(name)) return name
  }
  const otherLocal = state.branches.find((b) => b.name !== cur)?.name
  if (otherLocal) return otherLocal
  const otherRemote = state.remoteBranches.find((b) => b.fullName !== `origin/${cur}`)?.fullName
  if (otherRemote) return otherRemote
  return cur || all[0] || ''
}

const hasContent = computed(() => {
  const d = data.value
  return !!d && (!!d.text || d.binary || !!d.note)
})

const emptyText = computed(() => {
  const d = data.value
  if (!d) return ''
  if (d.branchMissing && d.localMissing) return '工作区和分支中都没有这个文件'
  if (d.branchMissing) return '分支中没有这个文件，当前工作区文件为空'
  if (d.localMissing) return '工作区中没有这个文件，分支中的文件为空'
  return `当前工作区文件与「${branch.value}」中的内容一致，没有差异`
})

function onNav(v: { count: number; index: number }): void {
  diffNav.value = v
}

async function load(): Promise<void> {
  const tok = ++loadToken
  error.value = ''
  data.value = null
  diffNav.value = { count: 0, index: -1 }
  if (!path.value || !branch.value) {
    loading.value = false
    return
  }
  loading.value = true
  try {
    const res = await window.api.fileBranchDiff(branch.value, path.value)
    if (tok !== loadToken) return
    data.value = res
  } catch (e) {
    if (tok !== loadToken) return
    error.value = translateError(errText(e))
  } finally {
    if (tok === loadToken) loading.value = false
  }
}

function onBranchChange(): void {
  if (branch.value) localStorage.setItem(BRANCH_MEMO_KEY, branch.value)
  void load()
}

onMounted(async () => {
  await Promise.all([loadBranches(), loadRemoteRefs()])
  if (!branch.value) branch.value = pickDefaultBranch()
  await load()
})
</script>

<template>
  <div class="overlay">
    <div class="dialog fbc-dialog">
      <div class="dialog-head fbc-head">
        <div class="dialog-title">与分支对比</div>
        <button class="icon-btn" title="关闭" @click="closeFileBranchCompare">
          <Icon name="x" :size="15" />
        </button>
      </div>
      <div class="fbc-bar">
        <label class="fbc-pick">
          <span class="fbc-pick-label">对比分支</span>
          <select
            v-model="branch"
            class="fbc-select"
            aria-label="对比分支"
            :disabled="!options.length"
            @change="onBranchChange"
          >
            <optgroup v-for="g in options" :key="g.group" :label="g.group">
              <option v-for="name in g.items" :key="name" :value="name">
                {{ name }}{{ g.group === '本地分支' && name === curBranch ? '（当前）' : '' }}
              </option>
            </optgroup>
          </select>
        </label>
        <span class="fbc-note">工作区文件（含未提交改动） ↔ 分支最新提交</span>
        <span class="fbc-spacer"></span>
        <div v-if="data && !loading && !error" class="fbc-stats">
          <span v-if="data.branchMissing" class="fbc-chip">分支无此文件</span>
          <span v-else-if="data.localMissing" class="fbc-chip">工作区已删除</span>
          <span v-else-if="data.binary" class="fbc-chip">二进制</span>
          <span v-else-if="data.additions || data.deletions" class="fbc-chip">
            <span v-if="data.additions" class="add">+{{ data.additions }}</span>
            <span v-if="data.deletions" class="del">−{{ data.deletions }}</span>
          </span>
          <span v-else-if="hasContent" class="fbc-chip">有差异</span>
          <span v-else class="fbc-chip">内容一致</span>
        </div>
      </div>
      <div v-if="error" class="fbc-banner err">{{ error }}</div>
      <template v-else-if="data && !loading && hasContent">
        <div v-if="data.branchMissing && data.localMissing" class="fbc-banner">
          工作区和分支「{{ branch }}」中都没有这个文件
        </div>
        <div v-else-if="data.branchMissing" class="fbc-banner">
          分支「{{ branch }}」中没有这个文件，以下为当前工作区文件的全部内容
        </div>
        <div v-else-if="data.localMissing" class="fbc-banner">
          当前工作区已没有这个文件，以下为分支「{{ branch }}」中的原有内容
        </div>
      </template>
      <div class="fbc-body">
        <div v-if="loading" class="fbc-empty">
          <span class="spinner"></span><span>正在对比</span>
        </div>
        <div v-else-if="error" class="fbc-empty">对比失败</div>
        <div v-else-if="!branch" class="fbc-empty">当前仓库还没有可对比的分支</div>
        <template v-else-if="data">
          <DiffToolbar
            :path="path"
            :nav="diffNav"
            :mode="state.diffMode"
            hide-open
            @prev="diffRef?.prevChange()"
            @next="diffRef?.nextChange()"
          />
          <DiffView
            v-if="hasContent"
            ref="diffRef"
            :text="data.text"
            :mode="state.diffMode"
            :binary="data.binary"
            :note="data.note || ''"
            :loading="false"
            :can-hunk="false"
            @nav="onNav"
          />
          <div v-else class="fbc-empty">{{ emptyText }}</div>
        </template>
      </div>
      <div class="fbc-foot">
        <span class="fbc-foot-hint">
          <template v-if="branch">以分支「{{ branch }}」最新提交为旧版本，与当前工作区文件对比</template>
          <template v-else>选择要对比的分支</template>
        </span>
        <button class="btn-ghost" @click="closeFileBranchCompare">关闭</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.fbc-dialog {
  width: min(1080px, calc(100vw - 40px));
  height: min(700px, calc(100vh - 48px));
  display: flex;
  flex-direction: column;
}

.fbc-head {
  height: 48px;
  flex: none;
  padding: 0 8px 0 18px;
  align-items: center;
}

.fbc-bar {
  flex: none;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 12px 16px;
  min-width: 0;
}

.fbc-pick {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  flex: none;
}

.fbc-pick-label {
  flex: none;
  font-size: 12px;
  color: var(--ink-3);
}

.fbc-select {
  height: 28px;
  min-width: 170px;
  max-width: 240px;
  padding: 0 8px;
  border-radius: 6px;
  border: 1px solid transparent;
  background: rgba(0, 0, 0, 0.04);
  font-family: var(--font);
  font-size: 12.5px;
  font-weight: 500;
  color: var(--ink);
  cursor: pointer;
  transition: background 0.12s ease, border-color 0.12s ease, box-shadow 0.12s ease;
}

.fbc-select:hover {
  background: rgba(0, 0, 0, 0.06);
}

.fbc-select:focus {
  background: #fff;
  border-color: var(--blue);
  box-shadow: 0 0 0 3px var(--blue-ring);
  outline: none;
}

.fbc-select:disabled {
  opacity: 0.55;
  cursor: default;
}

.fbc-note {
  min-width: 0;
  font-size: 11.5px;
  color: var(--ink-3);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.fbc-spacer {
  flex: 1;
  min-width: 0;
}

.fbc-stats {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: none;
}

.fbc-chip {
  height: auto;
  padding: 0;
  border-radius: 0;
  background: transparent;
  font-size: 11.5px;
  color: var(--ink-3);
  display: inline-flex;
  align-items: center;
  gap: 5px;
  white-space: nowrap;
}

.fbc-chip .add {
  font-family: var(--mono);
  font-size: 11px;
  color: var(--green);
}

.fbc-chip .del {
  font-family: var(--mono);
  font-size: 11px;
  color: var(--red);
}

.fbc-banner {
  flex: none;
  margin: 0 16px 10px;
  padding: 7px 10px;
  border-radius: 6px;
  background: rgba(0, 0, 0, 0.03);
  font-size: 11.5px;
  line-height: 1.5;
  color: var(--ink-3);
}

.fbc-banner.err {
  background: var(--red-tint);
  color: var(--red);
}

.fbc-body {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  border-top: 1px solid rgba(0, 0, 0, 0.06);
}

.fbc-empty {
  flex: 1;
  min-height: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  font-size: 12.5px;
  color: var(--ink-3);
  padding: 24px;
  text-align: center;
}

.fbc-foot {
  flex: none;
  height: 52px;
  padding: 0 14px 0 18px;
  display: flex;
  align-items: center;
  gap: 10px;
  border-top: 1px solid rgba(0, 0, 0, 0.06);
  background: #fff;
}

.fbc-foot-hint {
  flex: 1;
  min-width: 0;
  font-size: 11.5px;
  color: var(--ink-3);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.fbc-foot .btn-ghost {
  flex: none;
  white-space: nowrap;
}
</style>