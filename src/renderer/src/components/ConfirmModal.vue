<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { ConfirmAction } from '@shared/types'
import { state, answerConfirm } from '../store'

const value = ref('')
const inputEl = ref<HTMLInputElement | null>(null)

watch(
  () => state.confirmReq,
  (req) => {
    value.value = req?.input?.value ?? ''
    if (req?.input) void nextTick(() => inputEl.value?.focus())
  },
  { immediate: true }
)

function choose(a: ConfirmAction): void {
  if (state.busy) return
  if (state.confirmReq?.input && a.style !== 'ghost' && !value.value.trim()) return
  answerConfirm(a.key, state.confirmReq?.input ? value.value : undefined)
}

function cancel(): void {
  answerConfirm(null)
}

function submitInput(): void {
  const req = state.confirmReq
  if (!req) return
  const primary = req.actions.find((a) => a.style === 'primary') ?? req.actions.find((a) => a.style !== 'ghost')
  if (primary) choose(primary)
}

function onKey(e: KeyboardEvent): void {
  if (e.key === 'Escape') {
    e.preventDefault()
    e.stopPropagation()
    cancel()
  }
}

onMounted(() => window.addEventListener('keydown', onKey, true))
onBeforeUnmount(() => window.removeEventListener('keydown', onKey, true))
</script>

<template>
  <div v-if="state.confirmReq" class="overlay cm-overlay">
    <div class="dialog cm-dialog" role="dialog" aria-modal="true">
      <div class="cm-head">
        <div class="dialog-title">{{ state.confirmReq.title }}</div>
      </div>
      <div class="cm-body">
        <p v-if="state.confirmReq.message" class="cm-msg">{{ state.confirmReq.message }}</p>
        <p v-if="state.confirmReq.detail" class="cm-detail">{{ state.confirmReq.detail }}</p>
        <form v-if="state.confirmReq.input" class="cm-form" @submit.prevent="submitInput">
          <input
            ref="inputEl"
            v-model="value"
            class="input"
            :placeholder="state.confirmReq.input.placeholder"
            spellcheck="false"
            autocomplete="off"
          />
        </form>
      </div>
      <div class="cm-foot">
        <button
          v-for="a in state.confirmReq.actions"
          :key="a.key"
          class="cm-btn"
          :class="a.style"
          :disabled="state.busy || (!!state.confirmReq.input && a.style !== 'ghost' && !value.trim())"
          @click="choose(a)"
        >
          {{ a.text }}
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.cm-overlay {
  z-index: 130;
}

.cm-dialog {
  width: 420px;
}

.cm-head {
  padding: 18px 20px 0;
}

.cm-head .dialog-title {
  font-size: 13.5px;
  font-weight: 600;
  line-height: 20px;
  letter-spacing: -0.1px;
}

.cm-body {
  padding: 6px 20px 14px;
}

.cm-msg {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.6;
  color: var(--ink-2);
  white-space: pre-wrap;
  word-break: break-word;
}

.cm-detail {
  margin: 8px 0 0;
  font-size: 12px;
  line-height: 1.6;
  color: var(--ink-3);
  white-space: pre-wrap;
  word-break: break-word;
}

.cm-form {
  margin-top: 10px;
}

.cm-foot {
  display: flex;
  justify-content: flex-end;
  align-items: center;
  gap: 8px;
  padding: 4px 20px 18px;
  background: transparent;
}

.cm-btn {
  height: 28px;
  padding: 0 14px;
  border-radius: 6px;
  font-size: 13px;
  font-weight: 500;
  white-space: nowrap;
  transition: background 0.12s ease, border-color 0.12s ease, box-shadow 0.12s ease;
}

.cm-btn.ghost {
  border: 1px solid rgba(0, 0, 0, 0.14);
  background: #fff;
  color: var(--ink);
  box-shadow: 0 1px 1px rgba(0, 0, 0, 0.05), inset 0 0.5px 0 rgba(255, 255, 255, 0.8);
}

.cm-btn.ghost:hover:not(:disabled) {
  background: #fafafb;
  border-color: rgba(0, 0, 0, 0.2);
}

.cm-btn.primary {
  border: 1px solid rgba(0, 78, 166, 0.9);
  background: linear-gradient(180deg, #1b84ff 0%, var(--blue) 100%);
  box-shadow: 0 1px 1.5px rgba(0, 50, 120, 0.22), inset 0 0.5px 0 rgba(255, 255, 255, 0.26);
  color: #fff;
}

.cm-btn.primary:hover:not(:disabled) {
  background: linear-gradient(180deg, #2b8eff 0%, var(--blue-hover) 100%);
}

.cm-btn.danger {
  border: 1px solid rgba(0, 0, 0, 0.14);
  background: #fff;
  color: var(--red);
  box-shadow: 0 1px 1px rgba(0, 0, 0, 0.05);
}

.cm-btn.danger:hover:not(:disabled) {
  background: var(--red-tint);
  border-color: rgba(215, 0, 21, 0.3);
}

.cm-btn:disabled {
  opacity: 0.45;
}
</style>