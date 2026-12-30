<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { ConflictBlock, ConflictChoice, ConflictFile, FileResolution } from '@shared/types'
import { state, resolveConflicts, cancelConflicts } from '../store'
import { suggestConflict } from '../conflictSuggest'
import { smartMergeBlock } from '@shared/smartMerge'
import Icon from './Icon.vue'

const curIdx = ref(0)
const curBlockIdx = ref(0)
const choices = ref<Record<string, (ConflictChoice | null)[]>>({})
/** 自动选中的原因；用户手动改选后清空 */
const autoPicked = ref<Record<string, (string | null)[]>>({})
const editMode = ref<Record<string, boolean>>({})
const editText = ref<Record<string, string>>({})
/** 刚跳转到的冲突块，短暂高亮提示位置 */
const focusKey = ref('')
let focusTimer: number | undefined
const scrollEl = ref<HTMLElement | null>(null)
const editEl = ref<HTMLTextAreaElement | null>(null)
const hint = ref('')

const payload = computed(() => state.conflictPayload)
const files = computed(() => payload.value?.files ?? [])
const cur = computed<ConflictFile | null>(() => files.value[Math.min(curIdx.value, files.value.length - 1)] ?? null)

function canManualEdit(f: ConflictFile): boolean {
  if (f.binary) return false
  if (f.kind === 'whole') return true
  return f.kind === 'text' && !!f.segments
}

watch(
  () => state.conflictPayload,
  (p) => {
    if (!p) return
    const next: Record<string, (ConflictChoice | null)[]> = {}
    const auto: Record<string, (string | null)[]> = {}
    for (const f of p.files) {
      next[f.path] = f.blocks.map(() => null)
      auto[f.path] = f.blocks.map(() => null)
      f.blocks.forEach((b, bi) => {
        const sg = suggestConflict(f, b)
        if (sg?.auto) {
          next[f.path][bi] = sg.choice
          auto[f.path][bi] = sg.reason
        }
      })
    }
    choices.value = next
    autoPicked.value = auto
    editMode.value = {}
    editText.value = {}
    curIdx.value = 0
    curBlockIdx.value = 0
    hint.value = ''
  },
  { immediate: true }
)

watch(curIdx, () => {
  curBlockIdx.value = 0
  void nextTick(() => {
    if (scrollEl.value) scrollEl.value.scrollTop = 0
  })
})

const totalBlocks = computed(() => files.value.reduce((n, f) => n + f.blocks.length, 0))

function filePicked(f: ConflictFile): number {
  if (editMode.value[f.path] && canManualEdit(f)) return f.blocks.length
  return (choices.value[f.path] ?? []).filter(Boolean).length
}

function fileDone(f: ConflictFile): boolean {
  return f.blocks.length > 0 && filePicked(f) === f.blocks.length
}

const pickedCount = computed(() => files.value.reduce((n, f) => n + filePicked(f), 0))
const allPicked = computed(() => totalBlocks.value > 0 && pickedCount.value === totalBlocks.value)
const pickedScale = computed(() =>
  totalBlocks.value > 0 ? Math.min(1, Math.max(0, pickedCount.value / totalBlocks.value)) : 0
)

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
  if (state.conflictBusy) return '正在处理'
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

/** 按行自动合并两边不重叠的改动；只有存在 diff3 祖先且能安全合并时可用 */
const smartCache = new WeakMap<ConflictBlock, string | null>()
function smartText(f: ConflictFile, b: ConflictBlock): string | null {
  if (!canBoth(f, b) || b.base === undefined) return null
  if (smartCache.has(b)) return smartCache.get(b) ?? null
  const merged = smartMergeBlock(b.base, b.local, b.remote)
  const distinct = merged === b.local || merged === b.remote ? null : merged
  smartCache.set(b, distinct)
  return distinct
}

function suggestionLabel(choice: 'local' | 'remote' | 'smart'): string {
  if (choice === 'local') return '用本地'
  if (choice === 'remote') return '用远端'
  return '智能合并'
}

function choiceOf(f: ConflictFile, bi: number): ConflictChoice | null {
  return choices.value[f.path]?.[bi] ?? null
}

