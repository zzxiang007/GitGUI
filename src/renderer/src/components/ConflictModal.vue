<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { ConflictBlock, ConflictChoice, ConflictFile, FileResolution } from '@shared/types'
import { state, resolveConflicts, cancelConflicts } from '../store'
import Icon from './Icon.vue'

const curIdx = ref(0)
const choices = ref<Record<string, (ConflictChoice | null)[]>>({})

const payload = computed(() => state.conflictPayload)
const files = computed(() => payload.value?.files ?? [])
const cur = computed<ConflictFile | null>(() => files.value[Math.min(curIdx.value, files.value.length - 1)] ?? null)

watch(
  () => state.conflictPayload,
  (p) => {
    if (!p) return
    const next: Record<string, (ConflictChoice | null)[]> = {}
    for (const f of p.files) next[f.path] = f.blocks.map(() => null)
    choices.value = next
    curIdx.value = 0
  },
  { immediate: true }
)

const totalBlocks = computed(() => files.value.reduce((n, f) => n + f.blocks.length, 0))
const pickedCount = computed(() => {
  let n = 0
  for (const f of files.value) for (const c of choices.value[f.path] ?? []) if (c) n++
  return n
})
const allPicked = computed(() => totalBlocks.value > 0 && pickedCount.value === totalBlocks.value)

const op = computed(() => payload.value?.op ?? (payload.value?.phase === 'stash' ? 'pull' : 'merge'))

const title = computed(() => {
  const p = payload.value
  if (!p) return ''
  if (p.phase === 'stash') return op.value === 'stashpop' ? '恢复 Stash 冲突' : '恢复本地改动冲突'
  if (op.value === 'revert') return '解决撤销冲突'
  if (op.value === 'cherry') return '解决拣选冲突'
  return '解决合并冲突'
})
const subtitle = computed(() => {
  const p = payload.value
  if (!p) return ''
  const meta = `${p.files.length} 个文件 · ${totalBlocks.value} 处冲突`
  if (p.phase === 'stash') {
    if (op.value === 'stashpop') return `恢复 ${p.localLabel} 时遇到冲突 · ${meta}`
    return `已拉取 ${p.remoteLabel}，恢复本地改动时遇到冲突 · ${meta}`
  }
  return `${p.localLabel} ← ${p.remoteLabel} · ${meta}`
})
const localColLabel = computed(() => {
  const p = payload.value
  if (!p) return ''
  if (p.phase === 'stash') return op.value === 'stashpop' ? `暂存改动（${p.localLabel}）` : `本地改动 · ${p.localLabel}`
  return `本地 · ${p.localLabel}`
})
const remoteColLabel = computed(() => {
  const p = payload.value
  if (!p) return ''
  if (p.phase === 'stash') return op.value === 'stashpop' ? `当前代码 · ${p.remoteLabel}` : `已拉取 · ${p.remoteLabel}`
  return `远端 · ${p.remoteLabel}`
})
const primaryText = computed(() => {
  if (state.conflictBusy) return '正在处理…'
  if (payload.value?.phase === 'stash') return op.value === 'stashpop' ? '完成并应用' : '完成并继续'
  if (op.value === 'revert') return '完成撤销并提交'
  if (op.value === 'cherry') return '完成拣选并提交'
  return '完成合并并提交'
})

function splitPath(p: string): { name: string; dir: string } {
  const i = p.lastIndexOf('/')
  return i < 0 ? { name: p, dir: '' } : { name: p.slice(i + 1), dir: p.slice(0, i) }
}

function kindLabel(f: ConflictFile): string {
  if (f.kind === 'binary') return '二进制'
  if (f.kind === 'deleted-local' || f.kind === 'deleted-remote') return '删除冲突'
  if (f.kind === 'whole') return '整文件冲突'
  return '文本冲突'
}

function blockTitle(f: ConflictFile, bi: number): string {
  if (f.kind === 'binary') return '二进制文件，无法逐行合并'
  if (f.kind === 'deleted-local' || f.kind === 'deleted-remote') return '文件删除冲突'
  if (f.kind === 'whole') return '整文件冲突'
  return `冲突 ${bi + 1} / ${f.blocks.length}`
}

