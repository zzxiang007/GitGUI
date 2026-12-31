<script setup lang="ts">
import { computed } from 'vue'
import { setDiffMode } from '../store'
import Icon from './Icon.vue'
import FileIcon from './FileIcon.vue'

const props = defineProps<{
  path: string
  nav: { count: number; index: number }
  mode: 'inline' | 'split'
  hideOpen?: boolean
}>()

const emit = defineEmits<{
  (e: 'prev'): void
  (e: 'next'): void
  (e: 'open'): void
}>()

const fileName = computed(() => {
  const p = props.path
  const i = p.lastIndexOf('/')
  return i < 0 ? p : p.slice(i + 1)
})

const navText = computed(() =>
  props.nav.index >= 0 ? `${props.nav.index + 1} / ${props.nav.count}` : `${props.nav.count} 处改动`
)
</script>

<template>
  <div class="diff-head">
    <FileIcon :name="fileName" :size="18" />
    <span class="diff-path" :title="path">{{ path }}</span>
    <slot></slot>
    <slot name="actions"></slot>
    <span class="spacer"></span>
    <div class="diff-nav" :class="{ off: !nav.count }">
      <button type="button" class="dn-btn" title="上一处改动（Alt+↑）" :disabled="!nav.count" @click="emit('prev')">
        <Icon name="chevron-up" :size="12" :stroke="2.2" />
      </button>
      <span class="dn-text">{{ navText }}</span>
      <button type="button" class="dn-btn" title="下一处改动（Alt+↓）" :disabled="!nav.count" @click="emit('next')">
        <Icon name="chevron-down" :size="12" :stroke="2.2" />
      </button>
    </div>
    <div class="seg">
      <button type="button" :class="{ on: mode === 'split' }" title="并排对比" @click="setDiffMode('split')">
        <Icon name="columns" :size="15" />
      </button>
      <button type="button" :class="{ on: mode === 'inline' }" title="行内对比" @click="setDiffMode('inline')">
        <Icon name="lines" :size="15" />
      </button>
    </div>
    <button v-if="!hideOpen" type="button" class="icon-btn" title="在编辑器中打开（Enter）" @click="emit('open')">
      <Icon name="external" :size="15" />
    </button>
  </div>
</template>

<style scoped>
.diff-head {
  height: 44px;
  flex: none;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 8px 0 16px;
  border-bottom: 1px solid var(--line-soft);
  overflow: hidden;
  background: var(--bg);
}

.diff-path {
  flex: 0 1 auto;
  min-width: 0;
  font-family: var(--mono);
  font-size: 12px;
  font-weight: 500;
  letter-spacing: -0.1px;
  color: var(--ink);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.spacer {
  flex: 1;
  min-width: 0;
}

.diff-nav.off .dn-btn:disabled {
  opacity: 0.36;
  cursor: default;
}

.diff-nav.off .dn-btn:disabled:hover {
  background: transparent;
  color: var(--ink-3);
}
</style>
