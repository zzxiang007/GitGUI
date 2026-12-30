import { spawn } from 'node:child_process'
import { promises as fs } from 'node:fs'
import { dirname, join } from 'node:path'
import type {
  ActionResult,
  ConflictBlock,
  ConflictChoice,
  ConflictFile,
  ConflictKind,
  ConflictOp,
  ConflictPayload,
  ConflictSegment,
  FileResolution,
  PullOutcome
} from '@shared/types'
import { smartMergeBlock } from '@shared/smartMerge'

const STASH_MSG = 'gitgui-autopull'

interface GitResult {
  code: number
  stdout: string
  stderr: string
}

interface GitBufResult {
  code: number
  stdout: Buffer
  stderr: string
}

function runGit(cwd: string, args: string[], opts: { input?: string; timeout?: number; literal?: boolean } = {}): Promise<GitResult> {
  return new Promise((resolve) => {
    const child = spawn('git', ['-c', 'core.quotepath=false', ...(opts.literal ? ['--literal-pathspecs'] : []), ...args], {
      cwd,
      windowsHide: true,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }
    })
    let stdout = ''
    let stderr = ''
    let settled = false
    const timer = opts.timeout
      ? setTimeout(() => {
          if (!settled) child.kill()
        }, opts.timeout)
      : null
    const finish = (r: GitResult): void => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      resolve(r)
    }
    child.stdout.on('data', (d) => {
      stdout += d.toString('utf8')
    })
    child.stderr.on('data', (d) => {
      stderr += d.toString('utf8')
    })
    child.on('error', (err) => finish({ code: -1, stdout, stderr: err.message }))
    child.on('close', (code) => finish({ code: code ?? -1, stdout, stderr }))
    if (opts.input !== undefined) child.stdin.write(opts.input)
    child.stdin.end()
  })
}

function runGitBuf(cwd: string, args: string[], timeout = 20000): Promise<GitBufResult> {
  return new Promise((resolve) => {
    const child = spawn('git', ['-c', 'core.quotepath=false', ...args], {
      cwd,
      windowsHide: true,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }
    })
    const chunks: Buffer[] = []
    let stderr = ''
    let settled = false
    const timer = setTimeout(() => {
      if (!settled) child.kill()
    }, timeout)
    const finish = (r: GitBufResult): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(r)
    }
    child.stdout.on('data', (d: Buffer) => chunks.push(d))
    child.stderr.on('data', (d) => {
      stderr += d.toString('utf8')
    })
    child.on('error', (err) => finish({ code: -1, stdout: Buffer.alloc(0), stderr: err.message }))
    child.on('close', (code) => finish({ code: code ?? -1, stdout: Buffer.concat(chunks), stderr }))
    child.stdin.end()
  })
}

function errLine(r: GitResult, fallback = 'Git 命令执行失败'): string {
  const text = (r.stderr || r.stdout).trim()
  if (!text) return fallback
  return (
    text
      .split(/\r?\n/)
      .filter((l) => l.trim() && !l.startsWith('hint:'))
      .slice(0, 3)
      .join('\n') || fallback
  )
}

function isBinary(buf: Buffer): boolean {
  return buf.subarray(0, 8000).includes(0)
}

function joinUnion(a: string, b: string): string {
  if (!a) return b
  if (!b) return a
  if (a === b) return a
  return a + (a.endsWith('\n') ? '' : '\n') + b
}

export type RawSegment =
  | { kind: 'text'; text: string }
  | { kind: 'conflict'; ours: string; theirs: string; base?: string }

export interface ParsedConflictFile {
  eol: string
  segments: RawSegment[]
  blocks: Extract<RawSegment, { kind: 'conflict' }>[]
}

