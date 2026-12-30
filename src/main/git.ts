import { spawn } from 'node:child_process'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, normalize, resolve, sep } from 'node:path'
import type {
  ActionResult,
  BlameData,
  BlameLine,
  BranchCompare,
  BranchInfo,
  CommitDetail,
  CommitFile,
  CommitRef,
  CommitSummary,
  CompareFile,
  ContributorStat,
  DiffResult,
  FileBranchDiff,
  FileEntry,
  FileStatus,
  HeatDay,
  LastCommitInfo,
  OpenResult,
  PendingState,
  RemoteBranchInfo,
  RepoStatus,
  StashEntry,
  StatsData,
  TagInfo,
  TypeStat,
  WeekStat
} from '@shared/types'

export interface GitResult {
  code: number
  stdout: string
  stderr: string
}

const KNOWN_TYPES = ['feat', 'fix', 'docs', 'style', 'refactor', 'perf', 'test', 'build', 'ci', 'chore', 'revert']
const MAX_PREVIEW_BYTES = 24 * 1024 * 1024
/** 只读 Git 调用统一关闭可选索引锁，避免 status/diff 回写 index 造成额外 IO */
const GIT_ENV = { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' }

export function runGit(
  cwd: string,
  args: string[],
  opts: { input?: string; timeout?: number; literal?: boolean } = {}
): Promise<GitResult> {
  return new Promise((resolve) => {
    const fullArgs = ['-c', 'core.quotepath=false', ...(opts.literal ? ['--literal-pathspecs'] : []), ...args]
    const child = spawn('git', fullArgs, {
      cwd,
      windowsHide: true,
      env: GIT_ENV
    })
    let stdout = ''
    let stderr = ''
    let settled = false
    const timer = opts.timeout
      ? setTimeout(() => {
          if (!settled) child.kill()
        }, opts.timeout)
      : null
    const finish = (r: GitResult) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      resolve(r)
    }
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (d: string) => {
      stdout += d
    })
    child.stderr.on('data', (d: string) => {
      stderr += d
    })
    child.on('error', (err) => finish({ code: -1, stdout, stderr: err.message }))
    child.on('close', (code) => finish({ code: code ?? -1, stdout, stderr }))
    if (opts.input !== undefined) child.stdin.write(opts.input)
    child.stdin.end()
  })
}

interface GitBufferResult {
  code: number
  stdout: Buffer
  stderr: string
}

function runGitBuffer(
  cwd: string,
  args: string[],
  opts: { timeout?: number; maxBytes?: number } = {}
): Promise<GitBufferResult> {
  return new Promise((resolvePromise) => {
    const maxBytes = opts.maxBytes ?? MAX_PREVIEW_BYTES
    const child = spawn('git', ['-c', 'core.quotepath=false', ...args], {
      cwd,
      windowsHide: true,
      env: GIT_ENV
    })
    const chunks: Buffer[] = []
    let size = 0
    let stderr = ''
    let settled = false
    let overflow = false
    let timer: NodeJS.Timeout | null = null
    const finish = (code: number): void => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      resolvePromise({ code: overflow ? -2 : code, stdout: Buffer.concat(chunks), stderr })
    }
    if (opts.timeout) {
      timer = setTimeout(() => {
        child.kill()
        finish(-1)
      }, opts.timeout)
    }
    child.stdout.on('data', (d: Buffer) => {
      if (overflow) return
      size += d.length
      if (size > maxBytes) {
        overflow = true
        child.kill()
        return
      }
      chunks.push(d)
    })
    child.stderr.on('data', (d) => {
      stderr += d.toString('utf8')
    })
    child.on('error', (err) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      resolvePromise({ code: -1, stdout: Buffer.alloc(0), stderr: err.message })
    })
    child.on('close', (code) => finish(code ?? -1))
    child.stdin.end()
  })
}

async function readGitBlob(repoPath: string, spec: string): Promise<Buffer | null> {
  const r = await runGitBuffer(repoPath, ['cat-file', 'blob', spec], { timeout: 15000, maxBytes: MAX_PREVIEW_BYTES })
  return r.code === 0 ? r.stdout : null
}

export async function readPreviewFile(
  repoPath: string,
  relPath: string,
  opts: { staged?: boolean; hash?: string } = {}
): Promise<Buffer | null> {
  if (opts.hash) {
    const direct = await readGitBlob(repoPath, `${opts.hash}:${relPath}`)
    if (direct) return direct
    return readGitBlob(repoPath, `${opts.hash}^:${relPath}`)
  }
  if (opts.staged) {
    const staged = await readGitBlob(repoPath, `:${relPath}`)
    if (staged) return staged
    return readGitBlob(repoPath, `HEAD:${relPath}`)
  }
  const root = resolve(repoPath)
  const full = resolve(root, relPath.replace(/\\/g, '/'))
  const prefix = root.endsWith(sep) ? root : root + sep
  if (full === root || full.startsWith(prefix)) {
    try {
      const st = await fs.stat(full)
      if (st.isFile()) {
        if (st.size > MAX_PREVIEW_BYTES) return null
        return await fs.readFile(full)
      }
    } catch {
      /* 工作区文件已删除时回退到 HEAD */
    }
  }
  return readGitBlob(repoPath, `HEAD:${relPath}`)
}

function errLine(r: GitResult, fallback = 'Git 命令执行失败'): string {
  const text = (r.stderr || r.stdout).trim()
  if (!text) return fallback
  return text
    .split(/\r?\n/)
    .filter((l) => l.trim() && !l.startsWith('hint:'))
    .slice(0, 3)
    .join('\n') || fallback
}

function toResult(r: GitResult): ActionResult {
  return r.code === 0 ? { ok: true } : { ok: false, error: errLine(r) }
}

function parseNumstat(out: string): Map<string, { a: number; d: number }> {
  const map = new Map<string, { a: number; d: number }>()
  const tokens = out.split('\0')
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i]
    if (!tok) continue
    const parts = tok.split('\t')
    if (parts.length < 3) continue
    let p = parts[2]
    if (p === '') {
      const oldP = tokens[i + 1]
      const newP = tokens[i + 2]
      i += 2
      p = newP ?? oldP ?? ''
    }
    const a = parts[0] === '-' ? 0 : parseInt(parts[0], 10) || 0
    const d = parts[1] === '-' ? 0 : parseInt(parts[1], 10) || 0
    if (p) map.set(p, { a, d })
  }
  return map
}

async function countLines(absPath: string): Promise<number> {
  try {
    const st = await fs.stat(absPath)
    if (!st.isFile() || st.size === 0 || st.size > 1_500_000) return 0
    const buf = await fs.readFile(absPath)
    if (buf.includes(0)) return 0
    let n = 0
    for (let i = 0; i < buf.length; i++) if (buf[i] === 10) n++
    if (buf[buf.length - 1] !== 10) n++
    return n
  } catch {
    return 0
  }
}

function normalizeStatus(c: string): FileStatus {
  switch (c) {
    case 'A':
    case 'D':
    case 'R':
    case 'C':
    case 'U':
      return c
    default:
      return 'M'
  }
}

export async function topLevel(rawPath: string): Promise<string> {
  const p = normalize(rawPath)
  const r = await runGit(p, ['rev-parse', '--show-toplevel'], { timeout: 10000 })
  if (r.code !== 0) throw new Error('不是 Git 仓库')
  return normalize(r.stdout.trim())
}

export async function getPendingState(repoPath: string): Promise<PendingState> {
  let dir = join(repoPath, '.git')
  try {
    const st = await fs.stat(dir)
    if (!st.isDirectory()) {
      const g = await runGit(repoPath, ['rev-parse', '--absolute-git-dir'], { timeout: 5000 })
      if (g.code !== 0) return ''
      dir = g.stdout.trim()
    }
  } catch {
    const g = await runGit(repoPath, ['rev-parse', '--absolute-git-dir'], { timeout: 5000 })
    if (g.code !== 0) return ''
    dir = g.stdout.trim()
  }
  if (!dir) return ''
  for (const name of ['rebase-merge', 'rebase-apply']) {
    try {
      await fs.access(join(dir, name))
      return 'rebase'
    } catch {
      /* not present */
    }
  }
  for (const [file, state] of [
    ['MERGE_HEAD', 'merge'],
    ['REVERT_HEAD', 'revert'],
    ['CHERRY_PICK_HEAD', 'cherry-pick']
  ] as const) {
    try {
      await fs.access(join(dir, file))
      return state
    } catch {
      /* not present */
    }
  }
  return ''
}

