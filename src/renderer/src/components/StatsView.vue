<script setup lang="ts">
import { computed } from 'vue'
import { state, closeStatsModal } from '../store'
import { avatarInitial, avatarStyle } from '../avatar'
import Icon from './Icon.vue'
import type { HeatDay } from '@shared/types'

const heatWeeks = computed<HeatDay[][]>(() => {
  const days = state.stats?.heatmap ?? []
  const out: HeatDay[][] = []
  for (let i = 0; i < days.length; i += 7) out.push(days.slice(i, i + 7))
  return out
})

const heatTotal = computed(() =>
  (state.stats?.heatmap ?? []).reduce((sum, d) => sum + Math.max(0, d.count), 0)
)

const legend = ['#eef0f3', '#d6e6fb', '#aecdf7', '#7aadee', '#3b86e6']
const weekDays = ['一', '二', '三', '四', '五', '六', '日']

function heatColor(n: number): string {
  if (n <= 0) return legend[0]
  if (n === 1) return legend[1]
  if (n <= 3) return legend[2]
  if (n <= 6) return legend[3]
  return legend[4]
}

const contributors = computed(() =>
  [...(state.stats?.contributors ?? [])].sort((a, b) => b.commits - a.commits)
)
const topContributors = computed(() => contributors.value.slice(0, 5))
const restContributors = computed(() => Math.max(0, contributors.value.length - 5))
const maxCommits = computed(() => Math.max(1, ...contributors.value.map((c) => c.commits)))

function contribWidth(commits: number): string {
  return Math.max(8, Math.round((commits / maxCommits.value) * 100)) + '%'
}

function fmt(n: number): string {
  return n.toLocaleString('en-US')
}

function signed(n: number): string {
  return (n > 0 ? '+' : '') + n.toLocaleString('en-US')
}
</script>

<template>
  <div v-if="state.statsOpen" class="overlay stats-overlay" @mousedown.self="closeStatsModal">
    <div class="dialog stats-dialog" role="dialog" aria-modal="true" aria-label="仓库统计">
      <header class="st-head">
        <span class="st-title">仓库统计</span>
        <span v-if="state.status" class="st-repo">{{ state.status.name }}</span>
        <span v-if="state.statsLoading && state.stats" class="st-updating"><span class="spinner"></span>更新中</span>
        <button class="icon-btn sm st-close" title="关闭" aria-label="关闭" @click="closeStatsModal">
          <Icon name="x" :size="14" :stroke="1.9" />
        </button>
      </header>

      <div v-if="state.statsLoading && !state.stats" class="st-state">
        <span class="spinner"></span>
        <span class="st-state-sub">正在统计提交记录…</span>
      </div>

      <div v-else-if="state.statsError" class="st-state">
        <span class="st-orb warn"><Icon name="x" :size="18" :stroke="1.8" /></span>
        <span class="st-state-title">{{ state.statsError }}</span>
      </div>

      <div v-else-if="!state.stats || !state.stats.overview.commits" class="st-state">
        <span class="st-orb"><Icon name="trend" :size="18" :stroke="1.8" /></span>
        <span class="st-state-title">还没有可统计的提交</span>
        <span class="st-state-sub">完成第一次提交后，这里会显示仓库的活跃度与贡献者</span>
      </div>

      <div v-else class="st-body">
        <section class="st-summary">
          <div class="st-metric">
            <span class="st-m-label">提交</span>
            <span class="st-m-val">{{ fmt(state.stats.overview.commits) }}</span>
          </div>
          <div class="st-metric">
            <span class="st-m-label">贡献者</span>
            <span class="st-m-val">{{ fmt(state.stats.overview.contributors) }}</span>
          </div>
          <div class="st-metric">
            <span class="st-m-label">净增行数</span>
            <span class="st-m-val" :class="{ add: state.stats.overview.netLines > 0, del: state.stats.overview.netLines < 0 }">
              {{ signed(state.stats.overview.netLines) }}
            </span>
          </div>
          <div class="st-metric">
            <span class="st-m-label">跟踪文件</span>
            <span class="st-m-val">{{ fmt(state.stats.overview.files) }}</span>
          </div>
        </section>

        <section class="st-sec">
          <div class="st-sec-head">
            <span class="st-sec-title">提交活跃度</span>
            <span class="st-sec-sub">近 {{ heatWeeks.length }} 周 · {{ fmt(heatTotal) }} 次</span>
          </div>
          <div class="heat-wrap">
            <div class="heat-days" aria-hidden="true">
              <span v-for="d in weekDays" :key="d">{{ d }}</span>
            </div>
            <div class="heat-grid">
              <div v-for="(week, wi) in heatWeeks" :key="wi" class="heat-col">
                <span
                  v-for="d in week"
                  :key="d.date"
                  class="heat-cell"
                  :class="{ future: d.count < 0 }"
                  :style="d.count < 0 ? undefined : { background: heatColor(d.count) }"
                  :title="d.count >= 0 ? `${d.date} · ${d.count} 次提交` : undefined"
                ></span>
              </div>
            </div>
          </div>
          <div class="heat-legend">
            <span>少</span>
            <i v-for="c in legend" :key="c" :style="{ background: c }"></i>
            <span>多</span>
          </div>
        </section>

        <section class="st-sec">
          <div class="st-sec-head">
            <span class="st-sec-title">贡献者</span>
            <span class="st-sec-sub">{{ state.stats.overview.contributors }} 人</span>
          </div>
          <div class="st-contrib-list">
            <div v-for="c in topContributors" :key="c.name" class="st-contrib-row">
              <span class="st-avatar" :style="avatarStyle(c.name)">{{ avatarInitial(c.name) }}</span>
              <span class="st-c-name">{{ c.name }}</span>
              <span class="st-c-bar"><i :style="{ width: contribWidth(c.commits) }"></i></span>
              <span class="st-c-count">{{ c.commits }} 次</span>
            </div>
            <div v-if="restContributors" class="st-more">另有 {{ restContributors }} 位贡献者</div>
          </div>
        </section>
      </div>
    </div>
  </div>