/** 解析带冲突标记的文件内容；ours 为标记第一段，theirs 为 ======= 之后一段 */
export function parseConflictFile(content: string): ParsedConflictFile {
  const eol = content.includes('\r\n') ? '\r\n' : '\n'
  const lines = content.split(/\r?\n/)
  const segments: RawSegment[] = []
  const blocks: Extract<RawSegment, { kind: 'conflict' }>[] = []
  let buf: string[] = []
  const flushText = (): void => {
    if (buf.length) {
      segments.push({ kind: 'text', text: buf.join('\n') })
      buf = []
    }
  }
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    const open = line.match(/^(<{7,})(?:[ \t].*)?$/)
    if (!open) {
      buf.push(line)
      i++
      continue
    }
    const size = open[1].length
    const reBase = new RegExp('^\\|{' + size + '}(?:[ \\t].*)?$')
    const reSep = new RegExp('^={' + size + '}(?:[ \\t].*)?$')
    const reEnd = new RegExp('^>{' + size + '}(?:[ \\t].*)?$')
    const ours: string[] = []
    const theirs: string[] = []
    let base: string[] | null = null
    let state: 'ours' | 'base' | 'theirs' = 'ours'
    let j = i + 1
    let closed = false
    while (j < lines.length) {
      const l = lines[j]
      if (state === 'ours' && reBase.test(l)) {
        state = 'base'
        base = []
        j++
        continue
      }
      if (state !== 'theirs' && reSep.test(l)) {
        state = 'theirs'
        j++
        continue
      }
      if (state === 'theirs' && reEnd.test(l)) {
        closed = true
        break
      }
      if (state === 'ours') ours.push(l)
      else if (state === 'base') base!.push(l)
      else theirs.push(l)
      j++
    }
    if (!closed) {
      for (let k = i; k < lines.length; k++) buf.push(lines[k])
      break
    }
    flushText()
    const block: Extract<RawSegment, { kind: 'conflict' }> = {
      kind: 'conflict',
      ours: ours.join('\n'),
      theirs: theirs.join('\n')
    }
    if (base) block.base = base.join('\n')
    segments.push(block)
    blocks.push(block)
    i = j + 1
  }
  flushText()
  return { eol, segments, blocks }
}

function semanticBlock(raw: Extract<RawSegment, { kind: 'conflict' }>, phase: 'merge' | 'stash'): ConflictBlock {
  const block: ConflictBlock =
    phase === 'stash'
      ? { local: raw.theirs, remote: raw.ours, localMissing: false, remoteMissing: false }
      : { local: raw.ours, remote: raw.theirs, localMissing: false, remoteMissing: false }
  if (raw.base !== undefined) block.base = raw.base
  return block
}

/** 在某一侧原文的行列表里顺序定位冲突块，返回起始行号（1 起）与下一块搜索起点 */
function locateBlockLines(lines: string[], text: string, from: number): { line?: number; next: number } {
  const parts = text === '' ? [] : text.split('\n')
  if (!parts.length) return { line: -1, next: from }
  for (let i = from; i + parts.length <= lines.length; i++) {
    let ok = true
    for (let j = 0; j < parts.length; j++) {
      if (lines[i + j] !== parts[j]) {
        ok = false
        break
      }
    }
    if (ok) return { line: i + 1, next: i + parts.length }
  }
  return { line: -1, next: from }
}

/** 按逐块选择重建文本文件；choices 与冲突块一一对应 */
export function resolveTextMerge(content: string, choices: ConflictChoice[], phase: 'merge' | 'stash'): string | null {
  const parsed = parseConflictFile(content)
  if (parsed.blocks.length !== choices.length) return null
  let bi = 0
  const parts = parsed.segments.map((seg) => {
    if (seg.kind === 'text') return seg.text
    const choice = choices[bi++]
    const sem = semanticBlock(seg, phase)
    if (choice === 'smart') {
      const merged = sem.base !== undefined ? smartMergeBlock(sem.base, sem.local, sem.remote) : null
      return merged ?? null
    }
    if (choice === 'both') return joinUnion(sem.local, sem.remote)
    if (choice === 'local') return sem.local
    return sem.remote
  })
  if (parts.some((p) => p === null)) return null
  return (parts as string[]).join('\n').replace(/\n/g, parsed.eol)
}

interface Session {
  repo: string
  op: ConflictOp
  phase: 'merge' | 'stash'
  /** 拉取自动 stash 的本地改动是否仍需恢复 */
  stashed: boolean
  preHead: string | null
  /** 手动 stash pop 冲突时，解决后要丢弃的 stash 引用 */
  stashRef: string | null
  /** 关闭 / 切换仓库时是否自动回滚（应用发起的操作） */
  autoClose: boolean
}

let session: Session | null = null

export function resetPullSession(): void {
  session = null
}

async function revParse(repo: string, ref: string): Promise<string | null> {
  const r = await runGit(repo, ['rev-parse', '-q', '--verify', ref], { timeout: 5000 })
  return r.code === 0 ? r.stdout.trim() : null
}

async function catBlob(repo: string, hash: string): Promise<Buffer> {
  const r = await runGitBuf(repo, ['cat-file', 'blob', hash])
  if (r.code !== 0) throw new Error(r.stderr.trim() || '读取 Git 对象失败')
  return r.stdout
}

type Stages = Partial<Record<number, string>>