export async function getStatus(repoPath: string): Promise<RepoStatus> {
  // 三路 Git 并行：status 决定条目，两个 numstat 直接同步并发，省去一轮进程启动等待
  const [r, pending, nsR, nuR] = await Promise.all([
    runGit(repoPath, ['status', '--porcelain=v2', '-z', '--branch', '--untracked-files=all'], { timeout: 20000 }),
    getPendingState(repoPath),
    runGit(repoPath, ['diff', '--cached', '--numstat', '-z', '--no-renames'], { timeout: 20000 }),
    runGit(repoPath, ['diff', '--numstat', '-z', '--no-renames'], { timeout: 20000 })
  ])
  if (r.code !== 0) throw new Error(errLine(r))
  const tokens = r.stdout.split('\0')
  let head = ''
  let branch = ''
  let detached = false
  let unborn = false
  let upstream: string | null = null
  let ahead = 0
  let behind = 0
  const staged: FileEntry[] = []
  const unstaged: FileEntry[] = []

  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]
    if (!t) continue
    if (t.startsWith('# branch.oid ')) {
      const oid = t.slice(13)
      if (oid === '(initial)') unborn = true
      else head = oid
      continue
    }
    if (t.startsWith('# branch.head ')) {
      const h = t.slice(14)
      if (h === '(detached)') detached = true
      else branch = h
      continue
    }
    if (t.startsWith('# branch.upstream ')) {
      upstream = t.slice(18)
      continue
    }
    if (t.startsWith('# branch.ab ')) {
      const m = t.match(/\+(\d+)\s+-(\d+)/)
      if (m) {
        ahead = parseInt(m[1], 10)
        behind = parseInt(m[2], 10)
      }
      continue
    }
    if (t.startsWith('1 ') || t.startsWith('2 ') || t.startsWith('u ')) {
      const type = t[0]
      const parts = t.split(' ')
      const xy = parts[1] ?? '..'
      let path = ''
      let oldPath: string | undefined
      if (type === '1') path = parts.slice(8).join(' ')
      else if (type === '2') {
        path = parts.slice(9).join(' ')
        oldPath = tokens[++i] ?? undefined
      } else path = parts.slice(10).join(' ')
      if (!path) continue
      if (type === 'u') {
        unstaged.push({ path, status: 'U', additions: 0, deletions: 0 })
        continue
      }
      const x = xy[0]
      const y = xy[1]
      if (x && x !== '.') staged.push({ path, oldPath, status: normalizeStatus(x), additions: 0, deletions: 0 })
      if (y && y !== '.') unstaged.push({ path, status: normalizeStatus(y), additions: 0, deletions: 0 })
      continue
    }
    if (t.startsWith('? ')) {
      unstaged.push({ path: t.slice(2), status: '?', additions: 0, deletions: 0 })
    }
  }

  if (detached) branch = head.slice(0, 7) || 'HEAD'

  const numStaged = nsR.code === 0 ? parseNumstat(nsR.stdout) : new Map<string, { a: number; d: number }>()
  const numUnstaged = nuR.code === 0 ? parseNumstat(nuR.stdout) : new Map<string, { a: number; d: number }>()
  for (const f of staged) {
    const n = numStaged.get(f.path)
    if (n) {
      f.additions = n.a
      f.deletions = n.d
    }
  }
  const untracked = unstaged.filter((f) => f.status === '?')
  for (let i = 0; i < untracked.length; i += 32) {
    await Promise.all(
      untracked.slice(i, i + 32).map(async (f) => {
        f.additions = await countLines(join(repoPath, f.path))
      })
    )
  }
  for (const f of unstaged) {
    const n = numUnstaged.get(f.path)
    if (n) {
      f.additions = n.a
      f.deletions = n.d
    }
  }

  return {
    path: repoPath,
    name: basename(repoPath),
    head,
    branch: branch || 'HEAD',
    detached,
    unborn,
    upstream,
    ahead,
    behind,
    pending,
    staged,
    unstaged
  }
}

async function newFileDiff(repoPath: string, filePath: string): Promise<DiffResult> {
  try {
    const full = join(repoPath, filePath)
    const st = await fs.stat(full)
    if (st.size > 1_500_000) return { text: '', binary: false, note: '文件过大，无法内联预览' }
    const buf = await fs.readFile(full)
    if (buf.includes(0)) return { text: '', binary: true }
    const raw = buf.toString('utf8')
    const allLines = raw.split(/\r?\n/)
    if (allLines.length && allLines[allLines.length - 1] === '') allLines.pop()
    const shown = allLines.slice(0, 4000).map((l) => (l.length > 800 ? l.slice(0, 800) + '…' : l))
    if (allLines.length > 4000) shown.push(`… 已截断，共 ${allLines.length} 行`)
    const header =
      `diff --git a/${filePath} b/${filePath}\nnew file mode 100644\n--- /dev/null\n+++ b/${filePath}\n` +
      `@@ -0,0 +1,${allLines.length} @@\n`
    return { text: header + shown.map((l) => '+' + l).join('\n'), binary: false }
  } catch (e: any) {
    throw new Error(e?.message || '读取文件失败')
  }
}

export async function diffFile(repoPath: string, filePath: string, staged: boolean, untracked = false): Promise<DiffResult> {
  if (!staged && untracked) return newFileDiff(repoPath, filePath)
  const args = staged
    ? ['diff', '--cached', '--no-color', '--no-ext-diff', '-U3', '--', filePath]
    : ['diff', '--no-color', '--no-ext-diff', '-U3', '--', filePath]
  const r = await runGit(repoPath, args, { timeout: 20000, literal: true })
  if (r.code !== 0) throw new Error(errLine(r))
  // 常规修改文件一次 diff 就够；输出为空时才确认是否为未入库的新文件，省掉每次都跑 ls-files
  if (!staged && !r.stdout) {
    const chk = await runGit(repoPath, ['ls-files', '--error-unmatch', '--', filePath], { timeout: 5000 })
    if (chk.code !== 0) return newFileDiff(repoPath, filePath)
    return { text: '', binary: false }
  }
  if (/^Binary files .* differ$/m.test(r.stdout)) return { text: '', binary: true }
  if (r.stdout.length > 6_000_000) return { text: '', binary: false, note: '差异过大，无法内联预览' }
  return { text: r.stdout, binary: false }
}

// ---------- 预取缓存：主进程在返回列表/状态时顺带把首屏要用的 diff、提交详情提前算好 ----------
const warmKeys = { diff: 24, detail: 32, detailDiff: 32 }

function warmMapSet<T>(map: Map<string, Promise<T | null>>, key: string, factory: () => Promise<T>, limit: number): void {
  if (map.has(key)) return
  while (map.size >= limit) {
    const oldest = map.keys().next().value
    if (oldest === undefined) break
    map.delete(oldest)
  }
  const p: Promise<T | null> = factory().catch(() => null)
  map.set(key, p)
}

async function takeWarm<T>(map: Map<string, Promise<T | null>>, key: string): Promise<T | null | undefined> {
  const warm = map.get(key)
  if (!warm) return undefined
  map.delete(key)
  const res = await warm
  return res ?? undefined
}

const warmDiffs = new Map<string, Promise<DiffResult | null>>()
const warmDetails = new Map<string, Promise<CommitDetail | null>>()
const warmDetailDiffs = new Map<string, Promise<DiffResult | null>>()

function diffWarmKey(repoPath: string, filePath: string, staged: boolean, untracked: boolean): string {
  return `${repoPath}\0${filePath}\0${staged ? '1' : '0'}${untracked ? '1' : '0'}`
}