</template>

<style scoped>
.stats-overlay {
  z-index: 125;
}

.stats-dialog {
  width: 580px;
  max-height: calc(100vh - 48px);
  display: flex;
  flex-direction: column;
  border-radius: 14px;
}

.st-head {
  height: 50px;
  flex: none;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 10px 0 20px;
  border-bottom: 1px solid var(--line-soft);
}

.st-title {
  font-size: 14px;
  font-weight: 600;
  letter-spacing: -0.1px;
  color: var(--ink);
}

.st-repo {
  font-size: 12px;
  color: var(--ink-3);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.st-updating {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11.5px;
  color: var(--ink-3);
}

.st-close {
  margin-left: auto;
}

.st-updating + .st-close {
  margin-left: 4px;
}

.st-body {
  padding: 18px 20px 20px;
  display: flex;
  flex-direction: column;
  gap: 20px;
  overflow-y: auto;
}

.st-summary {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  border: 1px solid var(--line-soft);
  border-radius: 10px;
  padding: 12px 0;
}

.st-metric {
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding: 0 14px;
  min-width: 0;
}

.st-metric + .st-metric {
  border-left: 1px solid var(--line-soft);
}

.st-m-label {
  font-size: 11.5px;
  color: var(--ink-3);
}

.st-m-val {
  font-size: 20px;
  font-weight: 600;
  line-height: 1.2;
  color: var(--ink);
  font-variant-numeric: tabular-nums;
  letter-spacing: -0.2px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.st-m-val.add {
  color: var(--green);
}

.st-m-val.del {
  color: #c9362f;
}

.st-sec {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.st-sec-head {
  display: flex;
  align-items: baseline;
  gap: 8px;
}

.st-sec-title {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--ink);
}

.st-sec-sub {
  font-size: 11.5px;
  color: var(--ink-3);
}

.heat-wrap {
  display: flex;
  gap: 6px;
}

.heat-days {
  display: grid;
  grid-template-rows: repeat(7, 1fr);
  gap: 3px;
  width: 12px;
  flex: none;
  font-size: 10.5px;
  line-height: 1;
  color: var(--ink-4);
  text-align: right;
}

.heat-days span {
  display: flex;
  align-items: center;
  justify-content: flex-end;
}

.heat-grid {
  flex: 1;
  min-width: 0;
  display: grid;
  grid-auto-flow: column;
  grid-auto-columns: minmax(0, 1fr);
  gap: 3px;
}

.heat-col {
  display: grid;
  grid-template-rows: repeat(7, 1fr);
  gap: 3px;
}

.heat-cell {
  width: 100%;
  aspect-ratio: 1 / 1;
  border-radius: 2.5px;
  background: #eef0f3;
}

.heat-cell.future {
  background: transparent;
}

.heat-legend {
  align-self: flex-end;
  display: inline-flex;
  align-items: center;
  gap: 3px;
  font-size: 10.5px;
  color: var(--ink-3);
}

.heat-legend i {
  width: 9px;
  height: 9px;
  border-radius: 2px;
}

.heat-legend span:first-child {
  margin-right: 3px;
}

.heat-legend span:last-child {
  margin-left: 3px;
}

.st-contrib-list {
  display: flex;
  flex-direction: column;
  gap: 9px;
}

.st-contrib-row {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.st-avatar {
  width: 20px;
  height: 20px;
  flex: none;
  border-radius: 50%;
  display: inline-grid;
  place-items: center;
  font-size: 10px;
  font-weight: 600;
  line-height: 1;
}

.st-c-name {
  width: 132px;
  flex: none;
  font-size: 12.5px;
  color: var(--ink);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.st-c-bar {
  flex: 1;
  min-width: 0;
  height: 4px;
  border-radius: 999px;
  background: rgba(0, 0, 0, 0.05);
  overflow: hidden;
}

.st-c-bar i {
  display: block;
  height: 100%;
  border-radius: 999px;
  background: rgba(var(--blue-rgb), 0.42);
}

.st-c-count {
  width: 48px;
  flex: none;
  text-align: right;
  font-size: 11.5px;
  color: var(--ink-3);
  font-variant-numeric: tabular-nums;
}

.st-more {
  padding-left: 28px;
  font-size: 11.5px;
  color: var(--ink-4);
}

.st-state {
  min-height: 190px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 28px 24px 36px;
  text-align: center;
}

.st-state-sub {
  font-size: 12px;
  line-height: 1.6;
  color: var(--ink-3);
  max-width: 280px;
}

.st-state-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--ink);
}

.st-orb {
  width: 42px;
  height: 42px;
  border-radius: 50%;
  display: inline-grid;
  place-items: center;
  background: rgba(0, 0, 0, 0.045);
  color: var(--ink-3);
  margin-bottom: 2px;
}

.st-orb.warn {
  background: var(--red-tint);
  color: var(--red);
}
</style>