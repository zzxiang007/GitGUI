<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import type { DirInfo, DirItem } from '@shared/types'
import { state, confirmFolderPicker, errText } from '../store'
import Icon from './Icon.vue'

const cur = ref<DirInfo | null>(null)
const drives = ref<DirItem[]>([])
const loading = ref(true)
const error = ref('')
const listEl = ref<HTMLElement | null>(null)
let seq = 0

const isClone = computed(() => state.folderPickerTarget === 'clone')
const title = computed(() => (isClone.value ? '选择克隆目录' : '打开仓库'))

const crumbs = computed<{ name: string; path: string }[]>(() => {
  const p = cur.value?.path ?? ''
  if (!p) return []
  if (p.startsWith('\\\\')) return [{ name: p, path: p }]
  const out: { name: string; path: string }[] = []
  const drive = p.match(/^([A-Za-z]:)[\\/]?/)
  let curPath = ''
  let rest = ''
  if (drive) {
    curPath = drive[1] + '\\'
    out.push({ name: drive[1], path: curPath })
    rest = p.slice(drive[0].length)
  } else {
    curPath = '/'
    out.push({ name: '/', path: '/' })
    rest = p.replace(/^\/+/, '')
  }
  const sep = drive ? '\\' : '/'
  for (const seg of rest.split(/[\\/]+/).filter(Boolean)) {
    curPath = curPath.endsWith(sep) ? curPath + seg : curPath + sep + seg
    out.push({ name: seg, path: curPath })
  }
  return out
})

async function go(path: string): Promise<void> {
  const my = ++seq
  loading.value = true
  error.value = ''
  try {
    const res = await window.api.listDir(path)
    if (my !== seq) return
    cur.value = res
    loading.value = false
    void nextTick(() => listEl.value?.scrollTo({ top: 0 }))
  } catch (e) {
    if (my !== seq) return
    loading.value = false
    error.value = errText(e)
  }
}

function up(): void {
  if (cur.value?.parent) void go(cur.value.parent)
}

function close(): void {
  state.folderPickerTarget = null
}

function confirm(): void {
  if (!cur.value || loading.value || error.value) return
  void confirmFolderPicker(cur.value.path)
}

function onKey(e: KeyboardEvent): void {
  if (e.key === 'Escape') {
    e.preventDefault()
    close()
  } else if (e.key === 'Enter') {
    e.preventDefault()
    confirm()
  } else if (e.key === 'Backspace' || (e.altKey && e.key === 'ArrowUp')) {
    e.preventDefault()
    up()
  }
}

onMounted(() => {
  window.addEventListener('keydown', onKey)
  void window.api
    .listDrives()
    .then((d) => {
      drives.value = d
    })
    .catch(() => {})
  const init = isClone.value && state.cloneDir ? state.cloneDir : state.pickerStart || state.status?.path || state.recent[0]?.path || ''
  void go(init)
})

onBeforeUnmount(() => window.removeEventListener('keydown', onKey))
</script>

<template>
  <div class="overlay" @mousedown.self="close">
    <div class="dialog fp-dialog">
      <div class="dialog-head">
        <div class="dialog-title">{{ title }}</div>
        <button class="icon-btn" title="关闭" @click="close">
          <Icon name="x" :size="15" />
        </button>
      </div>
      <div class="fp-body">
        <aside class="fp-side">
          <button class="fp-place" :class="{ on: cur && cur.path === cur.home }" @click="cur && go(cur.home)">
            <Icon name="folder" :size="15" />主目录
          </button>
          <div class="fp-side-title">磁盘</div>
          <button
            v-for="d in drives"
            :key="d.path"
            class="fp-place"
            :class="{ on: cur && cur.path === d.path }"
            @click="go(d.path)"
          >
            <Icon name="drive" :size="15" />{{ d.name }}
          </button>
        </aside>
        <div class="fp-main">
          <div class="fp-bar">
            <button class="icon-btn sm" :disabled="!cur?.parent || loading" title="上一级" @click="up">
              <Icon name="arrow-up" :size="15" />
            </button>
            <div class="fp-crumbs">
              <template v-for="(c, i) in crumbs" :key="c.path">
                <button class="fp-crumb" :class="{ cur: i === crumbs.length - 1 }" :title="c.path" @click="go(c.path)">
                  {{ c.name }}
                </button>
                <Icon v-if="i < crumbs.length - 1" name="chevron-right" :size="11" class="fp-sep" />
              </template>
            </div>
          </div>
          <div ref="listEl" class="fp-list">
            <div v-if="loading" class="fp-empty">加载中</div>
            <div v-else-if="error" class="fp-empty err">{{ error }}</div>
            <div v-else-if="!cur?.dirs.length" class="fp-empty">没有子文件夹</div>
            <template v-else>
              <button v-for="d in cur.dirs" :key="d.path" class="fp-row" :title="d.path" @click="go(d.path)">
                <Icon name="folder" :size="16" class="fp-folder" />
                <span class="fp-name">{{ d.name }}</span>
                <span v-if="d.isRepo" class="fp-tag">Git 仓库</span>
              </button>
            </template>
          </div>
          <div class="fp-foot">
            <span class="fp-cur" :title="cur?.path">{{ cur?.path }}</span>
            <button class="btn-ghost" @click="close">取消</button>
            <button class="btn-primary" :disabled="!cur || loading || !!error" @click="confirm">
              {{ isClone ? '选择此文件夹' : '打开此文件夹' }}
            </button>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.fp-dialog {
  width: 640px;
  max-width: calc(100vw - 32px);
  height: min(500px, calc(100vh - 72px));
  display: flex;
  flex-direction: column;
}

