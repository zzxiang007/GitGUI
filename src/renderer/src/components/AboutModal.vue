<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import type { UpdateCheckResult } from '@shared/types'
import { askConfirm, installUpdate, promptUpdate, setTheme, state } from '../store'
import Icon from './Icon.vue'

const emit = defineEmits<{ (e: 'close'): void }>()

const version = ref('')
const checking = ref(false)
const checkResult = ref<UpdateCheckResult | null>(null)

const busyChecking = computed(() => checking.value || state.update.status === 'checking')

const statusText = computed(() => {
  if (busyChecking.value) return '正在检查'
  if (state.update.status === 'downloading') {
    return `正在下载 v${state.update.version}（${state.update.percent}%）`
  }
  if (state.update.status === 'ready') return `v${state.update.version} 已下载，重启后生效`
  if (state.update.status === 'available') return `发现新版本 v${state.update.version}`
  const res = checkResult.value
  if (!res) return '自动检查新版本'
  if (res.status === 'latest') return '已是最新版本'
  if (res.status === 'available') return `发现新版本 v${res.version}`
  if (res.status === 'downloading') return `正在下载 v${res.version}`
  if (res.status === 'ready') return `v${res.version} 已下载`
  return `检查失败：${res.message || '请检查网络连接'}`
})

function errorText(e: unknown): string {
  const msg = String((e as Error)?.message ?? e ?? '')
  if (/No handler registered/i.test(msg)) return '当前环境未启用自动更新'
  return msg.split('\n')[0].slice(0, 120) || '未知错误'
}

async function check(): Promise<void> {
  if (busyChecking.value || state.update.status === 'downloading') return
  checking.value = true
  checkResult.value = null
  try {
    checkResult.value = await window.api.checkUpdate()
  } catch (e) {
    checkResult.value = { status: 'error', message: errorText(e) }
  } finally {
    checking.value = false
  }
}

function toggleTheme(): void {
  setTheme(state.theme === 'dark' ? 'light' : 'dark')
}

async function resetPreferences(): Promise<void> {
  const r = await askConfirm({
    title: '重置偏好设置',
    message: '恢复默认浅色外观与界面设置并刷新，不影响仓库与提交记录。',
    actions: [
      { key: 'cancel', text: '取消', style: 'ghost' },
      { key: 'reset', text: '重置', style: 'danger' }
    ]
  })
  if (r?.key !== 'reset') return
  const keys: string[] = []
  for (let i = 0; i < window.localStorage.length; i++) {
    const key = window.localStorage.key(i)
    if (key?.startsWith('gitgui.')) keys.push(key)
  }
  for (const key of keys) window.localStorage.removeItem(key)
  window.location.reload()
}

function onKey(e: KeyboardEvent): void {
  if (e.key === 'Escape' && !state.confirmReq) {
    e.preventDefault()
    e.stopPropagation()
    emit('close')
  }
}

onMounted(async () => {
  window.addEventListener('keydown', onKey, true)
  try {
    version.value = await window.api.appVersion()
  } catch {
    version.value = ''
  }
})

onBeforeUnmount(() => window.removeEventListener('keydown', onKey, true))
</script>

<template>
  <div class="overlay ab-overlay" @mousedown.self="emit('close')">
    <div class="dialog ab-dialog" role="dialog" aria-modal="true" aria-label="关于 GitGUI">
      <button class="ab-close" type="button" title="关闭" aria-label="关闭" @click="emit('close')">
        <Icon name="x" :size="13" :stroke="2" />
      </button>

      <div class="ab-hero">
        <span class="ab-mark"><Icon name="branch" :size="28" :stroke="1.8" /></span>
        <div class="ab-name">GitGUI</div>
        <div class="ab-version">{{ version ? `版本 ${version}` : '版本未知' }}</div>
      </div>

      <div class="ab-list">
        <div class="ab-row">
          <div class="ab-row-main">
            <span class="ab-row-title">检查更新</span>
            <span class="ab-row-sub" :class="{ err: checkResult?.status === 'error' }">{{ statusText }}</span>
          </div>
          <button
            v-if="state.update.status === 'ready'"
            type="button"
            class="ab-btn primary"
            @click="installUpdate()"
          >
            重启并更新
          </button>
          <button
            v-else-if="state.update.status === 'available'"
            type="button"
            class="ab-btn primary"
            @click="promptUpdate()"
          >
            立即更新
          </button>
          <button
            v-else
            type="button"
            class="ab-btn"
            :disabled="busyChecking || state.update.status === 'downloading'"
            @click="check"
          >
            {{ busyChecking ? '检查中' : '检查更新' }}
          </button>
        </div>
        <div class="ab-row">
          <div class="ab-row-main">
            <span class="ab-row-title">深色模式</span>
            <span class="ab-row-sub">{{ state.theme === 'dark' ? '已启用暗色外观' : '使用浅色外观' }}</span>
          </div>
          <button
            type="button"
            class="ab-switch"
            role="switch"
            :aria-checked="state.theme === 'dark'"
            aria-label="深色模式"
            @click="toggleTheme"
          >
            <span class="ab-switch-knob"></span>
          </button>
        </div>
        <div class="ab-row">
          <div class="ab-row-main">
            <span class="ab-row-title">重置偏好设置</span>
            <span class="ab-row-sub">恢复默认外观与界面设置</span>
          </div>
          <button type="button" class="ab-btn" @click="resetPreferences">重置</button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.ab-overlay {
  z-index: 120;
}

