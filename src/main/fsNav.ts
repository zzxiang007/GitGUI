import { promises as fs } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, normalize } from 'node:path'
import type { DirInfo, DirItem } from '@shared/types'

const MAX_REPO_PROBES = 400
const PROBE_BATCH = 48

async function markRepos(dirs: DirItem[]): Promise<void> {
  const limit = Math.min(dirs.length, MAX_REPO_PROBES)
  for (let i = 0; i < limit; i += PROBE_BATCH) {
    await Promise.all(
      dirs.slice(i, Math.min(i + PROBE_BATCH, limit)).map(async (d) => {
        try {
          await fs.access(join(d.path, '.git'))
          d.isRepo = true
        } catch {
          // not a repository
        }
      })
    )
  }
}

export async function listDir(raw: string): Promise<DirInfo> {
  const p = raw ? normalize(raw) : homedir()
  const entries = await fs.readdir(p, { withFileTypes: true })
  const dirs: DirItem[] = []
  for (const e of entries) {
    if (!e.isDirectory()) continue
    if (e.name.startsWith('.') || e.name === '$RECYCLE.BIN' || e.name === 'System Volume Information') continue
    dirs.push({ name: e.name, path: join(p, e.name), isRepo: false })
  }
  dirs.sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN', { numeric: true, sensitivity: 'base' }))
  await markRepos(dirs)
  const parentPath = dirname(p)
  return {
    path: p,
    parent: parentPath === p ? null : parentPath,
    name: basename(p) || p,
    home: homedir(),
    isRepo: entries.some((e) => e.name === '.git'),
    dirs
  }
}

export async function listDrives(): Promise<DirItem[]> {
  if (process.platform !== 'win32') return [{ name: '/', path: '/', isRepo: false }]
  const out: DirItem[] = []
  await Promise.all(
    'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('').map(async (l) => {
      const p = `${l}:\\`
      try {
        await fs.access(p)
        out.push({ name: `${l}:`, path: p, isRepo: false })
      } catch {
        // drive not present
      }
    })
  )
  out.sort((a, b) => a.name.localeCompare(b.name))
  return out
}