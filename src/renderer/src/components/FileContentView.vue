<script setup lang="ts">
import { computed } from 'vue'

const props = defineProps<{
  text: string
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
</script>

<template>
  <div class="fc-body">
    <div v-if="loading" class="fc-empty">
      <span class="spinner"></span><span>正在读取完整文件…</span>
    </div>
    <div v-else-if="binary" class="fc-empty">二进制文件，无法按文本查看</div>
    <div v-else-if="note" class="fc-empty">{{ note }}</div>
    <div v-else-if="!lines.length" class="fc-empty">空文件</div>
    <div v-else class="fc-scroll">
      <div class="fc-lines">
        <div v-for="(ln, i) in shown" :key="i" class="fc-row">
          <span class="fc-no">{{ i + 1 }}</span>
          <span class="fc-text">{{ ln }}</span>
        </div>
      </div>
      <div v-if="clipped" class="fc-clipped">文件超过 {{ MAX_LINES }} 行，仅显示前 {{ MAX_LINES }} 行</div>
    </div>
  </div>
</template>

<style scoped>
.fc-body {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background: #fff;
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

.fc-lines {
  min-width: max-content;
}

.fc-row {
  display: flex;
  align-items: flex-start;
  min-height: 22px;
  line-height: 22px;
}

.fc-row:hover {
  background: rgba(0, 0, 0, 0.03);
}

.fc-no {
  flex: none;
  width: 52px;
  padding-right: 12px;
  text-align: right;
  font-family: var(--mono);
  font-size: 11px;
  color: var(--ink-4);
  user-select: none;
  font-variant-numeric: tabular-nums;
}

.fc-text {
  flex: 1;
  min-width: 0;
  padding-right: 16px;
  font-family: var(--mono);
  font-size: 12px;
  line-height: 22px;
  color: var(--ink);
  white-space: pre;
  user-select: text;
  tab-size: 2;
}

.fc-clipped {
  padding: 10px 16px 0;
  font-size: 11.5px;
  color: var(--ink-3);
}
</style>