function warmDiff(repoPath: string, filePath: string, staged: boolean, untracked: boolean): void {
  warmMapSet(warmDiffs, diffWarmKey(repoPath, filePath, staged, untracked), () => diffFile(repoPath, filePath, staged, untracked), warmKeys.diff)
}

export async function diffFileCached(repoPath: string, filePath: string, staged: boolean, untracked = false): Promise<DiffResult> {
  const hit = await takeWarm(warmDiffs, diffWarmKey(repoPath, filePath, staged, untracked))
  if (hit) return hit
  return diffFile(repoPath, filePath, staged, untracked)
}

function warmCommit(repoPath: string, hash: string): void {
  const key = `${repoPath}\0${hash}`
  if (warmDetails.has(key)) return
  const factory = (): Promise<CommitDetail> => commitDetail(repoPath, hash)
  warmMapSet(warmDetails, key, factory, warmKeys.detail)
  void warmDetails.get(key)!.then((d) => {
    const first = d?.files[0]?.path
    if (!first) return
    warmMapSet(
      warmDetailDiffs,
      `${repoPath}\0${hash}\0${first}`,
      () => commitFileDiff(repoPath, hash, first),
      warmKeys.detailDiff
    )
  })
}

export async function commitDetailCached(repoPath: string, hash: string): Promise<CommitDetail> {
  const hit = await takeWarm(warmDetails, `${repoPath}\0${hash}`)
  if (hit) return hit
  return commitDetail(repoPath, hash)
}

export async function commitFileDiffCached(repoPath: string, hash: string, filePath: string): Promise<DiffResult> {
  const hit = await takeWarm(warmDetailDiffs, `${repoPath}\0${hash}\0${filePath}`)
  if (hit) return hit
  return commitFileDiff(repoPath, hash, filePath)
}

export async function stageFiles(repoPath: string, paths: string[]): Promise<void> {
  if (!paths.length) return
  const r = await runGit(repoPath, ['add', '--pathspec-from-file=-', '--pathspec-file-nul'], {
    input: paths.join('\0'),
    timeout: 60000,
    literal: true
  })
  if (r.code !== 0) throw new Error(errLine(r))
}

export async function unstageFiles(repoPath: string, paths: string[]): Promise<void> {
  if (!paths.length) return
  const input = paths.join('\0')
  let r = await runGit(repoPath, ['restore', '--staged', '--pathspec-from-file=-', '--pathspec-file-nul'], {
    input,
    timeout: 60000,
    literal: true
  })
  if (r.code !== 0) {
    r = await runGit(repoPath, ['rm', '--cached', '-r', '--pathspec-from-file=-', '--pathspec-file-nul'], {
      input,
      timeout: 60000,
      literal: true
    })
  }
  if (r.code !== 0) throw new Error(errLine(r))
}

export async function discardFiles(repoPath: string, paths: string[]): Promise<void> {
  const st = await getStatus(repoPath)
  const untracked = new Set(st.unstaged.filter((f) => f.status === '?').map((f) => f.path))
  const tracked: string[] = []
  for (const p of paths) {
    if (untracked.has(p)) await fs.rm(join(repoPath, p), { force: true })
    else tracked.push(p)
  }
  if (tracked.length) {
    const r = await runGit(repoPath, ['restore', '--pathspec-from-file=-', '--pathspec-file-nul'], {
      input: tracked.join('\0'),
      timeout: 30000,
      literal: true
    })
    if (r.code !== 0) throw new Error(errLine(r))
  }
}

export async function commitChanges(repoPath: string, title: string, desc: string): Promise<ActionResult> {
  const t = title.trim()
  if (!t) return { ok: false, error: '提交说明不能为空' }
  let msg = t
  if (desc.trim()) msg += '\n\n' + desc.trim()
  const r = await runGit(repoPath, ['commit', '-F', '-'], { input: msg, timeout: 30000 })
  if (r.code !== 0) return { ok: false, error: errLine(r) }
  return { ok: true }
}

export async function amendCommit(repoPath: string, title: string, desc: string): Promise<ActionResult> {
  if (!(await revParseOk(repoPath, 'HEAD'))) return { ok: false, error: '还没有可修正的提交' }
  const t = title.trim()
  if (!t) return { ok: false, error: '提交说明不能为空' }
  let msg = t
  if (desc.trim()) msg += '\n\n' + desc.trim()
  const r = await runGit(repoPath, ['commit', '--amend', '-F', '-'], { input: msg, timeout: 30000 })
  if (r.code !== 0) return { ok: false, error: errLine(r) }
  return { ok: true }
}

async function revParseOk(repoPath: string, ref: string): Promise<boolean> {
  const r = await runGit(repoPath, ['rev-parse', '-q', '--verify', ref], { timeout: 5000 })
  return r.code === 0
}

export async function lastCommitMessage(repoPath: string): Promise<LastCommitInfo | null> {
  if (!(await revParseOk(repoPath, 'HEAD'))) return null
  const r = await runGit(repoPath, ['log', '-1', '--format=%s%x1f%b'], { timeout: 10000 })
  if (r.code !== 0) return null
  const [subject = '', body = ''] = r.stdout.replace(/\r?\n$/, '').split('\x1f')
  return { subject, body: body.trim() }
}

export async function undoLastCommit(repoPath: string): Promise<ActionResult> {
  if (!(await revParseOk(repoPath, 'HEAD'))) return { ok: false, error: '还没有可撤销的提交' }
  if (await revParseOk(repoPath, 'HEAD~1')) {
    return toResult(await runGit(repoPath, ['reset', '--soft', 'HEAD~1'], { timeout: 30000 }))
  }
  const r = await runGit(repoPath, ['update-ref', '-d', 'HEAD'], { timeout: 10000 })
  if (r.code !== 0) return { ok: false, error: errLine(r) }
  return { ok: true }
}

export async function resetTo(repoPath: string, hash: string, mode: 'soft' | 'mixed' | 'hard'): Promise<ActionResult> {
  if (!hash || !(await revParseOk(repoPath, hash))) return { ok: false, error: '提交不存在' }
  if (!['soft', 'mixed', 'hard'].includes(mode)) return { ok: false, error: '不支持的回退方式' }
  return toResult(await runGit(repoPath, ['reset', `--${mode}`, hash], { timeout: 60000 }))
}

export async function discardAllChanges(repoPath: string): Promise<ActionResult> {
  const r = await runGit(repoPath, ['reset', '--hard', 'HEAD'], { timeout: 30000 })
  if (r.code !== 0) return { ok: false, error: errLine(r) }
  const c = await runGit(repoPath, ['clean', '-fd'], { timeout: 30000 })
  if (c.code !== 0) return { ok: false, error: errLine(c) }
  return { ok: true }
}

function parseRefType(refname: string, head: string): CommitRef['type'] | null {
  if (refname.startsWith('refs/heads/')) return head === '*' ? 'head' : 'branch'
  if (refname.startsWith('refs/remotes/')) return refname.endsWith('/HEAD') ? null : 'remote'
  if (refname.startsWith('refs/tags/')) return 'tag'
  return null
}