function canBoth(f: ConflictFile, b: ConflictBlock): boolean {
  return !f.binary && !b.localMissing && !b.remoteMissing
}

function choiceOf(f: ConflictFile, bi: number): ConflictChoice | null {
  return choices.value[f.path]?.[bi] ?? null
}

function choose(f: ConflictFile, bi: number, c: ConflictChoice): void {
  if (state.conflictBusy) return
  const b = f.blocks[bi]
  if (c === 'both' && !canBoth(f, b)) return
  const arr = choices.value[f.path]
  if (!arr) return
  arr[bi] = c
}

function filePicked(f: ConflictFile): number {
  return (choices.value[f.path] ?? []).filter(Boolean).length
}

function fileDone(f: ConflictFile): boolean {
  return f.blocks.length > 0 && filePicked(f) === f.blocks.length
}

function fill(kind: 'local' | 'remote'): void {
  if (state.conflictBusy) return
  for (const f of files.value) {
    const arr = choices.value[f.path]
    if (!arr) continue
    for (let i = 0; i < arr.length; i++) arr[i] = kind
  }
}

function finish(): void {
  if (!allPicked.value || state.conflictBusy) return
  const resolutions: FileResolution[] = files.value.map((f) => ({
    path: f.path,
    choices: [...(choices.value[f.path] ?? [])] as ConflictChoice[]
  }))
  void resolveConflicts(resolutions)
}

function cancel(): void {
  if (state.conflictBusy) return
  void cancelConflicts()
}

function onKey(e: KeyboardEvent): void {
  if (e.key === 'Escape') {
    e.preventDefault()
    cancel()
    return
  }
  if (e.key === 'Enter' && allPicked.value) {
    const t = e.target as HTMLElement | null
    if (t && t.tagName === 'BUTTON') return
    e.preventDefault()
    finish()
  }
}

onMounted(() => window.addEventListener('keydown', onKey))
onBeforeUnmount(() => window.removeEventListener('keydown', onKey))
</script>

