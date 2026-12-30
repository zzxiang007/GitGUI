<script setup lang="ts">
import { computed, nextTick, ref } from 'vue'
import {
  state,
  doSwitchBranch,
  doCreateBranch,
  doMergeBranch,
  doDeleteBranch,
  doCheckoutRemote,
  doSwitchToBranchAndDeleteLocal,
  openCompare,
  relativeTime
} from '../store'
import Icon from './Icon.vue'

const q = ref('')
const creatingBranch = ref(false)
const newBranch = ref('')
const branchInput = ref<HTMLInputElement | null>(null)

const tabs = [
  { key: 'local', label: '本地' },
  { key: 'remote', label: '远程' }
] as const

const keyword = computed(() => q.value.trim().toLowerCase())

const list = computed(() => {
  const k = keyword.value
  return state.branches.filter((b) => !k || b.name.toLowerCase().includes(k))
})

const remoteList = computed(() => {
  const k = keyword.value
  return state.remoteBranches.filter((b) => !k || b.fullName.toLowerCase().includes(k))
})

const placeholder = computed(() => (state.refsTab === 'remote' ? '搜索远程分支' : '搜索分支'))

const activeTab = computed(() => state.refsTab)

/** 当前停在 main、远程存在 master 且本地还没有 master：提供一键切到 master 并清理本地 main */
const masterCleanHint = computed(() => {
  if (state.status?.branch !== 'main' || state.status.detached) return ''
  if (state.branches.some((b) => b.name === 'master')) return ''
  const candidates = state.remoteBranches.filter((b) => b.branch === 'master')
  if (!candidates.length) return ''
  const pick = candidates.find((b) => b.remote === 'origin') ?? candidates[0]
  return pick.fullName
})

function setTab(tab: 'local' | 'remote'): void {
  state.refsTab = tab
  q.value = ''
  creatingBranch.value = false
}

function startCreateBranch(): void {
  creatingBranch.value = true
  void nextTick(() => branchInput.value?.focus())
}

async function submitCreateBranch(): Promise<void> {
  const ok = await doCreateBranch(newBranch.value)
  if (ok) {
    creatingBranch.value = false
    newBranch.value = ''
  }
}
</script>

<template>
  <div class="popover branch-pop">
    <div class="b-tabs">
      <button
        v-for="t in tabs"
        :key="t.key"
        class="b-tab"
        :class="{ on: activeTab === t.key }"
        @click="setTab(t.key)"
      >
        {{ t.label }}
      </button>
    </div>
    <input v-model="q" class="b-search" :placeholder="placeholder" spellcheck="false" />

    <div v-if="activeTab === 'local' && masterCleanHint && !keyword" class="b-hint">
      <span class="b-hint-text">远程有 master，本地还在 main</span>
      <button
        class="b-hint-btn"
        :disabled="state.busy"
        title="检出远程 master 为本地分支，并删除本地 main"
        @click="doSwitchToBranchAndDeleteLocal(masterCleanHint, 'main')"
      >
        切到 master 并删除 main
      </button>
    </div>

    <!-- 本地分支 -->
    <template v-if="activeTab === 'local'">
      <div class="b-list">
        <div
          v-for="b in list"
          :key="b.name"
          class="b-row"
          :class="{ cur: b.current }"
          :title="b.current ? b.name : '点击检出分支'"
          @click="!b.current && doSwitchBranch(b.name)"
        >
          <span class="b-name">{{ b.name }}</span>
          <template v-if="b.current">
            <Icon name="check" :size="15" :stroke="2" class="b-check" />
            <span class="b-cur">当前</span>
          </template>
          <template v-else>
            <span class="b-time">{{ relativeTime(b.lastCommit) }}</span>
            <span class="b-actions">
              <button class="icon-btn sm" title="与当前分支对比，可先看差异再合并" :disabled="state.busy" @click.stop="openCompare(b.name)">
                <Icon name="compare" :size="14" />
              </button>
              <button class="icon-btn sm" title="合并到当前分支" :disabled="state.busy" @click.stop="doMergeBranch(b.name)">
                <Icon name="merge" :size="14" />
              </button>
              <button
                class="icon-btn sm danger-ico"
                title="删除本地分支"
                :disabled="state.busy"
                @click.stop="doDeleteBranch(b.name)"
              >
                <Icon name="trash" :size="14" />
              </button>
            </span>
          </template>
        </div>
        <div v-if="!list.length" class="b-empty">没有匹配的分支</div>
      </div>
      <div class="b-foot">
        <button v-if="!creatingBranch" class="link-btn b-new" @click="startCreateBranch">
          <Icon name="plus" :size="14" :stroke="1.8" />新建分支
        </button>
        <input
          v-else
          ref="branchInput"
          v-model="newBranch"
          class="b-search"
          placeholder="新分支名，回车创建"
          spellcheck="false"
          @keydown.enter="submitCreateBranch"
          @keydown.esc="creatingBranch = false"
          @blur="creatingBranch = newBranch.trim() ? creatingBranch : false"
        />
      </div>
    </template>

    <!-- 远程分支 -->
    <template v-else>
      <div class="b-list">
        <div v-for="b in remoteList" :key="b.fullName" class="b-row" :title="b.fullName">
          <span class="b-name b-remote-name">
            <span class="b-remote-prefix">{{ b.remote }}/</span>{{ b.branch }}
          </span>
          <span class="b-time">{{ relativeTime(b.lastCommit) }}</span>
          <span class="b-actions">
            <button class="icon-btn sm" title="与当前分支对比，可先看差异再合并" :disabled="state.busy" @click.stop="openCompare(b.fullName)">
              <Icon name="compare" :size="14" />
            </button>
            <button class="link-btn b-checkout" title="检出为本地分支" :disabled="state.busy" @click.stop="doCheckoutRemote(b.fullName)">
              检出
            </button>
          </span>
        </div>
        <div v-if="!remoteList.length" class="b-empty">{{ state.remoteBranches.length ? '没有匹配的远程分支' : '没有远程分支' }}</div>
      </div>
    </template>
  </div>
