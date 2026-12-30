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
  width: 408px;
}

.cm-head {
  padding: 20px 20px 0;
}

.cm-head .dialog-title {
  font-size: 14px;
  font-weight: 600;
  line-height: 20px;
  letter-spacing: -0.1px;
}

.cm-body {
  padding: 8px 20px 16px;
}

.cm-msg {
  margin: 0;
  font-size: 13px;
  line-height: 1.55;
  color: var(--ink-2);
  white-space: pre-wrap;
  word-break: break-word;
}

.cm-detail {
  margin: 6px 0 0;
  font-size: 12px;
  line-height: 1.55;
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
  padding: 0 20px 18px;
  background: transparent;
}

.cm-btn {
  height: 28px;
  padding: 0 14px;
  border-radius: 6px;
  font-size: 13px;
  font-weight: 500;
  white-space: nowrap;
  transition: background 0.12s ease, border-color 0.12s ease, transform 0.1s ease;
}

.cm-btn:active:not(:disabled) {
  transform: scale(0.97);
}

.cm-btn.ghost {
  border: 1px solid var(--line-input);
  background: var(--surface);
  color: var(--ink);
}

.cm-btn.ghost:hover:not(:disabled) {
  background: var(--surface-2);
  border-color: var(--line-bold);
}

.cm-btn.primary {
  border: none;
  background: var(--blue-fill);
  color: var(--on-accent);
}

.cm-btn.primary:hover:not(:disabled) {
  background: var(--blue-fill-hover);
}

.cm-btn.primary:active:not(:disabled) {
  background: var(--blue-fill-press);
}

.cm-btn.danger {
  border: 1px solid var(--line-input);
  background: var(--surface);
  color: var(--red);
}

.cm-btn.danger:hover:not(:disabled) {
  background: var(--red-tint);
  border-color: rgba(var(--red-rgb), 0.35);
}

.cm-btn:disabled {
  opacity: 0.45;
}
</style>