.fp-body {
  flex: 1;
  min-height: 0;
  display: flex;
}

.fp-side {
  width: 156px;
  flex: none;
  padding: 8px 6px;
  background: var(--sidebar);
  border-right: 1px solid var(--line-soft);
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.fp-side-title {
  padding: 10px 8px 4px;
  font-size: 11px;
  font-weight: 500;
  letter-spacing: 0.2px;
  color: var(--ink-3);
}

.fp-place {
  height: 28px;
  padding: 0 8px;
  border-radius: 6px;
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 13px;
  color: var(--ink);
  text-align: left;
  white-space: nowrap;
  transition: background 0.1s ease, color 0.1s ease;
}

.fp-place svg {
  color: var(--folder-icon);
  flex: none;
  transition: color 0.1s ease;
}

.fp-place:hover {
  background: var(--hover);
}

.fp-place.on {
  background: var(--sel);
  color: var(--ink);
  font-weight: 600;
}

.fp-place.on svg {
  color: var(--folder-icon-active);
}

.fp-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
}

.fp-bar {
  flex: none;
  display: flex;
  align-items: center;
  gap: 4px;
  height: 42px;
  padding: 0 10px 0 8px;
  border-bottom: 1px solid var(--line-soft);
}

.fp-bar .icon-btn:disabled {
  opacity: 0.35;
}

.fp-crumbs {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 1px;
  overflow-x: auto;
  scrollbar-width: none;
}

.fp-crumbs::-webkit-scrollbar {
  display: none;
}

.fp-crumb {
  flex: none;
  height: 24px;
  padding: 0 6px;
  border-radius: 5px;
  font-size: 12px;
  color: var(--ink-3);
  white-space: nowrap;
}

.fp-crumb:hover {
  background: var(--soft);
  color: var(--ink);
}

.fp-crumb.cur {
  color: var(--ink);
  font-weight: 500;
}

.fp-sep {
  color: var(--ink-4);
  flex: none;
}

.fp-list {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 6px;
}

.fp-row {
  width: 100%;
  height: 30px;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 8px;
  border-radius: 6px;
  text-align: left;
  transition: background 0.1s ease;
}

.fp-row:hover {
  background: var(--hover);
}

.fp-row:active {
  background: var(--hover-strong);
}

.fp-folder {
  color: var(--folder-icon);
  flex: none;
}

.fp-name {
  flex: 1;
  min-width: 0;
  font-size: 13px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.fp-tag {
  flex: none;
  font-size: 10.5px;
  font-weight: 500;
  color: var(--blue);
  background: var(--blue-tint);
  padding: 1px 6px;
  border-radius: 4px;
}

.fp-empty {
  padding: 36px 16px;
  text-align: center;
  font-size: 12.5px;
  color: var(--ink-3);
}

.fp-empty.err {
  color: var(--red);
  white-space: pre-wrap;
  word-break: break-word;
  user-select: text;
}

.fp-foot {
  flex: none;
  height: 52px;
  padding: 0 12px 0 16px;
  border-top: 1px solid var(--line-soft);
  display: flex;
  align-items: center;
  gap: 8px;
  background: var(--surface);
}

.fp-cur {
  flex: 1;
  min-width: 0;
  font-family: var(--mono);
  font-size: 11px;
  color: var(--ink-3);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
</style>