function refDisplayName(refname: string): string {
  return refname.replace(/^refs\/(heads|remotes|tags)\//, '')
}

function parseLogCommits(out: string, refMap?: Map<string, CommitRef[]>): CommitSummary[] {
  return out
    .split('\x1e')
    .map((s) => s.replace(/^[\r\n]+/, ''))
    .filter((s) => s.trim())
    .map((rec) => {
      const [hash, shortHash, author, email, date, subject, body = '', parents = ''] = rec.split('\x1f')
      return {
        hash,
        shortHash,
        author,
        email,
        date,
        subject,
        body: body.trim(),
        parents: parents.split(' ').filter(Boolean),
        refs: refMap?.get(hash) ?? []
      }
    })
}

export async function listCommits(repoPath: string, limit = 200, path?: string): Promise<CommitSummary[]> {
  const logArgs = ['log', '--all', '--date-order', '-n', String(limit), '--date=iso-strict', '--format=%H%x1f%h%x1f%an%x1f%ae%x1f%aI%x1f%s%x1f%b%x1f%P%x1e']
  if (path) logArgs.push('--', path)
  const [r, refsR] = await Promise.all([
    runGit(repoPath, logArgs, { timeout: 20000, literal: !!path }),
    runGit(repoPath, ['for-each-ref', '--format=%(objectname)%1f%(refname)%1f%(HEAD)', 'refs/heads', 'refs/remotes', 'refs/tags'], {
      timeout: 10000
    })
  ])
  if (r.code !== 0) return []
  const refMap = new Map<string, CommitRef[]>()
  if (refsR.code === 0) {
    for (const line of refsR.stdout.split(/\r?\n/)) {
      if (!line) continue
      const [hash, refname, head = ''] = line.split('\x1f')
      if (!hash || !refname) continue
      const type = parseRefType(refname, head)
      if (!type) continue
      const list = refMap.get(hash) ?? []
      list.push({ name: refDisplayName(refname), type })
      refMap.set(hash, list)
    }
  }
  const rank: Record<CommitRef['type'], number> = { head: 0, branch: 1, tag: 2, remote: 3 }
  for (const list of refMap.values()) list.sort((a, b) => rank[a.type] - rank[b.type] || a.name.localeCompare(b.name))
  const commits = parseLogCommits(r.stdout, refMap)
  if (commits.length) warmCommit(repoPath, commits[0].hash)
  return commits
}

export async function listWorktreeFiles(repoPath: string): Promise<string[]> {
  const r = await runGit(repoPath, ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { timeout: 20000 })
  if (r.code !== 0) throw new Error(errLine(r))
  const set = new Set<string>()
  for (const p of r.stdout.split('\0')) {
    if (p) set.add(p)
  }
  return [...set].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
}

export async function listFileCommits(repoPath: string, path: string, limit = 200): Promise<CommitSummary[]> {
  const logArgs = [
    'log',
    '--all',
    '--topo-order',
    '-n',
    String(limit),
    '--date=iso-strict',
    '--format=%H%x1f%h%x1f%an%x1f%ae%x1f%aI%x1f%s%x1f%b%x1f%P%x1e',
    '--',
    path
  ]
  const r = await runGit(repoPath, logArgs, { timeout: 20000, literal: true })
  if (r.code !== 0) return []
  const commits = parseLogCommits(r.stdout)
  if (commits.length) warmCommit(repoPath, commits[0].hash)
  return commits
}

export async function commitDetail(repoPath: string, hash: string): Promise<CommitDetail> {
  const r = await runGit(
    repoPath,
    [
      'show',
      '--format=%H%x1f%h%x1f%an%x1f%ae%x1f%aI%x1f%s%x1f%b%x1f%P',
      '--raw',
      '--numstat',
      '-z',
      '--no-renames',
      '--first-parent',
      hash
    ],
    { timeout: 30000 }
  )
  if (r.code !== 0) throw new Error(errLine(r))
  const tokens = r.stdout.split('\0')
  const [h, shortHash, author, email, date, subject, body = '', parents = ''] = (tokens[0] ?? '').split('\x1f')
  const filesByPath = new Map<string, CommitFile>()
  const order: string[] = []
  for (let i = 1; i < tokens.length; i++) {
    const raw = tokens[i]
    if (!raw) continue
    const tok = raw.startsWith('\n') ? raw.slice(1) : raw
    if (tok.startsWith(':')) {
      const statusChar = tok.trimEnd().slice(-1)
      const p = tokens[++i] ?? ''
      if (p && !filesByPath.has(p)) {
        filesByPath.set(p, { path: p, status: normalizeStatus(statusChar || 'M'), additions: 0, deletions: 0 })
        order.push(p)
      }
      continue
    }
    if (tok.includes('\t')) {
      const parts = tok.split('\t')
      if (parts.length < 3) continue
      const p = parts.slice(2).join('\t')
      const f = filesByPath.get(p)
      if (!f) continue
      f.additions = parts[0] === '-' ? 0 : parseInt(parts[0], 10) || 0
      f.deletions = parts[1] === '-' ? 0 : parseInt(parts[1], 10) || 0
    }
  }
  return {
    hash: h || hash,
    shortHash: shortHash || hash.slice(0, 7),
    author,
    email,
    date,
    subject,
    body: body.trim(),
    parents: parents.split(' ').filter(Boolean),
    refs: [],
    files: order.map((p) => filesByPath.get(p)!).filter(Boolean)
  }
}

export async function commitFileDiff(repoPath: string, hash: string, filePath: string): Promise<DiffResult> {
  const r = await runGit(repoPath, ['show', '--format=', '--no-color', '-U3', '--first-parent', hash, '--', filePath], {
    timeout: 20000,
    literal: true
  })
  if (r.code !== 0) throw new Error(errLine(r))
  if (/^Binary files .* differ$/m.test(r.stdout)) return { text: '', binary: true }
  if (r.stdout.length > 6_000_000) return { text: '', binary: false, note: '差异过大，无法内联预览' }
  return { text: r.stdout, binary: false }
}

export async function listBranches(repoPath: string): Promise<BranchInfo[]> {
  const r = await runGit(
    repoPath,
    ['for-each-ref', '--format=%(refname:short)%1f%(HEAD)%1f%(committerdate:unix)%1f%(subject)', 'refs/heads'],
    { timeout: 10000 }
  )
  if (r.code !== 0) throw new Error(errLine(r))
  const rows = r.stdout
    .split(/\r?\n/)
    .filter(Boolean)
    .map((l) => {
      const [name, head, ts, subject = ''] = l.split('\x1f')
      return { name, current: head === '*', lastCommit: (parseInt(ts, 10) || 0) * 1000, subject }
    })
  rows.sort((a, b) => (a.current === b.current ? a.name.localeCompare(b.name) : a.current ? -1 : 1))
  return rows
}

export async function switchBranch(repoPath: string, name: string): Promise<ActionResult> {
  return toResult(await runGit(repoPath, ['switch', name], { timeout: 30000 }))
}

export async function createBranch(repoPath: string, name: string): Promise<ActionResult> {
  const n = name.trim()
  if (!n) return { ok: false, error: '分支名不能为空' }
  return toResult(await runGit(repoPath, ['switch', '-c', n], { timeout: 30000 }))
}

export async function createBranchAt(repoPath: string, name: string, hash: string): Promise<ActionResult> {
  const n = name.trim()
  if (!n) return { ok: false, error: '分支名不能为空' }
  if (!hash || !(await revParseOk(repoPath, hash))) return { ok: false, error: '提交不存在' }
  return toResult(await runGit(repoPath, ['switch', '-c', n, hash], { timeout: 30000 }))
}

export async function deleteBranch(repoPath: string, name: string): Promise<ActionResult> {
  return toResult(await runGit(repoPath, ['branch', '-d', name], { timeout: 20000 }))
}

export async function listRemoteBranches(repoPath: string): Promise<RemoteBranchInfo[]> {
  const r = await runGit(
    repoPath,
    ['for-each-ref', '--format=%(refname:short)%1f%(committerdate:unix)%1f%(subject)', 'refs/remotes'],
    { timeout: 10000 }
  )
  if (r.code !== 0) return []
  const rows: RemoteBranchInfo[] = []
  for (const line of r.stdout.split(/\r?\n/)) {
    if (!line) continue
    const [fullName, ts, subject = ''] = line.split('\x1f')
    if (!fullName || fullName.endsWith('/HEAD')) continue
    const slash = fullName.indexOf('/')
    if (slash <= 0) continue
    rows.push({
      fullName,
      remote: fullName.slice(0, slash),
      branch: fullName.slice(slash + 1),
      lastCommit: (parseInt(ts, 10) || 0) * 1000,
      subject
    })
  }
  rows.sort((a, b) => b.lastCommit - a.lastCommit)
  return rows
}

export async function checkoutRemote(repoPath: string, fullName: string): Promise<ActionResult> {
  const slash = fullName.indexOf('/')
  if (slash <= 0) return { ok: false, error: '无效的远程分支' }
  const short = fullName.slice(slash + 1)
  if (!(await revParseOk(repoPath, `refs/remotes/${fullName}`))) return { ok: false, error: '远程分支不存在' }
  if (await revParseOk(repoPath, `refs/heads/${short}`)) {
    return toResult(await runGit(repoPath, ['switch', short], { timeout: 30000 }))
  }
  return toResult(await runGit(repoPath, ['switch', '-c', short, '--track', fullName], { timeout: 30000 }))
}

export async function deleteRemoteBranch(repoPath: string, fullName: string): Promise<ActionResult> {
  const remotesR = await runGit(repoPath, ['remote'], { timeout: 5000 })
  const remotes = remotesR.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)
  const remote = remotes.filter((n) => fullName.startsWith(n + '/')).sort((a, b) => b.length - a.length)[0]
  if (!remote) return { ok: false, error: '找不到对应的远端' }
  const branch = fullName.slice(remote.length + 1)
  if (!branch) return { ok: false, error: '无效的远程分支' }
  const r = await runGit(repoPath, ['push', remote, '--delete', branch], { timeout: 60000 })
  return toResult(r)
}

