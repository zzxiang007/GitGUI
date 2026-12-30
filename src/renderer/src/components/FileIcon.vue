<script setup lang="ts">
import { computed } from 'vue'
import {
  DEFAULT_FILE_ICON,
  FILE_ICON_EXTS,
  FILE_ICON_NAMES,
  FILE_ICON_PREFIXES
} from '../fileIcons.generated'

const props = withDefaults(defineProps<{ name: string; size?: number }>(), { size: 18 })

function iconIdFor(rawName: string): string {
  const name = rawName.toLowerCase()
  const exact = FILE_ICON_NAMES[name]
  if (exact) return exact

  for (const [prefix, id] of FILE_ICON_PREFIXES) {
    if (name.startsWith(prefix)) return id
  }

  const parts = name.split('.')
  for (let i = 1; i < parts.length; i++) {
    const ext = parts.slice(i).join('.')
    const hit = FILE_ICON_EXTS[ext]
    if (hit) return hit
  }

  if (name.startsWith('.')) {
    const hit = FILE_ICON_NAMES['.' + parts[1]]
    if (hit) return hit
  }
  return DEFAULT_FILE_ICON
}

const src = computed(() => `./file-icons/${iconIdFor(props.name)}.svg`)
</script>

<template>
  <img
    class="file-icon"
    :src="src"
    :width="size"
    :height="size"
    alt=""
    draggable="false"
    decoding="async"
  />
</template>

<style scoped>
.file-icon {
  flex: none;
  display: block;
  object-fit: contain;
  user-select: none;
}
</style>