function autoText(f: ConflictFile, bi: number): string {
  return autoPicked.value[f.path]?.[bi] ?? ''
}

const autoCount = computed(() =>
  files.value.reduce((n, f) => n + f.blocks.filter((_, bi) => !!autoText(f, bi)).length, 0)
)

function choose(f: ConflictFile, bi: number, c: ConflictChoice): void {
  if (state.conflictBusy) return
  const b = f.blocks[bi]
  if (c === 'both' && !canBoth(f, b)) return
  if (c === 'smart' && smartText(f, b) === null) return
  const arr = choices.value[f.path]
  if (!arr) return
  arr[bi] = c
  curBlockIdx.value = bi
  if (autoPicked.value[f.path]) autoPicked.value[f.path][bi] = null
  hint.value = ''
}

function lineRange(start: number | undefined, text: string): string {
  if (!start) return ''
  if (!text) return `L${start}`
  const n = text.split('\n').length
  return n > 1 ? `L${start}–${start + n - 1}` : `L${start}`
}

const hasSuggestions = computed(() =>
  files.value.some(
    (f) =>
      !editMode.value[f.path] &&
      f.blocks.some((b, bi) => !choiceOf(f, bi) && !!suggestConflict(f, b))
  )
)

function applySuggestions(): void {
  if (state.conflictBusy) return
  let n = 0
  for (const f of files.value) {
    if (editMode.value[f.path]) continue
    const arr = choices.value[f.path]
    if (!arr) continue
    f.blocks.forEach((b, bi) => {
      if (arr[bi]) return
      const sg = suggestConflict(f, b)
      if (sg) {
        arr[bi] = sg.choice
        if (autoPicked.value[f.path]) autoPicked.value[f.path][bi] = null
        n++
      }
    })
  }
  hint.value = n ? `已按建议预选 ${n} 处，请逐块确认后再完成` : '没有可以自动建议的冲突块'
}

function fillFile(f: ConflictFile, kind: 'local' | 'remote'): void {
  if (state.conflictBusy) return
  if (editMode.value[f.path]) return
  const arr = choices.value[f.path]
  if (!arr) return
  for (let i = 0; i < arr.length; i++) {
    arr[i] = kind
    if (autoPicked.value[f.path]) autoPicked.value[f.path][i] = null
  }
  hint.value = ''
}

function fill(kind: 'local' | 'remote'): void {
  if (state.conflictBusy) return
  for (const f of files.value) {
    if (editMode.value[f.path]) continue
    const arr = choices.value[f.path]
    if (!arr) continue
    for (let i = 0; i < arr.length; i++) {
      arr[i] = kind
      if (autoPicked.value[f.path]) autoPicked.value[f.path][i] = null
    }
  }
  hint.value = ''
}

function flashBlock(fi: number, bi: number): void {
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches
  focusKey.value = `${fi}-${bi}`
  if (focusTimer !== undefined) window.clearTimeout(focusTimer)
  focusTimer = window.setTimeout(() => {
    focusKey.value = ''
    focusTimer = undefined
  }, 1400)
  void nextTick(() => {
    const el = scrollEl.value?.querySelector(`[data-block="${fi}-${bi}"]`)
    el?.scrollIntoView({ block: 'center', behavior: reduce ? 'auto' : 'smooth' })
  })
}

function goToBlock(fi: number, bi: number): void {
  if (fi !== curIdx.value) {
    curIdx.value = fi
    void nextTick(() => {
      curBlockIdx.value = bi
      flashBlock(fi, bi)
    })
    return
  }
  curBlockIdx.value = bi
  flashBlock(fi, bi)
}

function jumpNextUnresolved(): void {
  const total = files.value.length
  if (!total) return
  const startFile = Math.min(curIdx.value, total - 1)
  for (let step = 0; step < total; step++) {
    const fi = (startFile + step) % total
    const f = files.value[fi]
    if (fileDone(f)) continue
    if (editMode.value[f.path] && canManualEdit(f)) continue
    const arr = choices.value[f.path] ?? []
    const bi = arr.findIndex((c) => !c)
    if (bi < 0) continue
    goToBlock(fi, bi)
    return
  }
}

