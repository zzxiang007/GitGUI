<script setup lang="ts">
import { ref } from 'vue'
import { state, applyOpen, errText, openFolderPicker, suggestMasterCleanupAfterClone } from '../store'
import { translateError } from '../errors'
import Icon from './Icon.vue'

const url = ref('')
const err = ref('')
const busy = ref(false)

function close(): void {
  if (busy.value) return
  state.cloneModal = false
}

function browse(): void {
  openFolderPicker('clone')
}

async function submit(): Promise<void> {
  if (busy.value || !url.value.trim() || !state.cloneDir.trim()) return
  busy.value = true
  err.value = ''
  try {
    const res = await window.api.cloneRepo(url.value, state.cloneDir)
    if (!res.ok || !res.status) {
      err.value = translateError(res.error || '克隆失败')
      return
    }
    state.recent = res.recent || state.recent
    state.cloneModal = false
    await applyOpen(res.status)
    void suggestMasterCleanupAfterClone()
  } catch (e) {
    err.value = translateError(errText(e))
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div class="overlay" @mousedown.self="close">
    <div class="dialog">
      <div class="dialog-head">
        <div class="dialog-title">克隆仓库</div>
        <button class="icon-btn" @click="close">
          <Icon name="x" :size="15" />
        </button>
      </div>
      <div class="clone-body">
        <label class="fld">
          <span>仓库地址</span>
          <input v-model="url" class="input" placeholder="https:// 或 git@…" spellcheck="false" />
        </label>
        <label class="fld">
          <span>本地目录</span>
          <div class="fld-row">
            <input v-model="state.cloneDir" class="input" placeholder="例如 D:\repos\my-project" spellcheck="false" />
            <button class="btn-ghost" @click="browse">浏览…</button>
          </div>
        </label>
        <div v-if="err" class="fld-err">{{ err }}</div>
      </div>
      <div class="dialog-foot">
        <button class="btn-ghost" @click="close">取消</button>
        <button class="btn-primary" :disabled="!url.trim() || !state.cloneDir.trim() || busy" @click="submit">
          {{ busy ? '克隆中…' : '克隆' }}
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.clone-body {
  padding: 16px 18px 14px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.fld {
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-size: 12px;
  font-weight: 500;
  color: var(--ink-2);
  letter-spacing: 0.1px;
}

.fld-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.fld-err {
  font-size: 12px;
  color: var(--red);
  white-space: pre-wrap;
  word-break: break-word;
  user-select: text;
}
</style>