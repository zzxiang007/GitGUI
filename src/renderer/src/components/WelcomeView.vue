<script setup lang="ts">
import { state, openRepoDialog, openPath, relativeTime, removeRecent } from '../store'
import Icon from './Icon.vue'
</script>

<template>
  <div class="welcome">
    <div class="w-left">
      <div class="w-left-inner">
        <div class="w-brand">
          <span class="w-mark"><Icon name="branch" :size="30" :stroke="1.9" /></span>
          <span class="w-word">gitGUI</span>
        </div>
        <div class="w-actions">
          <button class="w-action" @click="openRepoDialog">
            <Icon name="folder" :size="17" class="w-ico" />
            <span>打开仓库</span>
            <kbd>Ctrl+O</kbd>
          </button>
          <button class="w-action" @click="state.cloneModal = true">
            <Icon name="download" :size="17" class="w-ico" />
            <span>克隆仓库</span>
            <kbd>Ctrl+Shift+O</kbd>
          </button>
        </div>
      </div>
    </div>
    <div class="w-right">
      <div class="w-right-inner">
        <div class="w-recent-head">
          <span class="w-recent-title">最近仓库</span>
          <span v-if="state.recent.length" class="w-recent-count">{{ state.recent.length }}</span>
        </div>
        <div v-if="state.recent.length" class="w-recent-card">
          <div
            v-for="r in state.recent"
            :key="r.path"
            class="w-recent"
            role="button"
            tabindex="0"
            :title="r.path"
            @click="openPath(r.path)"
            @keydown.enter="openPath(r.path)"
          >
            <span class="w-recent-ico"><Icon name="folder" :size="17" /></span>
            <span class="w-recent-main">
              <span class="w-recent-name">{{ r.name }}</span>
              <span class="w-recent-path">{{ r.path }}</span>
            </span>
            <span class="w-recent-time">{{ relativeTime(r.lastOpened) }}</span>
            <button
              class="w-recent-x"
              title="从最近仓库移除"
              aria-label="从最近仓库移除"
              @click.stop="removeRecent(r.path)"
              @keydown.enter.stop
            >
              <Icon name="x" :size="12" :stroke="2.2" />
            </button>
          </div>
        </div>
        <div v-else class="w-recent-empty">打开过的仓库会出现在这里</div>
      </div>
    </div>
  </div>
</template>