/** 在当前文件与所有冲突块之间循环跳转 */
function jumpBlock(dir: -1 | 1): void {
  const f = cur.value
  if (!f || editMode.value[f.path]) return
  const flat: { fi: number; bi: number }[] = []
  files.value.forEach((file, fi) => file.blocks.forEach((_, bi) => flat.push({ fi, bi })))
  if (!flat.length) return
  const hit = flat.findIndex((x) => x.fi === curIdx.value && x.bi === curBlockIdx.value)
  const idx = hit >= 0 ? hit : flat.findIndex((x) => x.fi === curIdx.value)
  const next = idx < 0 ? (dir > 0 ? 0 : flat.length - 1) : (idx + dir + flat.length) % flat.length
  goToBlock(flat[next].fi, flat[next].bi)
}

function setFile(i: number): void {
  if (i === curIdx.value) return
  curIdx.value = i
}

function joinUnion(a: string, b: string): string {
  if (!a) return b
  if (!b) return a
  if (a === b) return a
  return a + (a.endsWith('\n') ? '' : '\n') + b
}

function chosenText(b: ConflictBlock, c: ConflictChoice): string {
  if (c === 'local') return b.local
  if (c === 'remote') return b.remote
  if (c === 'smart') {
    const merged = b.base !== undefined ? smartMergeBlock(b.base, b.local, b.remote) : null
    return merged ?? joinUnion(b.local, b.remote)
  }
  return joinUnion(b.local, b.remote)
}

/** 按当前逐块选择拼出完整文件（换行统一为 \n，提交时后端按原文件换行符写回） */
function buildMerged(f: ConflictFile, arr: (ConflictChoice | null)[]): string {
  if (f.kind === 'whole') return chosenText(f.blocks[0], arr[0] ?? 'local')
  if (f.kind !== 'text' || !f.segments) return ''
  return f.segments
    .map((seg) =>
      seg.text !== undefined ? seg.text : chosenText(f.blocks[seg.block ?? 0], arr[seg.block ?? 0] ?? 'local')
    )
    .join('\n')
}

function toggleEdit(f: ConflictFile): void {
  if (state.conflictBusy || !canManualEdit(f)) return
  if (editMode.value[f.path]) {
    delete editMode.value[f.path]
    delete editText.value[f.path]
    hint.value = ''
    return
  }
  const arr = choices.value[f.path] ?? []
  editText.value[f.path] = buildMerged(f, arr)
  editMode.value[f.path] = true
  hint.value = ''
  void nextTick(() => editEl.value?.focus())
}

function resetEditText(f: ConflictFile): void {
  const arr = choices.value[f.path] ?? []
  editText.value[f.path] = buildMerged(f, arr)
}

function finish(): void {
  if (!allPicked.value || state.conflictBusy) return
  const resolutions: FileResolution[] = files.value.map((f) => {
    const arr = choices.value[f.path] ?? []
    if (editMode.value[f.path] && canManualEdit(f)) {
      return {
        path: f.path,
        choices: arr.map((c) => c ?? 'local') as ConflictChoice[],
        content: editText.value[f.path] ?? ''
      }
    }
    return { path: f.path, choices: [...arr] as ConflictChoice[] }
  })
  void resolveConflicts(resolutions)
}

function cancel(): void {
  if (state.conflictBusy) return
  void cancelConflicts()
}

function onKey(e: KeyboardEvent): void {
  if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
    const t = e.target as HTMLElement | null
    if (t && (t.tagName === 'TEXTAREA' || t.tagName === 'INPUT')) return
    e.preventDefault()
    jumpBlock(e.key === 'ArrowDown' ? 1 : -1)
    return
  }
  if (e.key === 'Escape') {
    e.preventDefault()
    cancel()
    return
  }
  if (e.key === 'Enter' && allPicked.value) {
    const t = e.target as HTMLElement | null
    if (t && (t.tagName === 'BUTTON' || t.tagName === 'TEXTAREA' || t.tagName === 'INPUT')) return
    e.preventDefault()
    finish()
  }
}

onMounted(() => window.addEventListener('keydown', onKey))
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKey)
  if (focusTimer !== undefined) window.clearTimeout(focusTimer)
})
</script>