async function listUnmerged(repo: string): Promise<Map<string, Stages>> {
  const map = new Map<string, Stages>()
  const r = await runGit(repo, ['ls-files', '-u', '-z'], { timeout: 15000 })
  if (r.code !== 0) return map
  for (const tok of r.stdout.split('\0')) {
    if (!tok) continue
    const tab = tok.indexOf('\t')
    if (tab < 0) continue
    const meta = tok.slice(0, tab).split(' ')
    const hash = meta[1]
    const stage = parseInt(meta[2] ?? '', 10)
    const path = tok.slice(tab + 1)
    if (!hash || !path || !stage) continue
    const stages = map.get(path) ?? {}
    stages[stage] = hash
    map.set(path, stages)
  }
  return map
}

async function readHeadInfo(repo: string): Promise<{ branch: string; upstream: string }> {
  const [b, u] = await Promise.all([
    runGit(repo, ['symbolic-ref', '--short', 'HEAD'], { timeout: 5000 }),
    runGit(repo, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'], { timeout: 5000 })
  ])
  return {
    branch: b.code === 0 ? b.stdout.trim() || 'HEAD' : 'HEAD',
    upstream: u.code === 0 ? u.stdout.trim() : ''
  }
}

interface Inspected {
  kind: ConflictKind
  binary: boolean
  blocks: ConflictBlock[]
  local: Buffer | null
  remote: Buffer | null
  textContent?: string
  segments?: ConflictSegment[]
  eol?: string
}

async function inspectFile(repo: string, path: string, stages: Stages, phase: 'merge' | 'stash'): Promise<Inspected | null> {
  const localStage = phase === 'stash' ? 3 : 2
  const remoteStage = phase === 'stash' ? 2 : 3
  const local = stages[localStage] ? await catBlob(repo, stages[localStage]!) : null
  const remote = stages[remoteStage] ? await catBlob(repo, stages[remoteStage]!) : null
  const hasBase = !!stages[1]
  if (!local && !remote) return null
  if (!local) {
    const binary = isBinary(remote!)
    return {
      kind: 'deleted-local',
      binary,
      blocks: [{ local: '', remote: binary ? '' : remote!.toString('utf8'), localMissing: true, remoteMissing: false }],
      local: null,
      remote
    }
  }
  if (!remote) {
    const binary = isBinary(local)
    return {
      kind: 'deleted-remote',
      binary,
      blocks: [{ local: binary ? '' : local.toString('utf8'), remote: '', localMissing: false, remoteMissing: true }],
      local,
      remote: null
    }
  }
  if (isBinary(local) || isBinary(remote)) {
    return {
      kind: 'binary',
      binary: true,
      blocks: [{ local: '', remote: '', localMissing: false, remoteMissing: false }],
      local,
      remote
    }
  }
  if (!hasBase) {
    return {
      kind: 'whole',
      binary: false,
      blocks: [{ local: local.toString('utf8'), remote: remote.toString('utf8'), localMissing: false, remoteMissing: false }],
      local,
      remote
    }
  }
  let text = ''
  try {
    text = await fs.readFile(join(repo, path), 'utf8')
  } catch {
    text = ''
  }
  const parsed = parseConflictFile(text)
  if (parsed.blocks.length) {
    const localLines = local.toString('utf8').split(/\r?\n/)
    const remoteLines = remote.toString('utf8').split(/\r?\n/)
    let localCursor = 0
    let remoteCursor = 0
    const blocks = parsed.blocks.map((raw) => {
      const b = semanticBlock(raw, phase)
      const ll = locateBlockLines(localLines, b.local, localCursor)
      if (ll.line && ll.line > 0) {
        b.localLine = ll.line
        localCursor = ll.next
      }
      const rl = locateBlockLines(remoteLines, b.remote, remoteCursor)
      if (rl.line && rl.line > 0) {
        b.remoteLine = rl.line
        remoteCursor = rl.next
      }
      return b
    })
    let blockIdx = 0
    const segments: ConflictSegment[] = parsed.segments.map((seg) =>
      seg.kind === 'text' ? { text: seg.text } : { block: blockIdx++ }
    )
    return {
      kind: 'text',
      binary: false,
      blocks,
      local,
      remote,
      textContent: text,
      segments,
      eol: parsed.eol
    }
  }
  return {
    kind: 'whole',
    binary: false,
    blocks: [{ local: local.toString('utf8'), remote: remote.toString('utf8'), localMissing: false, remoteMissing: false }],
    local,
    remote
  }
}

async function collectPayload(
  repo: string,
  phase: 'merge' | 'stash',
  op: ConflictOp,
  labels: { localLabel: string; remoteLabel: string }
): Promise<ConflictPayload> {
  const unmerged = await listUnmerged(repo)
  const files: ConflictFile[] = []
  const autoPaths: string[] = []
  for (const [path, stages] of unmerged) {
    const info = await inspectFile(repo, path, stages, phase)
    if (!info) {
      autoPaths.push(path)
      continue
    }
    files.push({ path, kind: info.kind, binary: info.binary, blocks: info.blocks, segments: info.segments, eol: info.eol })
  }
  if (autoPaths.length) {
    for (const p of autoPaths) await fs.rm(join(repo, p), { force: true })
    await runGit(repo, ['add', '-A', '--', ...autoPaths], { timeout: 30000, literal: true })
  }
  return { phase, op, localLabel: labels.localLabel, remoteLabel: labels.remoteLabel, files }
}

async function writeBuffer(fullPath: string, buf: Buffer): Promise<void> {
  await fs.mkdir(dirname(fullPath), { recursive: true })
  await fs.writeFile(fullPath, buf)
}

async function findAutopullStash(repo: string): Promise<string | null> {
  const r = await runGit(repo, ['stash', 'list', '--format=%gd%x1f%gs'], { timeout: 10000 })
  if (r.code !== 0) return null
  for (const line of r.stdout.split(/\r?\n/)) {
    const [ref, msg = ''] = line.split('\x1f')
    if (ref && msg.includes(STASH_MSG)) return ref
  }
  return null
}

async function dropAutopullStash(repo: string): Promise<void> {
  const ref = await findAutopullStash(repo)
  if (ref) await runGit(repo, ['stash', 'drop', ref], { timeout: 10000 })
}

async function dropStashRef(repo: string, ref: string): Promise<boolean> {
  if (!/^stash@\{\d+\}$/.test(ref)) return false
  const r = await runGit(repo, ['stash', 'list', '--format=%gd'], { timeout: 10000 })
  const refs = r.stdout.split(/\r?\n/).map((s) => s.trim())
  if (!refs.includes(ref)) return false
  const d = await runGit(repo, ['stash', 'drop', ref], { timeout: 10000 })
  return d.code === 0
}

async function hasUnmerged(repo: string): Promise<boolean> {
  const r = await runGit(repo, ['ls-files', '-u'], { timeout: 10000 })
  return r.code === 0 && r.stdout.trim().length > 0
}

async function pendingKind(repo: string): Promise<'merge' | 'revert' | 'cherry-pick' | 'rebase' | ''> {
  const g = await runGit(repo, ['rev-parse', '--absolute-git-dir'], { timeout: 5000 })
  if (g.code !== 0) return ''
  const dir = g.stdout.trim()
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

function opAbortArgs(op: ConflictOp): string[] | null {
  if (op === 'merge' || op === 'pull') return ['merge', '--abort']
  if (op === 'revert') return ['revert', '--abort']
  if (op === 'cherry') return ['cherry-pick', '--abort']
  return null
}

async function continueOp(repo: string, op: ConflictOp): Promise<GitResult> {
  const cmd = op === 'revert' ? 'revert' : op === 'cherry' ? 'cherry-pick' : ''
  if (!cmd) return runGit(repo, ['commit', '--no-edit'], { timeout: 60000 })
  const r = await runGit(repo, ['-c', 'core.editor=true', cmd, '--continue'], { timeout: 60000 })
  if (r.code === 0) return r
  const out = r.stdout + r.stderr
  if (/nothing to commit|is empty|empty commit/i.test(out)) {
    // 选择结果与原提交一致时不会产生空提交：跳过该次操作并清理状态
    const skip = await runGit(repo, [cmd, '--skip'], { timeout: 60000 })
    if (skip.code === 0) return skip
  }
  const fb = await runGit(repo, ['commit', '--no-edit'], { timeout: 60000 })
  return fb.code === 0 ? fb : r
}

async function abortSession(repo: string): Promise<ActionResult> {
  const s = session && session.repo === repo ? session : null
  if (!s) return { ok: true }
  let warning = ''
  if (s.phase === 'merge') {
    const args = opAbortArgs(s.op)
    let done = false
    if (args) {
      const ab = await runGit(repo, args, { timeout: 30000 })
      done = ab.code === 0
    }
    if (!done && s.preHead) {
      const rs = await runGit(repo, ['reset', '--hard', s.preHead], { timeout: 30000 })
      if (rs.code !== 0 && s.op !== 'stashpop') return { ok: false, error: errLine(rs) }
    }
  } else if (s.op === 'stashpop') {
    const rs = await runGit(repo, ['reset', '--hard', s.preHead || 'HEAD'], { timeout: 30000 })
    if (rs.code !== 0) return { ok: false, error: errLine(rs) }
  } else {
    const rs = await runGit(repo, ['reset', '--hard', s.preHead || 'HEAD'], { timeout: 30000 })
    if (rs.code !== 0) return { ok: false, error: errLine(rs) }
  }
  if (s.stashed) {
    const pop = await runGit(repo, ['stash', 'pop'], { timeout: 60000 })
    if (pop.code !== 0) warning = `恢复本地改动失败：${errLine(pop)}`
  }
  session = null
  return warning ? { ok: false, error: warning } : { ok: true }
}

async function clearSession(repo: string): Promise<ActionResult> {
  if (!session) return { ok: true }
  const r = await abortSession(repo)
  if (session) return { ok: false, error: r.error || '上一次冲突尚未处理' }
  return r
}

async function commitLabel(repo: string, hash: string): Promise<string> {
  const r = await runGit(repo, ['log', '-1', '--format=%h %s', hash], { timeout: 5000 })
  return r.code === 0 ? r.stdout.trim() || hash.slice(0, 7) : hash.slice(0, 7)
}

/** 拉取：脏工作区先自动 stash；冲突时返回逐块冲突数据，全部解决后再恢复本地改动 */
export async function pullAuto(repo: string): Promise<PullOutcome> {
  const pre = await clearSession(repo)
  if (!pre.ok) return { ok: false, error: pre.error || '上一次冲突尚未处理' }
  const preHead = await revParse(repo, 'HEAD')
  const stashBefore = await revParse(repo, 'refs/stash')
  let stashed = false
  const st = await runGit(repo, ['status', '--porcelain'], { timeout: 20000 })
  if (st.code !== 0) return { ok: false, error: errLine(st) }
  if (st.stdout.trim()) {
    const push = await runGit(repo, ['stash', 'push', '-u', '-m', STASH_MSG], { timeout: 60000 })
    if (push.code !== 0) {
      if (!/No local changes to save/i.test(push.stdout + push.stderr)) return { ok: false, error: errLine(push) }
    } else {
      const stashAfter = await revParse(repo, 'refs/stash')
      stashed = !!stashAfter && stashAfter !== stashBefore
    }
  }
  const restoreStash = async (): Promise<string> => {
    if (!stashed) return ''
    const pop = await runGit(repo, ['stash', 'pop'], { timeout: 60000 })
    if (pop.code === 0) return ''
    return errLine(pop, '恢复本地改动失败')
  }
  const pull = await runGit(repo, ['-c', 'merge.conflictStyle=diff3', '-c', 'pull.rebase=false', 'pull', '--no-rebase', '--ff', '--no-edit'], {
    timeout: 120000
  })
  if (await hasUnmerged(repo)) {
    session = { repo, op: 'pull', phase: 'merge', stashed, preHead, stashRef: null, autoClose: true }
    const { branch, upstream } = await readHeadInfo(repo)
    const payload = await collectPayload(repo, 'merge', 'pull', { localLabel: branch, remoteLabel: upstream || '远端' })
    if (payload.files.length) return { ok: false, needsResolve: payload, stashed }
    const commit = await runGit(repo, ['commit', '--no-edit'], { timeout: 60000 })
    if (commit.code !== 0) {
      session = null
      const restoreErr = await restoreStash()
      return { ok: false, error: errLine(commit) + (restoreErr ? `\n${restoreErr}` : '') }
    }
  } else if (pull.code !== 0) {
    const restoreErr = await restoreStash()
    return { ok: false, error: errLine(pull) + (restoreErr ? `\n${restoreErr}` : '') }
  }
  if (stashed) {
    const pop = await runGit(repo, ['stash', 'pop'], { timeout: 60000 })
    if (await hasUnmerged(repo)) {
      session = { repo, op: 'pull', phase: 'stash', stashed: true, preHead, stashRef: null, autoClose: true }
      const { branch, upstream } = await readHeadInfo(repo)
      const payload = await collectPayload(repo, 'stash', 'pull', { localLabel: branch, remoteLabel: upstream || '远端' })
      if (payload.files.length) return { ok: false, needsResolve: payload, stashed: true }
      await dropAutopullStash(repo)
    } else if (pop.code !== 0) {
      session = null
      return { ok: true, stashed: false, warning: `已拉取，但恢复本地改动失败：${errLine(pop)}` }
    }
  }
  session = null
  return { ok: true, stashed }
}

/** 合并分支：冲突时进入逐块解决流程 */
export async function mergeBranchAuto(repo: string, name: string): Promise<PullOutcome> {
  const pre = await clearSession(repo)
  if (!pre.ok) return { ok: false, error: pre.error || '上一次冲突尚未处理' }
  if (!name) return { ok: false, error: '分支名不能为空' }
  const preHead = await revParse(repo, 'HEAD')
  const { branch } = await readHeadInfo(repo)
  const r = await runGit(repo, ['-c', 'merge.conflictStyle=diff3', 'merge', '--no-edit', name], { timeout: 60000 })
  if (await hasUnmerged(repo)) {
    session = { repo, op: 'merge', phase: 'merge', stashed: false, preHead, stashRef: null, autoClose: true }
    const payload = await collectPayload(repo, 'merge', 'merge', { localLabel: branch, remoteLabel: name })
    if (payload.files.length) return { ok: false, needsResolve: payload }
    const commit = await runGit(repo, ['commit', '--no-edit'], { timeout: 60000 })
    session = null
    if (commit.code !== 0) return { ok: false, error: errLine(commit) }
    return { ok: true }
  }
  if (r.code !== 0) return { ok: false, error: errLine(r) }
  return { ok: true }
}

/** 撤销某次提交（revert）：冲突时进入逐块解决流程 */
export async function revertCommitAuto(repo: string, hash: string): Promise<PullOutcome> {
  const pre = await clearSession(repo)
  if (!pre.ok) return { ok: false, error: pre.error || '上一次冲突尚未处理' }
  if (!hash || !(await revParse(repo, hash))) return { ok: false, error: '提交不存在' }
  const preHead = await revParse(repo, 'HEAD')
  const { branch } = await readHeadInfo(repo)
  const label = await commitLabel(repo, hash)
  const r = await runGit(repo, ['-c', 'merge.conflictStyle=diff3', 'revert', '--no-edit', hash], { timeout: 60000 })
  if (await hasUnmerged(repo)) {
    session = { repo, op: 'revert', phase: 'merge', stashed: false, preHead, stashRef: null, autoClose: true }
    const payload = await collectPayload(repo, 'merge', 'revert', { localLabel: branch, remoteLabel: label })
    if (payload.files.length) return { ok: false, needsResolve: payload }
    const cont = await continueOp(repo, 'revert')
    session = null
    if (cont.code !== 0) return { ok: false, error: errLine(cont) }
    return { ok: true }
  }
  if (r.code !== 0) return { ok: false, error: errLine(r) }
  return { ok: true }
}

/** 拣选某次提交（cherry-pick）：冲突时进入逐块解决流程 */
export async function cherryPickAuto(repo: string, hash: string): Promise<PullOutcome> {
  const pre = await clearSession(repo)
  if (!pre.ok) return { ok: false, error: pre.error || '上一次冲突尚未处理' }
  if (!hash || !(await revParse(repo, hash))) return { ok: false, error: '提交不存在' }
  const preHead = await revParse(repo, 'HEAD')
  const { branch } = await readHeadInfo(repo)
  const label = await commitLabel(repo, hash)
  const r = await runGit(repo, ['-c', 'merge.conflictStyle=diff3', 'cherry-pick', hash], { timeout: 60000 })
  if (await hasUnmerged(repo)) {
    session = { repo, op: 'cherry', phase: 'merge', stashed: false, preHead, stashRef: null, autoClose: true }
    const payload = await collectPayload(repo, 'merge', 'cherry', { localLabel: branch, remoteLabel: label })
    if (payload.files.length) return { ok: false, needsResolve: payload }
    const cont = await continueOp(repo, 'cherry')
    session = null
    if (cont.code !== 0) return { ok: false, error: errLine(cont) }
    return { ok: true }
  }
  if (r.code !== 0) return { ok: false, error: errLine(r) }
  return { ok: true }
}

/** 取出手动 stash：冲突时进入逐块解决流程，解决后丢弃该 stash；取消时保留 stash */
export async function stashPopAuto(repo: string, ref: string): Promise<PullOutcome> {
  const pre = await clearSession(repo)
  if (!pre.ok) return { ok: false, error: pre.error || '上一次冲突尚未处理' }
  if (!/^stash@\{\d+\}$/.test(ref)) return { ok: false, error: '无效的 Stash 引用' }
  const list = await runGit(repo, ['stash', 'list', '--format=%gd'], { timeout: 10000 })
  if (!list.stdout.split(/\r?\n/).map((s) => s.trim()).includes(ref)) return { ok: false, error: '该 Stash 已不存在' }
  if (await hasUnmerged(repo)) return { ok: false, error: '当前有未解决的冲突，请先处理' }
  const preHead = await revParse(repo, 'HEAD')
  const { branch } = await readHeadInfo(repo)
  const r = await runGit(repo, ['-c', 'merge.conflictStyle=diff3', 'stash', 'pop', ref], { timeout: 60000 })
  if (await hasUnmerged(repo)) {
    session = { repo, op: 'stashpop', phase: 'stash', stashed: false, preHead, stashRef: ref, autoClose: true }
    const payload = await collectPayload(repo, 'stash', 'stashpop', { localLabel: ref, remoteLabel: branch })
    if (payload.files.length) return { ok: false, needsResolve: payload }
    await dropStashRef(repo, ref)
    session = null
    return { ok: true }
  }
  if (r.code !== 0) {
    session = null
    return { ok: false, error: errLine(r) }
  }
  return { ok: true }
}

/** 提交逐块选择结果；merge 阶段完成合并提交并恢复暂存，stash 阶段落盘后丢弃暂存 */
export async function resolvePull(repo: string, resolutions: FileResolution[]): Promise<PullOutcome> {
  if (!session || session.repo !== repo) return { ok: false, error: '没有待解决的冲突' }
  const phase = session.phase
  const unmerged = await listUnmerged(repo)
  const byPath = new Map(resolutions.map((r) => [r.path, r]))
  for (const path of unmerged.keys()) {
    if (!byPath.has(path)) return { ok: false, error: `还有冲突文件未处理：${path}` }
  }
  const written: string[] = []
  for (const res of resolutions) {
    const stages = unmerged.get(res.path)
    if (!stages) return { ok: false, error: `文件已不在冲突列表：${res.path}` }
    const info = await inspectFile(repo, res.path, stages, phase)
    if (!info) {
      await fs.rm(join(repo, res.path), { force: true })
      written.push(res.path)
      continue
    }
    if (res.content !== undefined && (info.kind === 'text' || info.kind === 'whole')) {
      let content = res.content
      if (info.kind === 'text') {
        const eol = (info.textContent ?? '').includes('\r\n') ? '\r\n' : '\n'
        content = content.replace(/\r\n/g, '\n').replace(/\n/g, eol)
      }
      const full = join(repo, res.path)
      await fs.mkdir(dirname(full), { recursive: true })
      await fs.writeFile(full, content, 'utf8')
      written.push(res.path)
      continue
    }
    if (res.choices.length !== info.blocks.length) return { ok: false, error: `冲突块数量不匹配：${res.path}` }
    const full = join(repo, res.path)
    if (info.kind === 'text') {
      const content = resolveTextMerge(info.textContent ?? '', res.choices, phase)
      if (content === null) return { ok: false, error: `冲突内容不匹配，请重新打开冲突面板：${res.path}` }
      await fs.mkdir(dirname(full), { recursive: true })
      await fs.writeFile(full, content, 'utf8')
    } else if (info.kind === 'whole') {
      const b = info.blocks[0]
      const c = res.choices[0]
      let text: string
      if (c === 'smart') {
        const merged = b.base !== undefined ? smartMergeBlock(b.base, b.local, b.remote) : null
        if (merged === null) return { ok: false, error: `该冲突块不支持智能合并：${res.path}` }
        text = merged
      } else {
        text = c === 'local' ? b.local : c === 'remote' ? b.remote : joinUnion(b.local, b.remote)
      }
      await fs.mkdir(dirname(full), { recursive: true })
      await fs.writeFile(full, text, 'utf8')
    } else if (info.kind === 'deleted-local') {
      if (res.choices[0] === 'local') await fs.rm(full, { force: true })
      else await writeBuffer(full, info.remote!)
    } else if (info.kind === 'deleted-remote') {
      if (res.choices[0] === 'remote') await fs.rm(full, { force: true })
      else await writeBuffer(full, info.local!)
    } else {
      const c = res.choices[0]
      if (c === 'both' || c === 'smart') return { ok: false, error: `二进制文件不支持该合并方式：${res.path}` }
      const buf = c === 'local' ? info.local : info.remote
      if (buf) await writeBuffer(full, buf)
      else await fs.rm(full, { force: true })
    }
    written.push(res.path)
  }
  if (written.length) {
    const add = await runGit(repo, ['add', '-A', '--', ...written], { timeout: 30000, literal: true })
    if (add.code !== 0) return { ok: false, error: errLine(add) }
  }
  if (await hasUnmerged(repo)) {
    const left = await listUnmerged(repo)
    return { ok: false, error: `仍有未解决的冲突：${Array.from(left.keys())[0] ?? ''}` }
  }
  if (phase === 'merge') {
    const commit = await continueOp(repo, session.op)
    if (commit.code !== 0) return { ok: false, error: errLine(commit) }
    if (session.stashed) {
      const pop = await runGit(repo, ['stash', 'pop'], { timeout: 60000 })
      if (await hasUnmerged(repo)) {
        session.phase = 'stash'
        const { branch, upstream } = await readHeadInfo(repo)
        const payload = await collectPayload(repo, 'stash', 'pull', { localLabel: branch, remoteLabel: upstream || '远端' })
        if (payload.files.length) return { ok: false, needsResolve: payload, stashed: true }
        await dropAutopullStash(repo)
      } else if (pop.code !== 0) {
        session = null
        return { ok: true, warning: `已合并，但恢复本地改动失败：${errLine(pop)}` }
      }
    }
    session = null
    return { ok: true }
  }
  if (session.stashRef) await dropStashRef(repo, session.stashRef)
  else await dropAutopullStash(repo)
  session = null
  return { ok: true }
}

/** 取消当前冲突处理：回到操作前状态并恢复本地改动 */
export async function abortPull(repo: string): Promise<ActionResult> {
  return abortSession(repo)
}

/** 关闭 / 切换仓库时：仅自动回滚由应用发起的未完成会话，不打断用户手动留下的合并状态 */
export async function abortForClose(repo: string): Promise<ActionResult> {
  if (!session || session.repo !== repo || !session.autoClose) return { ok: true }
  return abortSession(repo)
}

/** 对仓库中已有的未完成操作（如命令行触发的合并）打开逐块解决 */
export async function pendingSession(repo: string): Promise<PullOutcome> {
  const pre = await clearSession(repo)
  if (!pre.ok) return { ok: false, error: pre.error || '上一次冲突尚未处理' }
  const kind = await pendingKind(repo)
  if (!kind) return { ok: false, error: '没有进行中的合并或撤销操作' }
  if (kind === 'rebase') return { ok: false, error: '变基冲突暂不支持在应用内解决，请继续或放弃变基' }
  const op: ConflictOp = kind === 'cherry-pick' ? 'cherry' : kind === 'merge' ? 'merge' : 'revert'
  const preHead = await revParse(repo, 'HEAD')
  const { branch } = await readHeadInfo(repo)
  let remoteLabel = kind === 'merge' ? '待合并分支' : '待处理提交'
  if (kind === 'merge') {
    const g = await runGit(repo, ['rev-parse', '--absolute-git-dir'], { timeout: 5000 })
    if (g.code === 0) {
      try {
        const msg = await fs.readFile(join(g.stdout.trim(), 'MERGE_MSG'), 'utf8')
        const m = msg.split(/\r?\n/)[0]?.match(/'([^']+)'/)
        if (m && m[1]) remoteLabel = m[1]
      } catch {
        /* keep fallback */
      }
    }
  } else {
    const headRef = kind === 'cherry-pick' ? 'CHERRY_PICK_HEAD' : 'REVERT_HEAD'
    remoteLabel = await commitLabel(repo, headRef)
  }
  session = { repo, op, phase: 'merge', stashed: false, preHead, stashRef: null, autoClose: false }
  const payload = await collectPayload(repo, 'merge', op, { localLabel: branch, remoteLabel })
  if (!payload.files.length) {
    session = null
    return { ok: false, error: '没有需要解决的冲突，可直接完成或放弃该操作' }
  }
  return { ok: false, needsResolve: payload }
}

/** 手动解决完冲突后，完成仓库中现有的合并 / 撤销 / 拣选操作 */
export async function finishPending(repo: string): Promise<ActionResult> {
  const kind = await pendingKind(repo)
  if (!kind) return { ok: false, error: '没有进行中的操作' }
  if (await hasUnmerged(repo)) return { ok: false, error: '还有未解决的冲突' }
  if (kind === 'rebase') return { ok: false, error: '变基暂不支持在应用内继续，请放弃变基或在命令行处理' }
  const op: ConflictOp = kind === 'cherry-pick' ? 'cherry' : kind === 'merge' ? 'merge' : 'revert'
  const r = op === 'merge' ? await runGit(repo, ['commit', '--no-edit'], { timeout: 60000 }) : await continueOp(repo, op)
  if (r.code !== 0) return { ok: false, error: errLine(r) }
  if (session && session.repo === repo) session = null
  return { ok: true }
}

/** 放弃仓库中现有的合并 / 撤销 / 拣选 / 变基操作 */
export async function abortPending(repo: string): Promise<ActionResult> {
  if (session && session.repo === repo) return abortSession(repo)
  const kind = await pendingKind(repo)
  if (!kind) return { ok: true }
  const args =
    kind === 'merge'
      ? ['merge', '--abort']
      : kind === 'revert'
        ? ['revert', '--abort']
        : kind === 'cherry-pick'
          ? ['cherry-pick', '--abort']
          : ['rebase', '--abort']
  const r = await runGit(repo, args, { timeout: 30000 })
  if (r.code !== 0) return { ok: false, error: errLine(r) }
  return { ok: true }
}