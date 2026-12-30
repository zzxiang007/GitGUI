<script setup lang="ts">
import { computed } from 'vue'

const props = withDefaults(defineProps<{ name: string; size?: number }>(), { size: 18 })

type Kind = 'ts' | 'vue' | 'js' | 'json' | 'css' | 'html' | 'md' | 'code' | 'img' | 'conf' | 'plain'

function extOf(name: string): string {
  const base = name.split('/').pop() || name
  const i = base.lastIndexOf('.')
  return i > 0 ? base.slice(i + 1).toLowerCase() : ''
}

const kind = computed<Kind>(() => {
  const e = extOf(props.name)
  if (e === 'ts' || e === 'tsx') return 'ts'
  if (e === 'vue') return 'vue'
  if (e === 'js' || e === 'jsx' || e === 'mjs' || e === 'cjs') return 'js'
  if (e === 'json' || e === 'jsonc') return 'json'
  if (e === 'css' || e === 'scss' || e === 'less' || e === 'styl') return 'css'
  if (e === 'html' || e === 'htm' || e === 'xml' || e === 'svg') return 'html'
  if (e === 'md' || e === 'mdx' || e === 'txt') return 'md'
  if (['py', 'rb', 'go', 'rs', 'java', 'kt', 'c', 'cpp', 'h', 'cs', 'php'].includes(e)) return 'code'
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'ico', 'bmp'].includes(e)) return 'img'
  if (['yml', 'yaml', 'toml', 'ini', 'env', 'conf'].includes(e)) return 'conf'
  return 'plain'
})
</script>

<template>
  <svg
    class="file-doc"
    :class="kind"
    :width="size"
    :height="size"
    viewBox="0 0 24 24"
    aria-hidden="true"
  >
    <path class="body" d="M6.6 2.5h7.1v4.1a1 1 0 0 0 1 1h3.7V19.5a2 2 0 0 1-2 2H6.6a2 2 0 0 1-2-2V4.5a2 2 0 0 1 2-2Z" />
    <path class="fold" d="M13.7 2.5l4 5.1h-3.1a.9.9 0 0 1-.9-.9V2.5Z" />
    <path class="line" d="M8.4 12.4h7.2" />
    <path class="line short" d="M8.4 15.7h4.6" />
  </svg>
</template>

<style scoped>
/* macOS 文稿风格图标：彩色折角小纸片 */
.file-doc {
  flex: none;
  color: #8e8e93;
  display: block;
}

.file-doc .body {
  fill: color-mix(in srgb, currentColor 12%, white);
  stroke: currentColor;
  stroke-width: 1.2;
  stroke-linejoin: round;
}

.file-doc .fold {
  fill: color-mix(in srgb, currentColor 28%, white);
  stroke: currentColor;
  stroke-width: 1.2;
  stroke-linejoin: round;
}

.file-doc .line {
  stroke: currentColor;
  stroke-width: 1.5;
  stroke-linecap: round;
  opacity: 0.62;
}

.file-doc.ts {
  color: #3376c2;
}

.file-doc.vue {
  color: #2f9e6d;
}

.file-doc.js {
  color: #b08000;
}

.file-doc.json {
  color: #b25000;
}

.file-doc.css {
  color: #5856d6;
}

.file-doc.html {
  color: #d04a21;
}

.file-doc.md {
  color: #0071e3;
}

.file-doc.code {
  color: #0a84a8;
}

.file-doc.img {
  color: #af52de;
}

.file-doc.conf {
  color: #6e6e73;
}

.file-doc.plain {
  color: #8e8e93;
}
</style>