</template>

<style scoped>
.branch-pop {
  top: 38px;
  left: 0;
  width: 318px;
}

.b-tabs {
  display: flex;
  align-items: center;
  gap: 1px;
  padding: 2px;
  border-radius: 7px;
  background: rgba(0, 0, 0, 0.065);
  box-shadow: inset 0 0.5px 1px rgba(0, 0, 0, 0.04);
  margin-bottom: 6px;
}

.b-tab {
  flex: 1;
  height: 24px;
  border-radius: 5px;
  font-size: 12.5px;
  font-weight: 500;
  color: var(--ink-2);
  transition: color 0.12s ease, background 0.12s ease;
}

.b-tab:hover {
  color: var(--ink);
}

.b-tab.on {
  background: #fff;
  color: var(--ink);
  font-weight: 600;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.14), 0 0 0 0.5px rgba(0, 0, 0, 0.06);
}

.b-search {
  width: 100%;
  height: 30px;
  background: rgba(0, 0, 0, 0.05);
  border: 1px solid transparent;
  border-radius: 7px;
  padding: 0 10px;
  font-size: 13px;
  user-select: text;
  transition: background 0.12s ease, border-color 0.12s ease, box-shadow 0.12s ease;
}

.b-search:focus {
  background: #fff;
  border-color: var(--blue);
  box-shadow: 0 0 0 3px var(--blue-ring);
}

.b-hint {
  margin-top: 8px;
  padding: 8px 10px;
  border-radius: 8px;
  background: rgba(var(--blue-rgb), 0.07);
  border: 1px solid rgba(var(--blue-rgb), 0.16);
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.b-hint-text {
  font-size: 11.5px;
  color: var(--ink-2);
}

.b-hint-btn {
  align-self: flex-start;
  height: 26px;
  padding: 0 10px;
  border-radius: 6px;
  background: var(--blue);
  color: #fff;
  font-size: 12px;
  font-weight: 500;
  white-space: nowrap;
  transition: background 0.12s ease;
}

.b-hint-btn:hover:not(:disabled) {
  background: var(--blue-hover);
}

.b-hint-btn:active:not(:disabled) {
  background: var(--blue-press);
}

.b-hint-btn:disabled {
  opacity: 0.5;
}

.b-list {
  max-height: 280px;
  overflow-y: auto;
  margin-top: 4px;
}

.b-row {
  height: 34px;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 0 8px;
  border-radius: 6px;
  font-size: 13px;
  cursor: default;
  transition: background 0.1s ease;
}

.b-row:not(.cur):hover {
  background: rgba(0, 0, 0, 0.055);
}

.b-row.cur {
  background: rgba(var(--blue-rgb), 0.09);
}

.b-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.b-remote-prefix {
  color: var(--ink-3);
}

.b-row.cur .b-name {
  font-weight: 600;
}

.b-check {
  color: var(--blue);
  flex: none;
}

.b-cur {
  font-size: 10.5px;
  font-weight: 500;
  color: var(--blue);
  background: rgba(var(--blue-rgb), 0.12);
  padding: 1px 6px;
  border-radius: 999px;
  flex: none;
  line-height: 1.5;
}

.b-time {
  font-size: 11.5px;
  color: var(--ink-3);
  white-space: nowrap;
  flex: none;
}

.b-actions {
  display: none;
  align-items: center;
  gap: 2px;
  flex: none;
}

.b-row:hover .b-time {
  display: none;
}

.b-row:hover .b-actions {
  display: inline-flex;
}

.danger-ico:hover:not(:disabled) {
  color: var(--red);
}

.b-checkout {
  font-size: 12px;
  font-weight: 500;
  color: var(--blue);
  padding: 2px 7px;
  border-radius: 6px;
}

.b-checkout:hover:not(:disabled) {
  background: rgba(var(--blue-rgb), 0.1);
}

.b-checkout:disabled {
  opacity: 0.45;
}

.b-empty {
  padding: 14px 8px;
  text-align: center;
  font-size: 12px;
  color: var(--ink-3);
}

.b-foot {
  border-top: 1px solid var(--line-soft);
  margin-top: 5px;
  padding-top: 5px;
}

.b-new {
  width: 100%;
  height: 30px;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 0 8px;
  border-radius: 6px;
  font-size: 12.5px;
}

.b-new:hover {
  background: rgba(0, 0, 0, 0.06);
  text-decoration: none;
}
</style>