<template>
  <div v-if="payload" class="overlay">
    <div class="dialog cf-dialog">
      <div class="dialog-head cf-head">
        <div class="cf-head-text">
          <div class="dialog-title">{{ title }}</div>
          <div class="cf-sub">{{ subtitle }}</div>
        </div>
        <button class="icon-btn" title="取消并还原" :disabled="state.conflictBusy" @click="cancel">
          <Icon name="x" :size="15" />
        </button>
      </div>
      <div class="cf-body">
        <aside class="cf-files">
          <button
            v-for="(f, i) in files"
            :key="f.path"
            class="cf-file"
            :class="{ on: i === curIdx, done: fileDone(f) }"
            :title="f.path"
            @click="curIdx = i"
          >
            <span class="cf-file-text">
              <span class="cf-file-name">{{ splitPath(f.path).name }}</span>
              <span class="cf-file-dir">{{ splitPath(f.path).dir }}</span>
            </span>
            <span class="cf-count" :class="{ done: fileDone(f) }">
              <Icon v-if="fileDone(f)" name="check" :size="12" :stroke="2.4" />
              <template v-else>{{ filePicked(f) }}/{{ f.blocks.length }}</template>
            </span>
          </button>
        </aside>
        <div v-if="cur" class="cf-main">
          <div class="cf-file-head">
            <span class="cf-path" :title="cur.path">{{ cur.path }}</span>
            <span class="cf-kind">{{ kindLabel(cur) }}</span>
          </div>
          <div class="cf-scroll">
            <div
              v-for="(b, bi) in cur.blocks"
              :key="cur.path + '#' + bi"
              class="cf-block"
              :class="{ picked: !!choiceOf(cur, bi) }"
            >
              <div class="cf-block-head">
                <span class="cf-block-title">{{ blockTitle(cur, bi) }}</span>
                <div class="cf-opts">
                  <button
                    class="cf-opt"
                    :class="{ on: choiceOf(cur, bi) === 'local' }"
                    :disabled="state.conflictBusy"
                    @click="choose(cur, bi, 'local')"
                  >
                    本地
                  </button>
                  <button
                    class="cf-opt"
                    :class="{ on: choiceOf(cur, bi) === 'remote' }"
                    :disabled="state.conflictBusy"
                    @click="choose(cur, bi, 'remote')"
                  >
                    远端
                  </button>
                  <button
                    v-if="canBoth(cur, b)"
                    class="cf-opt"
                    :class="{ on: choiceOf(cur, bi) === 'both' }"
                    :disabled="state.conflictBusy"
                    @click="choose(cur, bi, 'both')"
                  >
                    保留双方
                  </button>
                </div>
              </div>
              <div class="cf-cols">
                <div class="cf-col" :class="{ on: choiceOf(cur, bi) === 'local' }">
                  <div class="cf-col-head"><span class="cf-dot local"></span>{{ localColLabel }}</div>
                  <div v-if="b.localMissing" class="cf-missing">本地已删除该文件</div>
                  <div v-else-if="cur.binary" class="cf-missing">二进制文件，无法预览</div>
                  <pre v-else-if="!b.local" class="cf-missing">（空）</pre>
                  <pre v-else class="cf-code">{{ b.local }}</pre>
                </div>
                <div class="cf-col" :class="{ on: choiceOf(cur, bi) === 'remote' || choiceOf(cur, bi) === 'both' }">
                  <div class="cf-col-head"><span class="cf-dot remote"></span>{{ remoteColLabel }}</div>
                  <div v-if="b.remoteMissing" class="cf-missing">远端已删除该文件</div>
                  <div v-else-if="cur.binary" class="cf-missing">二进制文件，无法预览</div>
                  <pre v-else-if="!b.remote" class="cf-missing">（空）</pre>
                  <pre v-else class="cf-code">{{ b.remote }}</pre>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
      <div class="cf-foot">
        <span class="cf-progress">已选 <em :class="{ ok: allPicked }">{{ pickedCount }}</em> / {{ totalBlocks }} 处</span>
        <span class="cf-spacer"></span>
        <button class="cf-link" :disabled="state.conflictBusy" @click="fill('local')">全部用本地</button>
        <button class="cf-link" :disabled="state.conflictBusy" @click="fill('remote')">全部用远端</button>
        <button class="btn-ghost" :disabled="state.conflictBusy" @click="cancel">取消并还原</button>
        <button class="btn-primary" :disabled="!allPicked || state.conflictBusy" @click="finish">
          {{ primaryText }}
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.cf-dialog {
  width: 980px;
  max-width: calc(100vw - 40px);
  height: min(660px, calc(100vh - 48px));
  display: flex;
  flex-direction: column;
}

.cf-head {
  height: 62px;
  flex: none;
  padding: 0 10px 0 18px;
  align-items: center;
}

.cf-head-text {
  flex: 1;
  min-width: 0;
}

