import type { ConflictBlock, ConflictFile } from '@shared/types'
import { smartMergeBlock } from '@shared/smartMerge'

export interface ConflictSuggestion {
  choice: 'local' | 'remote' | 'smart'
  reason: string
  /** 无歧义：只有一边改了、两边相同，或两边改动互不重叠可安全合并，可在打开时直接选中 */
  auto: boolean
}

function linesContain(hay: string, needle: string): boolean {
  const need = new Map<string, number>()
  for (const ln of needle.split('\n')) need.set(ln, (need.get(ln) ?? 0) + 1)
  for (const ln of hay.split('\n')) {
    const c = need.get(ln)
    if (c) {
      if (c === 1) need.delete(ln)
      else need.set(ln, c - 1)
    }
  }
  return need.size === 0
}

/** 保守的合并建议：只在能确定「哪边不丢内容」或「只有一边改动」时给出，否则不下结论 */
export function suggestConflict(f: ConflictFile, b: ConflictBlock): ConflictSuggestion | null {
  if (f.binary || b.localMissing || b.remoteMissing) return null
  if (b.local === b.remote) return { choice: 'local', reason: '两边内容完全相同', auto: true }
  if (b.base !== undefined) {
    if (b.local === b.base) return { choice: 'remote', reason: '本地未改动，采用远端改动', auto: true }
    if (b.remote === b.base) return { choice: 'local', reason: '远端未改动，采用本地改动', auto: true }
    const merged = smartMergeBlock(b.base, b.local, b.remote)
    if (merged !== null) {
      if (merged === b.local) return { choice: 'local', reason: '本地已包含远端全部改动，用本地不会丢内容', auto: true }
      if (merged === b.remote) return { choice: 'remote', reason: '远端已包含本地全部改动，用远端不会丢内容', auto: true }
      return { choice: 'smart', reason: '两边改动了不同行，已合并双方修改', auto: true }
    }
  }
  if (!b.local) return { choice: 'remote', reason: '本地为空，远端有内容', auto: false }
  if (!b.remote) return { choice: 'local', reason: '远端为空，本地有内容', auto: false }
  if (linesContain(b.remote, b.local)) return { choice: 'remote', reason: '远端包含本地全部内容，选它不会丢改动', auto: false }
  if (linesContain(b.local, b.remote)) return { choice: 'local', reason: '本地包含远端全部内容，选它不会丢改动', auto: false }
  return null
}