<template>
  <div v-if="payload" class="overlay">
    <div class="dialog cf-dialog" role="dialog" aria-modal="true" :aria-label="title">
      <div class="dialog-head cf-head">
        <div class="cf-head-text">
          <div class="dialog-title">{{ title }}</div>
          <div class="cf-sub">{{ subtitle }}</div>
        </div>
        <button class="icon-btn" title="取消并还原" aria-label="取消并还原" :disabled="state.conflictBusy" @click="cancel">
          <Icon name="x" :size="15" />
        </button>
        <div class="cf-rail" aria-hidden="true">
          <i :class="{ ok: allPicked }" :style="{ transform: `scaleX(${pickedScale})` }"></i>
        </div>
      </div>
      <div class="cf-body">
        <aside class="cf-files">
          <button
            v-for="(f, i) in files"
            :key="f.path"
            class="cf-file"
            :class="{ on: i === curIdx, done: fileDone(f) }"
            :title="f.path"
            :aria-current="i === curIdx ? 'true' : undefined"
            @click="setFile(i)"
          >
            <span class="cf-file-text">
              <span class="cf-file-name">{{ splitPath(f.path).name }}</span>
              <span class="cf-file-dir">{{ splitPath(f.path).dir }}</span>
            </span>
            <span class="cf-count" :class="{ done: fileDone(f) }">
              <template v-if="editMode[f.path] && canManualEdit(f)">手动</template>
              <Icon v-else-if="fileDone(f)" name="check" :size="12" :stroke="2.4" />
              <template v-else>{{ filePicked(f) }}/{{ f.blocks.length }}</template>
            </span>
          </button>
        </aside>
        <div v-if="cur" class="cf-main">
          <div class="cf-file-head">
            <span class="cf-path" :title="cur.path">{{ cur.path }}</span>
            <span class="cf-kind">{{ kindLabel(cur) }}</span>
            <span v-if="editMode[cur.path] && canManualEdit(cur)" class="cf-manual">手动编辑结果</span>
            <span v-if="!editMode[cur.path] && cur.blocks.length" class="cf-step">
              <button
                class="dn-btn"
                title="上一处冲突（Alt+↑）"
                aria-label="上一处冲突"
                :disabled="state.conflictBusy"
                @click="jumpBlock(-1)"
              >
                <Icon name="chevron-up" :size="11" :stroke="2.2" />
              </button>
              <span class="cf-step-pos">{{ curBlockIdx + 1 }} / {{ cur.blocks.length }}</span>
              <button
                class="dn-btn"
                title="下一处冲突（Alt+↓）"
                aria-label="下一处冲突"
                :disabled="state.conflictBusy"
                @click="jumpBlock(1)"
              >
                <Icon name="chevron-down" :size="11" :stroke="2.2" />
              </button>
            </span>
            <span class="cf-spacer"></span>
            <template v-if="!editMode[cur.path] && cur.blocks.length">
              <button class="cf-link sm" :disabled="state.conflictBusy" @click="fillFile(cur, 'local')">本文件全用本地</button>
              <button class="cf-link sm" :disabled="state.conflictBusy" @click="fillFile(cur, 'remote')">全用远端</button>
            </template>
            <button
              v-if="canManualEdit(cur)"
              class="cf-toggle"
              :class="{ on: editMode[cur.path] }"
              :disabled="state.conflictBusy"
              :title="editMode[cur.path] ? '返回逐块选择（手动修改将丢弃）' : '把合并结果当普通文本直接修改'"
              @click="toggleEdit(cur)"
            >
              {{ editMode[cur.path] ? '放弃手动修改' : '编辑结果' }}
            </button>
          </div>
          <div v-if="editMode[cur.path] && canManualEdit(cur)" class="cf-edit-wrap">
            <div class="cf-edit-hint">
              <span>已按当前选择生成完整内容（未选的块按本地处理），可直接修改后完成。</span>
              <span class="cf-spacer"></span>
              <button class="cf-link sm" :disabled="state.conflictBusy" @click="resetEditText(cur)">按当前选择重新生成</button>
            </div>
            <textarea
              ref="editEl"
              v-model="editText[cur.path]"
              class="cf-editor"
              spellcheck="false"
              wrap="off"
              aria-label="编辑合并结果"
            ></textarea>
          </div>
          <div v-else ref="scrollEl" class="cf-scroll">
            <div
              v-for="(b, bi) in cur.blocks"
              :key="cur.path + '#' + bi"
              class="cf-block"
              :class="{
                picked: !!choiceOf(cur, bi),
                cur: curBlockIdx === bi && !(focusKey === curIdx + '-' + bi),
                focus: focusKey === curIdx + '-' + bi
              }"
              :data-block="curIdx + '-' + bi"
              @mousedown="curBlockIdx = bi"
            >
              <div class="cf-block-head">
                <span class="cf-block-title">{{ blockTitle(cur, bi) }}</span>
                <span v-if="autoText(cur, bi)" class="cf-tag" :title="'自动判断：' + autoText(cur, bi)">
                  自动：{{ autoText(cur, bi) }}
                </span>
                <button
                  v-else-if="suggestConflict(cur, b) && !choiceOf(cur, bi)"
                  class="cf-suggest"
                  :title="suggestConflict(cur, b)!.reason"
                  :disabled="state.conflictBusy"
                  @click="choose(cur, bi, suggestConflict(cur, b)!.choice)"
                >
                  建议：{{ suggestionLabel(suggestConflict(cur, b)!.choice) }}
                </button>
                <span class="cf-spacer"></span>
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
                    v-if="smartText(cur, b) !== null"
                    class="cf-opt"
                    :class="{ on: choiceOf(cur, bi) === 'smart' }"
                    :disabled="state.conflictBusy"
                    title="按行自动合并两边不重叠的改动"
                    @click="choose(cur, bi, 'smart')"
                  >
                    智能合并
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
                  <div class="cf-col-head">
                    <span class="cf-dot local"></span>
                    <span class="cf-col-label">{{ localColLabel }}</span>
                    <span v-if="lineRange(b.localLine, b.local)" class="cf-line">{{ lineRange(b.localLine, b.local) }}</span>
                  </div>
                  <div v-if="b.localMissing" class="cf-missing">本地已删除该文件</div>
                  <div v-else-if="cur.binary" class="cf-missing">二进制文件，无法预览</div>
                  <pre v-else-if="!b.local" class="cf-missing">（空）</pre>
                  <pre v-else class="cf-code">{{ b.local }}</pre>
                </div>
                <div class="cf-col" :class="{ on: choiceOf(cur, bi) === 'remote' || choiceOf(cur, bi) === 'both' }">
                  <div class="cf-col-head">
                    <span class="cf-dot remote"></span>
                    <span class="cf-col-label">{{ remoteColLabel }}</span>
                    <span v-if="lineRange(b.remoteLine, b.remote)" class="cf-line">{{ lineRange(b.remoteLine, b.remote) }}</span>
                  </div>
                  <div v-if="b.remoteMissing" class="cf-missing">远端已删除该文件</div>
                  <div v-else-if="cur.binary" class="cf-missing">二进制文件，无法预览</div>
                  <pre v-else-if="!b.remote" class="cf-missing">（空）</pre>
                  <pre v-else class="cf-code">{{ b.remote }}</pre>
                </div>
              </div>
              <div v-if="choiceOf(cur, bi) === 'smart'" class="cf-smart">
                <div class="cf-smart-head">
                  <span class="cf-col-label">合并结果</span>
                  <span class="cf-smart-note">两边的改动都已保留</span>
                </div>
                <pre class="cf-code">{{ smartText(cur, b) }}</pre>
              </div>
            </div>
          </div>
        </div>
      </div>
      <div class="cf-foot">
        <span class="cf-progress">
          已选 <em :class="{ ok: allPicked }">{{ pickedCount }}</em> / {{ totalBlocks }} 处
          <template v-if="autoCount"> · 自动 {{ autoCount }} 处</template>
        </span>
        <span v-if="hint" class="cf-hint">{{ hint }}</span>
        <button v-if="!allPicked" class="cf-link" :disabled="state.conflictBusy" @click="jumpNextUnresolved">
          下一处未选
        </button>
        <span class="cf-spacer"></span>
        <button v-if="hasSuggestions" class="cf-link" :disabled="state.conflictBusy" @click="applySuggestions">
          按建议预选
        </button>
        <button class="cf-link" :disabled="state.conflictBusy" @click="fill('local')">全部用本地</button>
        <button class="cf-link" :disabled="state.conflictBusy" @click="fill('remote')">全部用远端</button>
        <button class="btn-ghost" :disabled="state.conflictBusy" @click="cancel">取消并还原</button>
        <button class="btn-primary" :disabled="!allPicked || state.conflictBusy" @click="finish">
          <span v-if="state.conflictBusy" class="spinner sm"></span>
          {{ primaryText }}
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.cf-dialog {
  width: 1000px;
  max-width: calc(100vw - 40px);
  height: min(680px, calc(100vh - 48px));
  display: flex;
  flex-direction: column;
}