.cf-sub {
  margin-top: 1px;
  font-size: 11.5px;
  color: var(--ink-3);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.cf-body {
  flex: 1;
  min-height: 0;
  display: flex;
}

.cf-files {
  flex: none;
  width: clamp(170px, 22%, 220px);
  padding: 8px 6px;
  background: var(--sidebar);
  border-right: 1px solid var(--line-soft);
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.cf-file {
  width: 100%;
  min-width: 0;
  padding: 7px 8px;
  border-radius: 6px;
  display: flex;
  align-items: center;
  gap: 8px;
  text-align: left;
}

.cf-file:hover {
  background: rgba(0, 0, 0, 0.05);
}

.cf-file.on {
  background: rgba(var(--blue-rgb), 0.11);
}

.cf-file-text {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.cf-file-name {
  font-size: 12.5px;
  font-weight: 500;
  line-height: 17px;
  color: var(--ink);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.cf-file.on .cf-file-name {
  color: var(--blue);
}

.cf-file-dir {
  font-size: 11px;
  line-height: 15px;
  color: var(--ink-3);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.cf-count {
  flex: none;
  min-width: 24px;
  height: 20px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-family: var(--mono);
  font-size: 10.5px;
  color: var(--ink-3);
}

.cf-count.done {
  color: var(--blue);
}

.cf-main {
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.cf-file-head {
  flex: none;
  height: 42px;
  padding: 0 16px;
  display: flex;
  align-items: center;
  gap: 8px;
  border-bottom: 1px solid var(--line);
}

.cf-path {
  flex: 0 1 auto;
  min-width: 0;
  font-size: 12.5px;
  font-weight: 500;
  color: var(--ink-2);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.cf-kind {
  flex: none;
  padding: 2px 7px;
  border-radius: 5px;
  background: var(--soft);
  font-size: 11px;
  font-weight: 500;
  color: var(--ink-3);
}

.cf-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 12px 16px 20px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.cf-block {
  flex: none;
  padding: 10px 12px 12px;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: #fff;
}

.cf-block.picked {
  border-color: rgba(var(--blue-rgb), 0.45);
  box-shadow: 0 0 0 2px rgba(var(--blue-rgb), 0.1);
}

.cf-block-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 8px;
}

.cf-block-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--ink);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.cf-opts {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2px;
  border-radius: 7px;
  background: rgba(0, 0, 0, 0.065);
}

.cf-opt {
  height: 22px;
  padding: 0 9px;
  border-radius: 5px;
  font-size: 11.5px;
  font-weight: 500;
  color: var(--ink-2);
  white-space: nowrap;
  transition: background 0.1s ease, color 0.1s ease;
}

.cf-opt:hover:not(.on) {
  color: var(--ink);
  background: rgba(0, 0, 0, 0.04);
}

.cf-opt.on {
  background: #fff;
  color: var(--ink);
  font-weight: 600;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.12), 0 0 0 0.5px rgba(0, 0, 0, 0.04);
}

.cf-opt:disabled {
  opacity: 0.5;
}

.cf-cols {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: 8px;
}

.cf-col {
  min-width: 0;
  padding: 6px;
  border-radius: 9px;
  border: 1px solid transparent;
}

.cf-col.on {
  background: rgba(var(--blue-rgb), 0.045);
  border-color: rgba(var(--blue-rgb), 0.18);
}

.cf-col-head {
  display: flex;
  align-items: center;
  gap: 5px;
  margin-bottom: 5px;
  padding: 0 2px;
  font-size: 11px;
  font-weight: 500;
  color: var(--ink-3);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.cf-dot {
  flex: none;
  width: 6px;
  height: 6px;
  border-radius: 50%;
}

.cf-dot.local {
  background: var(--blue);
}

.cf-dot.remote {
  background: #9a6b2f;
}

.cf-code,
.cf-missing {
  margin: 0;
  padding: 8px 10px;
  border-radius: 7px;
  background: rgba(0, 0, 0, 0.035);
  max-height: 172px;
  overflow: auto;
  user-select: text;
}

.cf-code {
  font-family: var(--mono);
  font-size: 11.5px;
  line-height: 1.6;
  font-variant-ligatures: none;
  color: var(--ink);
  white-space: pre-wrap;
  word-break: break-word;
  tab-size: 2;
}

.cf-missing {
  font-family: var(--font);
  font-size: 12px;
  line-height: 1.6;
  color: var(--ink-3);
  min-height: 34px;
  box-sizing: border-box;
  white-space: pre-wrap;
}

.cf-foot {
  flex: none;
  height: 56px;
  padding: 0 14px 0 16px;
  display: flex;
  align-items: center;
  gap: 8px;
  border-top: 1px solid var(--line-soft);
  background: #fff;
}

.cf-progress {
  flex: none;
  font-size: 12px;
  color: var(--ink-3);
  white-space: nowrap;
}

.cf-progress em {
  font-style: normal;
  font-family: var(--mono);
  font-weight: 500;
  color: var(--ink);
}

.cf-progress em.ok {
  color: var(--blue);
}

.cf-spacer {
  flex: 1;
  min-width: 0;
}

.cf-link {
  flex: none;
  height: 28px;
  padding: 0 8px;
  border-radius: 6px;
  font-size: 12px;
  font-weight: 500;
  color: var(--blue);
  white-space: nowrap;
}

.cf-link:hover:not(:disabled) {
  background: var(--blue-tint);
}

.cf-link:disabled {
  opacity: 0.45;
}

.cf-foot .btn-ghost,
.cf-foot .btn-primary {
  flex: none;
  white-space: nowrap;
}
</style>