export async function listTags(repoPath: string): Promise<TagInfo[]> {
  const r = await runGit(
    repoPath,
    ['for-each-ref', '--format=%(refname:short)%1f%(creatordate:unix)%1f%(subject)', 'refs/tags'],
    { timeout: 10000 }
  )
  if (r.code !== 0) return []
  const rows: TagInfo[] = []
  for (const line of r.stdout.split(/\r?\n/)) {
    if (!line) continue
    const [name, ts, subject = ''] = line.split('\x1f')
    if (!name) continue
    rows.push({ name, lastCommit: (parseInt(ts, 10) || 0) * 1000, subject })
  }
  rows.sort((a, b) => b.lastCommit - a.lastCommit)
  return rows
}

export async function createTag(repoPath: string, name: string): Promise<ActionResult> {
  const n = name.trim()
  if (!n) return { ok: false, error: '标签名不能为空' }
  if (!(await revParseOk(repoPath, 'HEAD'))) return { ok: false, error: '还没有提交，无法创建标签' }
  if (await revParseOk(repoPath, `refs/tags/${n}`)) return { ok: false, error: '标签已存在' }
  return toResult(await runGit(repoPath, ['tag', n], { timeout: 10000 }))
}

export async function deleteTag(repoPath: string, name: string): Promise<ActionResult> {
  if (!name) return { ok: false, error: '无效的标签' }
  return toResult(await runGit(repoPath, ['tag', '-d', name], { timeout: 10000 }))
}

export async function pushTag(repoPath: string, name: string): Promise<ActionResult> {
  if (!name) return { ok: false, error: '无效的标签' }
  const remotes = (await runGit(repoPath, ['remote'], { timeout: 5000 })).stdout.split(/\r?\n/).map((s) => s.trim())
  if (!remotes.includes('origin')) return { ok: false, error: '没有名为 origin 的远端' }
  const r = await runGit(repoPath, ['push', 'origin', `refs/tags/${name}`], { timeout: 120000 })
  return toResult(r)
}

export async function listStashes(repoPath: string): Promise<StashEntry[]> {
  const r = await runGit(repoPath, ['stash', 'list', '--format=%gd%x1f%gs%x1f%ci'], { timeout: 10000 })
  if (r.code !== 0) return []
  const rows: StashEntry[] = []
  for (const line of r.stdout.split(/\r?\n/)) {
    if (!line) continue
    const [ref, message = '', date = ''] = line.split('\x1f')
    if (ref) rows.push({ ref, message, date })
  }
  return rows
}

export async function stashSave(repoPath: string, message: string): Promise<ActionResult> {
  const msg = message.trim() || 'gitgui-stash'
  const r = await runGit(repoPath, ['stash', 'push', '-u', '-m', msg], { timeout: 60000 })
  if (r.code !== 0) return { ok: false, error: errLine(r) }
  if (/No local changes to save/i.test(r.stdout + r.stderr)) return { ok: false, error: '没有可暂存的改动' }
  return { ok: true }
}

export async function stashDrop(repoPath: string, ref: string): Promise<ActionResult> {
  if (!/^stash@\{\d+\}$/.test(ref)) return { ok: false, error: '无效的 Stash 引用' }
  return toResult(await runGit(repoPath, ['stash', 'drop', ref], { timeout: 10000 }))
}

export async function fetchRemote(repoPath: string): Promise<ActionResult> {
  return toResult(await runGit(repoPath, ['fetch', '--prune'], { timeout: 120000 }))
}


export async function pushRemote(repoPath: string): Promise<ActionResult> {
  const r = await runGit(repoPath, ['push'], { timeout: 120000 })
  if (r.code === 0) return { ok: true }
  const msg = r.stderr || r.stdout
  if (/has no upstream branch|set-upstream/i.test(msg)) {
    const b = await runGit(repoPath, ['symbolic-ref', '--short', 'HEAD'], { timeout: 5000 })
    const branch = b.stdout.trim()
    const remotes = (await runGit(repoPath, ['remote'], { timeout: 5000 })).stdout.split(/\r?\n/).filter(Boolean)
    if (branch && remotes.includes('origin')) {
      return toResult(await runGit(repoPath, ['push', '-u', 'origin', branch], { timeout: 120000 }))
    }
  }
  return { ok: false, error: errLine(r) }
}

export async function cloneRepo(url: string, dir: string): Promise<ActionResult> {
  const u = url.trim()
  const d = normalize(dir.trim())
  if (!u || !d) return { ok: false, error: '请填写仓库地址和本地目录' }
  const r = await runGit(dirname(d), ['clone', '--', u, basename(d)], { timeout: 300000 })
  if (r.code !== 0) return { ok: false, error: errLine(r) }
  return { ok: true }
}

