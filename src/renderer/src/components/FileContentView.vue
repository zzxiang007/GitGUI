<script setup lang="ts">
import { computed } from 'vue'
import { highlightCode } from '../syntax'

const props = defineProps<{
  text: string
  path?: string
  note?: string
  loading?: boolean
  binary?: boolean
}>()

const MAX_LINES = 5000

const lines = computed(() => {
  if (!props.text) return []
  const arr = props.text.split(/\r?\n/)
  if (arr.length && arr[arr.length - 1] === '') arr.pop()
  return arr
})

const clipped = computed(() => lines.value.length > MAX_LINES)
const shown = computed(() => lines.value.slice(0, MAX_LINES))

const highlighted = computed(() => highlightCode(shown.value.join('\n'), props.path))
</script>

<template>
  <div class="fc-body">
    <div v-if="loading" class="fc-empty">
      <span class="spinner"></span><span>正在读取完整文件</span>
    </div>
    <div v-else-if="binary" class="fc-empty">二进制文件，无法按文本查看</div>
    <div v-else-if="note" class="fc-empty">{{ note }}</div>
    <div v-else-if="!lines.length" class="fc-empty">空文件</div>
    <div v-else class="fc-scroll">
      <div class="fc-view">
        <div class="fc-gutter" aria-hidden="true">
          <span v-for="n in shown.length" :key="n">{{ n }}</span>
        </div>
        <pre class="fc-code"><code class="hljs" v-html="highlighted.html"></code></pre>
      </div>
      <div v-if="clipped" class="fc-clipped">文件超过 {{ MAX_LINES }} 行，仅显示前 {{ MAX_LINES }} 行</div>
      <div v-else-if="highlighted.skipped" class="fc-clipped">文件较大，未启用语法高亮</div>
    </div>
  </div>
</template>

<style scoped>
.fc-body {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background: var(--bg);
  overflow: hidden;
}

.fc-empty {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  font-size: 12.5px;
  color: var(--ink-3);
}

.fc-scroll {
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding: 8px 0 14px;
}

.fc-view {
  display: flex;
  align-items: flex-start;
  width: max-content;
  min-width: 100%;
}

.fc-gutter {
  position: sticky;
  left: 0;
  z-index: 1;
  flex: none;
  align-self: stretch;
  width: 52px;
  padding-right: 12px;
  box-sizing: border-box;
  text-align: right;
  font-family: var(--mono);
  font-size: 11px;
  line-height: 22px;
  color: var(--ink-4);
  background: var(--bg);
  user-select: none;
  font-variant-numeric: tabular-nums;
}

.fc-gutter span {
  display: block;
  height: 22px;
}

.fc-code {
  flex: 1;
  margin: 0;
  padding: 0 16px 0 0;
  font-family: var(--mono);
  font-size: 12px;
  line-height: 22px;
  color: var(--ink);
  white-space: pre;
  tab-size: 2;
  user-select: text;
}

.fc-code code {
  display: block;
  font: inherit;
  background: none;
  padding: 0;
}

.fc-code :deep(.hljs-comment),
.fc-code :deep(.hljs-quote) {
  color: var(--hl-comment);
  font-style: italic;
}

.fc-code :deep(.hljs-keyword),
.fc-code :deep(.hljs-selector-tag),
.fc-code :deep(.hljs-subst),
.fc-code :deep(.hljs-literal),
.fc-code :deep(.hljs-doctag) {
  color: var(--hl-keyword);
}

.fc-code :deep(.hljs-string),
.fc-code :deep(.hljs-regexp),
.fc-code :deep(.hljs-template-tag),
.fc-code :deep(.hljs-template-variable) {
  color: var(--hl-string);
}

.fc-code :deep(.hljs-number) {
  color: var(--hl-number);
}

.fc-code :deep(.hljs-title),
.fc-code :deep(.hljs-built_in),
.fc-code :deep(.hljs-type),
.fc-code :deep(.hljs-class .hljs-title) {
  color: var(--hl-title);
}

.fc-code :deep(.hljs-section) {
  color: var(--hl-section);
  font-weight: 600;
}

.fc-code :deep(.hljs-attr),
.fc-code :deep(.hljs-attribute),
.fc-code :deep(.hljs-property) {
  color: var(--hl-attr);
}

.fc-code :deep(.hljs-tag) {
  color: var(--hl-tag);
}

.fc-code :deep(.hljs-bullet),
.fc-code :deep(.hljs-symbol) {
  color: var(--hl-symbol);
}

.fc-code :deep(.hljs-code) {
  color: var(--hl-code);
}

.fc-code :deep(.hljs-link) {
  color: var(--hl-link);
  text-decoration: underline;
  text-underline-offset: 2px;
}

.fc-code :deep(.hljs-meta) {
  color: var(--hl-meta);
}

.fc-code :deep(.hljs-strong) {
  font-weight: 600;
}

.fc-code :deep(.hljs-emphasis) {
  font-style: italic;
}

.fc-code :deep(.hljs-addition) {
  color: var(--hl-addition);
}

.fc-code :deep(.hljs-deletion) {
  color: var(--hl-deletion);
}

.fc-code :deep(.hljs-variable),
.fc-code :deep(.hljs-params) {
  color: inherit;
}

.fc-clipped {
  padding: 10px 16px 0;
  font-size: 11.5px;
  color: var(--ink-3);
}
</style>