.cf-head {
  height: 56px;
  flex: none;
  padding: 0 8px 0 18px;
  align-items: center;
  position: relative;
}

.cf-rail {
  position: absolute;
  left: 0;
  right: 0;
  bottom: -1px;
  height: 2px;
  overflow: hidden;
  background: rgba(0, 0, 0, 0.045);
  pointer-events: none;
}

.cf-rail i {
  display: block;
  height: 100%;
  background: var(--blue);
  transform-origin: left center;
  transition: transform 0.24s var(--ease-out), background 0.18s ease;
}

.cf-rail i.ok {
  background: var(--green);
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
  border-right: 1px solid rgba(0, 0, 0, 0.06);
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
  transition: background 0.12s ease;
}

.cf-file:hover {
  background: rgba(0, 0, 0, 0.05);
}

.cf-file.on {
  background: rgba(var(--blue-rgb), 0.11);
}

.cf-file:active {
  background: rgba(var(--blue-rgb), 0.16);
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
  color: var(--ink);
  font-weight: 600;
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
  min-height: 42px;
  padding: 0 12px 0 16px;
  display: flex;
  align-items: center;
  gap: 6px;
  border-bottom: 1px solid rgba(0, 0, 0, 0.06);
}

.cf-path {
  flex: 0 1 auto;
  min-width: 0;
  font-size: 12px;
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

.cf-manual {
  flex: none;
  padding: 2px 7px;
  border-radius: 5px;
  background: var(--blue-tint);
  font-size: 11px;
  font-weight: 500;
  color: var(--blue);
}

.cf-step {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 1px;
  padding: 1px;
  border-radius: 7px;
  background: rgba(0, 0, 0, 0.045);
}

.cf-step .dn-btn {
  width: 22px;
  height: 22px;
}

.cf-step-pos {
  min-width: 34px;
  text-align: center;
  font-family: var(--mono);
  font-size: 10.5px;
  color: var(--ink-3);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.cf-toggle {
  flex: none;
  height: 25px;
  padding: 0 10px;
  border-radius: 6px;
  border: 1px solid var(--line);
  background: #fff;
  font-size: 11.5px;
  font-weight: 500;
  color: var(--ink-2);
  white-space: nowrap;
  transition: background 0.1s ease, color 0.1s ease, border-color 0.1s ease, transform 0.1s ease;
}

.cf-toggle:active:not(:disabled) {
  transform: scale(0.97);
}

.cf-toggle:hover:not(:disabled) {
  border-color: rgba(var(--blue-rgb), 0.4);
  color: var(--blue);
  background: var(--blue-tint);
}

.cf-toggle.on {
  border-color: rgba(var(--blue-rgb), 0.45);
  color: var(--blue);
  background: var(--blue-tint);
}

.cf-toggle:disabled {
  opacity: 0.5;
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

.cf-edit-wrap {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px 16px 16px;
}

.cf-edit-hint {
  flex: none;
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 11.5px;
  color: var(--ink-3);
  white-space: nowrap;
  overflow: hidden;
}

.cf-edit-hint > span:first-child {
  overflow: hidden;
  text-overflow: ellipsis;
}

.cf-editor {
  flex: 1;
  min-height: 0;
  width: 100%;
  resize: none;
  border: 1px solid var(--line);
  border-radius: 8px;
  padding: 10px 12px;
  background: #fff;
  font-family: var(--mono);
  font-size: 12px;
  line-height: 1.6;
  font-variant-ligatures: none;
  color: var(--ink);
  overflow: auto;
  white-space: pre;
  tab-size: 2;
  user-select: text;
}

.cf-editor:focus {
  border-color: var(--blue);
  box-shadow: 0 0 0 3px var(--blue-ring);
}

.cf-block {
  flex: none;
  padding: 10px 12px 12px;
  border: 1px solid rgba(0, 0, 0, 0.07);
  border-radius: 8px;
  background: #fff;
  transition: border-color 0.14s ease;
}

.cf-block.cur:not(.picked):not(.focus) {
  border-color: rgba(0, 0, 0, 0.16);
}

.cf-block.picked {
  border-color: rgba(var(--blue-rgb), 0.22);
}

.cf-block.focus {
  border-color: var(--blue);
  box-shadow: 0 0 0 3px var(--blue-ring);
}

.cf-block-head {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 8px;
}

.cf-block-title {
  flex: none;
  font-size: 12px;
  font-weight: 600;
  color: var(--ink);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.cf-tag {
  flex: none;
  max-width: 240px;
  overflow: hidden;
  text-overflow: ellipsis;
  padding: 2px 7px;
  border-radius: 5px;
  background: var(--soft);
  font-size: 11px;
  color: var(--ink-3);
  white-space: nowrap;
}

.cf-suggest {
  flex: none;
  height: 22px;
  padding: 0 8px;
  border-radius: 5px;
  background: var(--blue-tint);
  color: var(--blue);
  font-size: 11px;
  font-weight: 500;
  white-space: nowrap;
  transition: background 0.1s ease;
}

.cf-suggest:hover:not(:disabled) {
  background: rgba(var(--blue-rgb), 0.19);
}

.cf-suggest:disabled {
  opacity: 0.5;
}

.cf-opts {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2px;
  border-radius: 7px;
  background: rgba(0, 0, 0, 0.05);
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
  box-shadow: 0 1px 1.5px rgba(0, 0, 0, 0.11), 0 0 0 0.5px rgba(0, 0, 0, 0.04);
}

.cf-opt:disabled {
  opacity: 0.5;
}

.cf-cols {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: 8px;
}

.cf-smart {
  margin-top: 8px;
  padding: 6px 8px;
  border-radius: 7px;
  background: rgba(var(--blue-rgb), 0.045);
  border: none;
}

.cf-smart-head {
  display: flex;
  align-items: center;
  gap: 5px;
  margin-bottom: 5px;
  padding: 0 2px;
  font-size: 11px;
  font-weight: 500;
  color: var(--ink-3);
}

.cf-smart-note {
  color: var(--ink-3);
  font-weight: 450;
}

.cf-col {
  min-width: 0;
  padding: 6px;
  border-radius: 7px;
  border: 1px solid transparent;
}

.cf-col.on {
  background: rgba(var(--blue-rgb), 0.04);
  border-color: rgba(var(--blue-rgb), 0.12);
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
}

.cf-col-label {
  flex: 0 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}

.cf-line {
  flex: none;
  margin-left: auto;
  padding: 0;
  border-radius: 0;
  background: transparent;
  font-family: var(--mono);
  font-size: 10.5px;
  font-weight: 450;
  color: var(--ink-4);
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
  border-radius: 6px;
  background: rgba(0, 0, 0, 0.03);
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
  height: 54px;
  padding: 0 14px 0 16px;
  display: flex;
  align-items: center;
  gap: 8px;
  border-top: 1px solid rgba(0, 0, 0, 0.06);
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

.cf-hint {
  flex: 0 1 auto;
  min-width: 0;
  font-size: 11.5px;
  color: var(--ink-3);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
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
  transition: background 0.1s ease;
}

.cf-link:active:not(:disabled) {
  background: rgba(var(--blue-rgb), 0.16);
}

.cf-link.sm {
  height: 24px;
  padding: 0 7px;
  font-size: 11.5px;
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