function fmtDay(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** 按块暂存 / 取消暂存：把 diff 中单个 hunk 连文件头一起喂给 git apply --cached */
export async function applyHunk(repoPath: string, filePath: string, staged: boolean, patch: string): Promise<ActionResult> {
  if (!filePath || !patch || !/^diff --git /m.test(patch) || !/^@@ /m.test(patch)) return { ok: false, error: '无法生成补丁' }
  const text = patch.endsWith('\n') ? patch : patch + '\n'
  const args = ['apply', '--cached', '--whitespace=nowarn', ...(staged ? ['--reverse'] : [])]
  const r = await runGit(repoPath, args, { input: text, timeout: 20000 })
  if (r.code !== 0) return { ok: false, error: errLine(r) }
  return { ok: true }
}

function escapeIgnoreLine(p: string): string {
  let s = p.replace(/\\/g, '/')
  if (s.startsWith('#') || s.startsWith('!')) s = '\\' + s
  if (s.endsWith(' ')) s = s.replace(/ +$/, (m) => '\\ '.repeat(m.length))
  return s
}

export async function ignorePaths(repoPath: string, paths: string[]): Promise<ActionResult> {
  const clean = paths.map((p) => p.trim()).filter(Boolean)
  if (!clean.length) return { ok: true }
  const file = join(repoPath, '.gitignore')
  let cur = ''
  try {
    cur = await fs.readFile(file, 'utf8')
  } catch {
    cur = ''
  }
  const existing = new Set(cur.split(/\r?\n/).map((l) => l.trim()))
  const added: string[] = []
  for (const p of clean) {
    const line = escapeIgnoreLine(p)
    if (!existing.has(line)) {
      existing.add(line)
      added.push(line)
    }
  }
  if (!added.length) return { ok: true }
  const prefix = cur.length && !cur.endsWith('\n') ? '\n' : ''
  await fs.writeFile(file, cur + prefix + added.join('\n') + '\n', 'utf8')
  return { ok: true }
}

interface StatsAggregate {
  commits: number
  authors: Map<string, { commits: number; additions: number; deletions: number }>
  dayCounts: Map<string, number>
  perCommit: { date: string; additions: number; deletions: number }[]
  typeCounts: Map<string, number>
  totalAdd: number
  totalDel: number
}

const STATS_CACHE_LIMIT = 4
const STATS_RESULT_LIMIT = 8
const statsCache = new Map<string, { head: string; agg: StatsAggregate }>()
const statsResultCache = new Map<string, StatsData>()
const statsInflight = new Map<string, Promise<StatsAggregate>>()

function emptyStats(): StatsData {
  return {
    overview: { commits: 0, contributors: 0, files: 0, netLines: 0 },
    heatmap: [],
    weeks: [],
    contributors: [],
    types: []
  }
}

/** 流式解析 git log --numstat，避免超大仓库一次性缓冲与切分整段输出 */
function readStatsAggregate(repoPath: string, head: string): Promise<StatsAggregate> {
  return new Promise((resolve, reject) => {
    const agg: StatsAggregate = {
      commits: 0,
      authors: new Map(),
      dayCounts: new Map(),
      perCommit: [],
      typeCounts: new Map(),
      totalAdd: 0,
      totalDel: 0
    }
    const child = spawn(
      'git',
      ['-c', 'core.quotepath=false', 'log', '--date=short', '--format=%x1e%an%x1f%ad%x1f%s', '--numstat', '--no-renames', head],
      {
        cwd: repoPath,
        windowsHide: true,
        env: GIT_ENV
      }
    )
    let settled = false
    let timer: NodeJS.Timeout | null = null
    let pending = ''
    let curCommit: { date: string; additions: number; deletions: number } | null = null
    let curAuthor: { commits: number; additions: number; deletions: number } | null = null

    const fail = (): void => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      reject(new Error('读取提交历史失败'))
    }

    const handleLine = (raw: string): void => {
      if (!raw) return
      if (raw.charCodeAt(0) === 0x1e) {
        const sep1 = raw.indexOf('\x1f', 1)
        const sep2 = sep1 >= 0 ? raw.indexOf('\x1f', sep1 + 1) : -1
        const name = sep1 > 0 ? raw.slice(1, sep1) : ''
        const date = sep1 >= 0 ? raw.slice(sep1 + 1, sep2 >= 0 ? sep2 : raw.length) : ''
        const subject = sep2 >= 0 ? raw.slice(sep2 + 1) : ''
        if (!name || !date) {
          curCommit = null
          curAuthor = null
          return
        }
        agg.commits += 1
        agg.dayCounts.set(date, (agg.dayCounts.get(date) ?? 0) + 1)
        const m = subject.match(/^([a-zA-Z]+)(?:\([^)]*\))?!?:\s/)
        const t = m && KNOWN_TYPES.includes(m[1].toLowerCase()) ? m[1].toLowerCase() : 'other'
        agg.typeCounts.set(t, (agg.typeCounts.get(t) ?? 0) + 1)
        const author = agg.authors.get(name) ?? { commits: 0, additions: 0, deletions: 0 }
        author.commits += 1
        agg.authors.set(name, author)
        curAuthor = author
        curCommit = { date, additions: 0, deletions: 0 }
        agg.perCommit.push(curCommit)
        return
      }
      if (!curCommit || !curAuthor) return
      const t1 = raw.indexOf('\t')
      if (t1 <= 0) return
      const t2 = raw.indexOf('\t', t1 + 1)
      if (t2 < 0) return
      const addStr = raw.slice(0, t1)
      const delStr = raw.slice(t1 + 1, t2)
      if (addStr !== '-') {
        const a = parseInt(addStr, 10)
        if (a) {
          curCommit.additions += a
          curAuthor.additions += a
          agg.totalAdd += a
        }
      }
      if (delStr !== '-') {
        const d = parseInt(delStr, 10)
        if (d) {
          curCommit.deletions += d
          curAuthor.deletions += d
          agg.totalDel += d
        }
      }
    }

    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      pending += chunk
      let idx = pending.indexOf('\n')
      while (idx >= 0) {
        handleLine(pending.slice(0, idx).replace(/\r$/, ''))
        pending = pending.slice(idx + 1)
        idx = pending.indexOf('\n')
      }
    })
    child.stderr.resume()
    child.on('error', fail)
    child.on('close', (code) => {
      if (settled) return
      if (code !== 0) {
        fail()
        return
      }
      if (pending) handleLine(pending.replace(/\r$/, ''))
      settled = true
      if (timer) clearTimeout(timer)
      resolve(agg)
    })
    timer = setTimeout(() => {
      child.kill()
      fail()
    }, 120000)
  })
}

function buildStats(agg: StatsAggregate, fileCount: number): StatsData {
  if (!agg.commits) return emptyStats()
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  const thisMonday = new Date(today)
  thisMonday.setDate(today.getDate() - ((today.getDay() + 6) % 7))

  const start = new Date(thisMonday)
  start.setDate(thisMonday.getDate() - 25 * 7)
  const heatmap: HeatDay[] = []
  for (let i = 0; i < 26 * 7; i++) {
    const d = new Date(start)
    d.setDate(start.getDate() + i)
    if (d > today) heatmap.push({ date: fmtDay(d), count: -1 })
    else heatmap.push({ date: fmtDay(d), count: agg.dayCounts.get(fmtDay(d)) ?? 0 })
  }

  const weekStartOf = (dateStr: string): number => {
    const [y, m, dd] = dateStr.split('-').map(Number)
    const d = new Date(y, m - 1, dd)
    d.setDate(d.getDate() - ((d.getDay() + 6) % 7))
    return d.getTime()
  }
  const weekMap = new Map<number, { a: number; d: number }>()
  for (let i = 11; i >= 0; i--) {
    const d = new Date(thisMonday)
    d.setDate(thisMonday.getDate() - i * 7)
    weekMap.set(d.getTime(), { a: 0, d: 0 })
  }
  for (const c of agg.perCommit) {
    const v = weekMap.get(weekStartOf(c.date))
    if (v) {
      v.a += c.additions
      v.d += c.deletions
    }
  }
  const weeks: WeekStat[] = []
  for (const [t, v] of weekMap) {
    const d = new Date(t)
    weeks.push({ label: `${d.getMonth() + 1}/${d.getDate()}`, additions: v.a, deletions: v.d })
  }

  const contributors: ContributorStat[] = [...agg.authors.entries()]
    .map(([name, v]) => ({ name, commits: v.commits, additions: v.additions, deletions: v.deletions }))
    .sort((a, b) => b.commits - a.commits || b.additions - a.additions)
    .slice(0, 5)

  const totalSubj = agg.commits || 1
  const types: TypeStat[] = [...agg.typeCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([type, count]) => ({ type, count, percent: Math.round((count / totalSubj) * 100) }))

  return {
    overview: {
      commits: agg.commits,
      contributors: agg.authors.size,
      files: fileCount,
      netLines: agg.totalAdd - agg.totalDel
    },
    heatmap,
    weeks,
    contributors,
    types
  }
}