.ab-dialog {
  position: relative;
  width: 392px;
  border-radius: 14px;
  background: var(--surface);
  box-shadow: var(--dialog-shadow);
}

.ab-close {
  position: absolute;
  top: 12px;
  right: 12px;
  width: 26px;
  height: 26px;
  border-radius: 50%;
  display: grid;
  place-items: center;
  color: var(--ink-3);
  transition: background 0.12s ease, color 0.12s ease;
}

.ab-close:hover {
  background: var(--hover);
  color: var(--ink);
}

.ab-hero {
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 30px 24px 22px;
  text-align: center;
}

.ab-mark {
  width: 64px;
  height: 64px;
  border-radius: 15px;
  display: grid;
  place-items: center;
  color: var(--mark-ink);
  background: linear-gradient(180deg, var(--mark-from) 0%, var(--mark-to) 100%);
  box-shadow: var(--mark-shadow);
}

.ab-name {
  margin-top: 13px;
  font-size: 20px;
  font-weight: 650;
  letter-spacing: -0.3px;
  color: var(--ink);
}

.ab-version {
  margin-top: 3px;
  font-size: 12px;
  color: var(--ink-3);
  font-variant-numeric: tabular-nums;
}

.ab-list {
  margin: 0 16px 16px;
  border: 1px solid var(--line-soft);
  border-radius: 10px;
  overflow: hidden;
  background: var(--field);
}

.ab-row {
  display: flex;
  align-items: center;
  gap: 12px;
  min-height: 54px;
  padding: 9px 10px 9px 14px;
}

.ab-row + .ab-row {
  border-top: 1px solid var(--line-soft);
}

.ab-row-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
  text-align: left;
}

.ab-row-title {
  font-size: 13px;
  font-weight: 550;
  color: var(--ink);
}

.ab-row-sub {
  font-size: 11.5px;
  line-height: 1.4;
  color: var(--ink-3);
}

.ab-row-sub.err {
  color: var(--red);
}

.ab-btn {
  flex: none;
  height: 28px;
  padding: 0 11px;
  border-radius: 7px;
  border: 1px solid var(--line-btn);
  background: var(--surface);
  font-size: 12px;
  font-weight: 500;
  color: var(--ink);
  white-space: nowrap;
  transition: background 0.12s ease, border-color 0.12s ease, opacity 0.12s ease;
}

.ab-btn:hover:not(:disabled) {
  background: var(--surface-2);
  border-color: var(--line-bold);
}

.ab-btn:active:not(:disabled) {
  background: var(--surface-3);
}

.ab-btn:disabled {
  opacity: 0.5;
}

.ab-btn.primary {
  border-color: transparent;
  background: var(--blue-fill);
  color: var(--on-accent);
}

.ab-btn.primary:hover:not(:disabled) {
  background: var(--blue-fill-hover);
}

.ab-btn.primary:active:not(:disabled) {
  background: var(--blue-fill-press);
}

.ab-switch {
  position: relative;
  flex: none;
  width: 38px;
  height: 22px;
  padding: 0;
  border-radius: 999px;
  background: var(--switch-bg);
  transition: background 0.18s var(--ease-out);
}

.ab-switch:hover {
  filter: brightness(1.06);
}

.ab-switch:active .ab-switch-knob {
  transform: scale(0.92);
}

.ab-switch[aria-checked='true'] {
  background: var(--blue-fill);
}

.ab-switch[aria-checked='true'] .ab-switch-knob {
  transform: translateX(16px);
}

.ab-switch-knob {
  position: absolute;
  top: 2px;
  left: 2px;
  width: 18px;
  height: 18px;
  border-radius: 50%;
  background: var(--switch-knob);
  box-shadow: var(--switch-shadow);
  transition: transform 0.18s var(--ease-out);
}

.ab-switch:active[aria-checked='true'] .ab-switch-knob {
  transform: translateX(16px) scale(0.92);
}
</style>