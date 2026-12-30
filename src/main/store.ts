import { app } from 'electron'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import type { RecentRepo } from '@shared/types'

function file(): string {
  return join(app.getPath('userData'), 'recent.json')
}

export function loadRecent(): RecentRepo[] {
  try {
    const j = JSON.parse(readFileSync(file(), 'utf8'))
    if (!Array.isArray(j)) return []
    return j.filter((x: any) => x && typeof x.path === 'string' && typeof x.name === 'string')
  } catch {
    return []
  }
}

export function addRecent(repoPath: string, name?: string): RecentRepo[] {
  const list = loadRecent().filter((r) => r.path.toLowerCase() !== repoPath.toLowerCase())
  list.unshift({ path: repoPath, name: name || basename(repoPath), lastOpened: Date.now() })
  const next = list.slice(0, 8)
  try {
    mkdirSync(dirname(file()), { recursive: true })
    writeFileSync(file(), JSON.stringify(next, null, 2), 'utf8')
  } catch {
    // ignore persistence errors
  }
  return next
}

export function removeRecent(repoPath: string): RecentRepo[] {
  const next = loadRecent().filter((r) => r.path.toLowerCase() !== repoPath.toLowerCase())
  try {
    writeFileSync(file(), JSON.stringify(next, null, 2), 'utf8')
  } catch {
    // ignore persistence errors
  }
  return next
}