export async function getStats(repoPath: string, resultKey?: string): Promise<StatsData> {
  const cacheKey = resultKey ? `${repoPath}\0${resultKey}` : ''
  const remember = (data: StatsData): StatsData => {
    if (!cacheKey) return data
    statsResultCache.delete(cacheKey)
    statsResultCache.set(cacheKey, data)
    while (statsResultCache.size > STATS_RESULT_LIMIT) {
      const oldest = statsResultCache.keys().next().value
      if (oldest === undefined) break
      statsResultCache.delete(oldest)
    }
    return data
  }
  const cachedResult = cacheKey ? statsResultCache.get(cacheKey) : undefined
  if (cachedResult) {
    statsResultCache.delete(cacheKey)
    statsResultCache.set(cacheKey, cachedResult)
    return cachedResult
  }

  const [lsR, headR] = await Promise.all([
    runGit(repoPath, ['ls-files', '-z'], { timeout: 15000 }),
    runGit(repoPath, ['rev-parse', '--verify', 'HEAD'], { timeout: 5000 })
  ])
  const head = headR.code === 0 ? headR.stdout.trim() : ''
  if (!head) return emptyStats()
  const fileCount = lsR.code === 0 ? lsR.stdout.split('\0').filter(Boolean).length : 0

  const cached = statsCache.get(repoPath)
  if (cached && cached.head === head) {
    statsCache.delete(repoPath)
    statsCache.set(repoPath, cached)
    return remember(buildStats(cached.agg, fileCount))
  }
  if (cached) statsCache.delete(repoPath)

  const flightKey = `${repoPath}\0${head}`
  let pending = statsInflight.get(flightKey)
  if (!pending) {
    pending = readStatsAggregate(repoPath, head)
    statsInflight.set(flightKey, pending)
    const clear = (): void => {
      statsInflight.delete(flightKey)
    }
    pending.then(clear, clear)
  }
  const agg = await pending
  if (!agg.commits) return remember(emptyStats())
  statsCache.set(repoPath, { head, agg })
  while (statsCache.size > STATS_CACHE_LIMIT) {
    const oldest = statsCache.keys().next().value
    if (oldest === undefined) break
    statsCache.delete(oldest)
  }
  return remember(buildStats(agg, fileCount))
}

export async function openRepoAt(rawPath: string, addRecentFn: (p: string) => any): Promise<OpenResult> {
  try {
    const top = await topLevel(rawPath)
    const recent = addRecentFn(top)
    const status = await getStatus(top)
    // 首屏默认选中第一行：趁渲染层还在挂载时先把这份 diff 算好
    const first = status.staged[0]
      ? { path: status.staged[0].path, staged: true, untracked: false }
      : status.unstaged[0]
        ? { path: status.unstaged[0].path, staged: false, untracked: status.unstaged[0].status === '?' }
        : null
    if (first) warmDiff(top, first.path, first.staged, first.untracked)
    return { ok: true, status, recent }
  } catch (e: any) {
    return { ok: false, error: e?.message || '打开仓库失败' }
  }
}

async function verifyRef(repoPath: string, ref: string): Promise<boolean> {
  if (!ref || ref.startsWith('-')) return false
  const r = await runGit(repoPath, ['rev-parse', '-q', '--verify', `${ref}^{commit}`], { timeout: 5000 })
  return r.code === 0
}

/** 两个分支的对比基准：优先 merge-base，无共同祖先时退回 base 本身 */
async function compareBaseSpec(repoPath: string, base: string, head: string): Promise<{ mb: string; fallback: boolean }> {
  const r = await runGit(repoPath, ['merge-base', base, head], { timeout: 10000 })
  const mb = r.code === 0 ? r.stdout.trim() : ''
  return mb ? { mb, fallback: false } : { mb: base, fallback: true }
}

function parseNameStatus(out: string): Map<string, FileStatus> {
  const map = new Map<string, FileStatus>()
  const tokens = out.split('\0')
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i]
    if (!tok) continue
    const status = tok[0] || 'M'
    // -z + --no-renames：状态与路径各占一个 token
    const p = tokens[++i] ?? ''
    if (p) map.set(p, normalizeStatus(status === 'T' ? 'M' : status))
  }
  return map
}

/** 对比两个分支：head 相对分叉点带来的文件改动与提交差距 */
export async function compareBranches(repoPath: string, base: string, head: string): Promise<BranchCompare> {
  const [okBase, okHead] = await Promise.all([verifyRef(repoPath, base), verifyRef(repoPath, head)])
  if (!okBase) throw new Error('基准分支不存在')
  if (!okHead) throw new Error('要对比的分支不存在')
  const { mb, fallback } = await compareBaseSpec(repoPath, base, head)
  const range = fallback ? [base, head] : [mb, head]
  const [cntR, nsR, numR] = await Promise.all([
    runGit(repoPath, ['rev-list', '--left-right', '--count', `${base}...${head}`], { timeout: 15000 }),
    runGit(repoPath, ['diff', '--no-renames', '--name-status', '-z', ...range], { timeout: 20000 }),
    runGit(repoPath, ['diff', '--no-renames', '--numstat', '-z', ...range], { timeout: 20000 })
  ])
  if (nsR.code !== 0) throw new Error(errLine(nsR))
  let behind = 0
  let ahead = 0
  if (cntR.code === 0) {
    const [l, r] = cntR.stdout.trim().split(/\s+/).map((n) => parseInt(n, 10) || 0)
    behind = l ?? 0
    ahead = r ?? 0
  }
  const statusMap = parseNameStatus(nsR.stdout)
  const numMap = parseNumstat(numR.code === 0 ? numR.stdout : '')
  const files: CompareFile[] = [...statusMap.entries()]
    .map(([path, status]) => {
      const n = numMap.get(path)
      return { path, status, additions: n?.a ?? 0, deletions: n?.d ?? 0 }
    })
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  return { base, head, ahead, behind, files, fallback }
}

/** 分支对比中单个文件的 diff（与对比口径一致：分叉点 → head） */
export async function compareFileDiff(repoPath: string, base: string, head: string, path: string): Promise<DiffResult> {
  const { mb, fallback } = await compareBaseSpec(repoPath, base, head)
  const range = fallback ? [base, head] : [mb, head]
  const r = await runGit(repoPath, ['diff', '--no-color', '-U3', '--no-renames', ...range, '--', path], {
    timeout: 20000,
    literal: true
  })
  if (r.code !== 0) throw new Error(errLine(r))
  if (/^Binary files .* differ$/m.test(r.stdout)) return { text: '', binary: true }
  if (r.stdout.length > 6_000_000) return { text: '', binary: false, note: '差异过大，无法内联预览' }
  return { text: r.stdout, binary: false }
}

const FILE_BRANCH_MAX_BYTES = 8 * 1024 * 1024

function safeRepoRel(p: string): string {
  const rel = p.replace(/\\/g, '/').replace(/^\.\//, '')
  if (!rel || rel.startsWith('/') || /^[A-Za-z]:/.test(rel) || rel.split('/').some((s) => !s || s === '..')) {
    throw new Error('非法文件路径')
  }
  return rel
}

function looksBinaryBuffer(buf: Buffer): boolean {
  return buf.subarray(0, 8000).includes(0)
}

function normalizeEolBuffer(buf: Buffer): Buffer {
  // 按字节把 CRLF 规整为 LF，避免换行符差异淹没真实改动
  let hasCrlf = false
  for (let i = 0; i + 1 < buf.length; i++) {
    if (buf[i] === 0x0d && buf[i + 1] === 0x0a) {
      hasCrlf = true
      break
    }
  }
  if (!hasCrlf) return buf
  const out = Buffer.allocUnsafe(buf.length)
  let n = 0
  for (let i = 0; i < buf.length; i++) {
    if (buf[i] === 0x0d && buf[i + 1] === 0x0a) continue
    out[n++] = buf[i]
  }
  return out.subarray(0, n)
}

function rewriteNoIndexHeaders(text: string, rel: string, oldMissing: boolean, newMissing: boolean): string {
  return text
    .split('\n')
    .map((line) => {
      if (line.startsWith('diff --git ')) return `diff --git a/${rel} b/${rel}`
      if (line === '--- a/old') return `--- a/${rel}`
      if (line === '+++ b/new') return `+++ b/${rel}`
      const m = line.match(/^Binary files (a\/old|\/dev\/null) and (b\/new|\/dev\/null) differ$/)
      if (m) {
        const left = oldMissing || m[1] === '/dev/null' ? '/dev/null' : `a/${rel}`
        const right = newMissing || m[2] === '/dev/null' ? '/dev/null' : `b/${rel}`
        return `Binary files ${left} and ${right} differ`
      }
      return line
    })
    .join('\n')
}

function countDiffStats(text: string): { additions: number; deletions: number } {
  let inHunk = false
  let additions = 0
  let deletions = 0
  for (const line of text.split('\n')) {
    if (line.startsWith('@@')) {
      inHunk = true
      continue
    }
    if (!inHunk) continue
    if (line.startsWith('+')) additions++
    else if (line.startsWith('-')) deletions++
  }
  return { additions, deletions }
}

/** 工作区文件（含已暂存 / 未暂存 / 未跟踪内容）与指定分支最新提交中的同名文件对比 */
export async function fileBranchDiff(repoPath: string, branch: string, path: string): Promise<FileBranchDiff> {
  if (!(await verifyRef(repoPath, branch))) throw new Error('要对比的分支不存在')
  const rel = safeRepoRel(path)
  const spec = `${branch}:${rel}`

  let localBuf: Buffer | null = null
  try {
    const full = join(repoPath, rel)
    const st = await fs.stat(full)
    if (!st.isFile()) throw new Error('只能对比普通文件')
    if (st.size > FILE_BRANCH_MAX_BYTES) {
      return { text: '', binary: false, note: '文件过大，无法内联对比', additions: 0, deletions: 0, branchMissing: false, localMissing: false }
    }
    localBuf = await fs.readFile(full)
  } catch (e) {
    const code = (e as NodeJS.ErrnoException)?.code
    if (code !== 'ENOENT') throw e
  }

  let branchBuf: Buffer | null = null
  let branchExists = false
  let branchType = ''
  const typeR = await runGit(repoPath, ['cat-file', '-t', spec], { timeout: 8000 })
  if (typeR.code === 0) {
    branchExists = true
    branchType = typeR.stdout.trim()
  }
  if (branchExists && branchType !== 'blob') throw new Error('该路径在分支中不是普通文件')
  if (branchExists) {
    const sizeR = await runGit(repoPath, ['cat-file', '-s', spec], { timeout: 8000 })
    const size = sizeR.code === 0 ? parseInt(sizeR.stdout.trim(), 10) || 0 : 0
    if (size > FILE_BRANCH_MAX_BYTES) {
      return { text: '', binary: false, note: '文件过大，无法内联对比', additions: 0, deletions: 0, branchMissing: false, localMissing: localBuf === null }
    }
    const blobR = await runGitBuffer(repoPath, ['show', spec], { timeout: 20000, maxBytes: FILE_BRANCH_MAX_BYTES + 1 })
    if (blobR.code === -2) {
      return { text: '', binary: false, note: '文件过大，无法内联对比', additions: 0, deletions: 0, branchMissing: false, localMissing: localBuf === null }
    }
    if (blobR.code !== 0) throw new Error(errLine({ code: blobR.code, stdout: '', stderr: blobR.stderr }, '读取分支文件失败'))
    branchBuf = blobR.stdout
  }

  const branchMissing = branchBuf === null
  const localMissing = localBuf === null
  const base = { additions: 0, deletions: 0, branchMissing, localMissing }
  if (branchMissing && localMissing) {
    return { ...base, text: '', binary: false, note: '工作区和分支中都没有这个文件' }
  }

  const binary = (branchBuf !== null && looksBinaryBuffer(branchBuf)) || (localBuf !== null && looksBinaryBuffer(localBuf))
  if (binary) {
    if (branchBuf && localBuf && branchBuf.equals(localBuf)) return { ...base, text: '', binary: false }
    return { ...base, text: '', binary: true }
  }

  const oldBuf = branchBuf ? normalizeEolBuffer(branchBuf) : null
  const newBuf = localBuf ? normalizeEolBuffer(localBuf) : null
  if (oldBuf && newBuf && oldBuf.equals(newBuf)) return { ...base, text: '', binary: false }

  const dir = await fs.mkdtemp(join(tmpdir(), 'gitgui-fcmp-'))
  try {
    if (oldBuf) await fs.writeFile(join(dir, 'old'), oldBuf)
    if (newBuf) await fs.writeFile(join(dir, 'new'), newBuf)
    const oldArg = oldBuf ? 'old' : '/dev/null'
    const newArg = newBuf ? 'new' : '/dev/null'
    const r = await runGitBuffer(
      dir,
      ['-c', 'core.autocrlf=false', 'diff', '--no-color', '--no-index', '-U3', '--no-renames', '--', oldArg, newArg],
      { timeout: 20000, maxBytes: 6_000_000 }
    )
    if (r.code === -2) return { ...base, text: '', binary: false, note: '差异过大，无法内联预览' }
    if (r.code !== 0 && r.code !== 1) {
      throw new Error(errLine({ code: r.code, stdout: '', stderr: r.stderr }, '读取文件对比失败'))
    }
    let text = r.stdout.toString('utf8')
    if (/^Binary files .* differ$/m.test(text)) return { ...base, text: '', binary: true }
    text = rewriteNoIndexHeaders(text, rel, branchMissing, localMissing)
    const stats = countDiffStats(text)
    return { ...base, ...stats, text, binary: false }
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
}

/** 读取指定提交里的完整文件文本（用于核对旧版本原文） */
export async function fileAtCommit(repoPath: string, hash: string, path: string): Promise<DiffResult> {
  const spec = `${hash}:${path}`
  const r = await runGitBuffer(repoPath, ['show', spec], { timeout: 20000, maxBytes: 6_000_000 })
  if (r.code === -2) return { text: '', binary: false, note: '文件过大，无法内联查看' }
  if (r.code !== 0) {
    if (/does not exist|exists on disk, but not in|invalid object name/i.test(r.stderr)) {
      return { text: '', binary: false, note: '该提交中不存在这个文件（可能已被删除或重命名）' }
    }
    throw new Error(errLine({ code: r.code, stdout: '', stderr: r.stderr }, '读取文件失败'))
  }
  if (r.stdout.subarray(0, 8000).includes(0)) return { text: '', binary: true }
  return { text: r.stdout.toString('utf8'), binary: false }
}

const BLAME_MAX_LINES = 5000

/** 逐行归属：哪一行最后由谁在哪个提交中改动 */
export async function blameFile(repoPath: string, path: string): Promise<BlameData> {
  const tracked = await runGit(repoPath, ['ls-files', '--error-unmatch', '--', path], { timeout: 8000, literal: true })
  const hasHead = await revParseOk(repoPath, 'HEAD')
  if (tracked.code !== 0 || !hasHead) return { lines: [], total: 0, truncated: false, untracked: true }
  const r = await runGit(repoPath, ['blame', '--line-porcelain', '--', path], { timeout: 30000, literal: true })
  if (r.code !== 0) throw new Error(errLine(r, '读取归属信息失败'))
  const meta = new Map<string, { author: string; date: string; summary: string }>()
  const lines: BlameLine[] = []
  let total = 0
  const rawLines = r.stdout.split(/\r?\n/)
  let i = 0
  while (i < rawLines.length) {
    const head = rawLines[i]
    const m = head.match(/^([0-9a-f]{40}) \d+ (\d+)(?: \d+)?$/)
    if (!m) {
      i++
      continue
    }
    const hash = m[1]
    const lineNo = parseInt(m[2], 10)
    i++
    let author = ''
    let ts = 0
    let summary = ''
    let text = ''
    while (i < rawLines.length) {
      const l = rawLines[i]
      if (l.startsWith('\t')) {
        text = l.slice(1)
        i++
        break
      }
      if (l.startsWith('author ')) author = l.slice(7)
      else if (l.startsWith('author-time ')) ts = parseInt(l.slice(12), 10) || 0
      else if (l.startsWith('summary ')) summary = l.slice(8)
      i++
    }
    total++
    if (lines.length >= BLAME_MAX_LINES) continue
    const uncommitted = /^0+$/.test(hash)
    let info = meta.get(hash)
    if (!info) {
      info = {
        author: uncommitted ? '未提交' : author || '未知',
        date: uncommitted ? '' : ts ? new Date(ts * 1000).toISOString() : '',
        summary: uncommitted ? '本地尚未提交的改动' : summary
      }
      meta.set(hash, info)
    }
    lines.push({
      line: lineNo,
      hash: uncommitted ? '' : hash,
      shortHash: hash.slice(0, 7),
      author: info.author,
      date: info.date,
      summary: info.summary,
      text,
      uncommitted
    })
  }
  return { lines, total, truncated: total > lines.length }
}