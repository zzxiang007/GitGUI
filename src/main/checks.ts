import { spawn } from 'node:child_process'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import type { PrecommitReport, PrecommitStep, PrecommitStepId, PrecommitStepStatus } from '@shared/types'

interface ToolCommand {
  cmd: string
  args: string[]
  shell: boolean
}

interface CheckDef {
  id: PrecommitStepId
  label: string
  command: string
  tool: ToolCommand
  timeoutMs: number
}

interface ToolResult {
  code: number
  output: string
  timedOut?: boolean
  spawnError?: boolean
}

interface RunOptions {
  skipFormat?: boolean
}

async function exists(path: string): Promise<boolean> {
  try {
    await fs.access(path)
    return true
  } catch {
    return false
  }
}

function cleanOutput(raw: string): string {
  const text = raw.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').replace(/\r\n/g, '\n')
  const lines = text
    .split('\n')
    .map((l) => l.trimEnd())
    .filter((l) => l.trim().length > 0)
  return lines.slice(-20).join('\n').slice(-4000)
}

function looksUnavailable(r: ToolResult): boolean {
  if (r.spawnError || r.code === 127 || r.code === 9009) return true
  const head = r.output.split('\n').slice(0, 3).join('\n')
  return /is not recognized as an internal or external command|不是内部或外部命令|command not found|Command ".*" not found|ENOENT/i.test(
    head
  )
}

function runTool(tool: ToolCommand, cwd: string, timeoutMs: number): Promise<ToolResult> {
  return new Promise((resolve) => {
    let child: ReturnType<typeof spawn>
    let output = ''
    let settled = false
    let timedOut = false
    const append = (chunk: Buffer): void => {
      output += chunk.toString('utf8')
      if (output.length > 200_000) output = output.slice(-120_000)
    }
    const finish = (r: ToolResult): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(r)
    }
    try {
      child = spawn(tool.cmd, tool.args, {
        cwd,
        shell: tool.shell,
        windowsHide: true,
        env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0' }
      })
    } catch (e) {
      resolve({ code: -1, output: String((e as Error)?.message ?? e), spawnError: true })
      return
    }
    const timer = setTimeout(() => {
      timedOut = true
      try {
        if (process.platform === 'win32' && child.pid) {
          spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true })
        } else {
          child.kill('SIGKILL')
        }
      } catch {
        /* 进程可能已结束 */
      }
      finish({ code: -1, output, timedOut: true })
    }, timeoutMs)
    child.stdout?.on('data', append)
    child.stderr?.on('data', append)
    child.on('error', (err) => finish({ code: -1, output: err.message, spawnError: true }))
    child.on('close', (code) => finish({ code: code ?? -1, output, timedOut }))
  })
}

async function detectNodeChecks(repoPath: string): Promise<CheckDef[]> {
  let scripts: Record<string, string> = {}
  try {
    const raw = (await fs.readFile(join(repoPath, 'package.json'), 'utf8')).replace(/^\uFEFF/, '')
    const pkg = JSON.parse(raw) as { scripts?: Record<string, string> }
    if (pkg.scripts && typeof pkg.scripts === 'object') scripts = pkg.scripts
  } catch {
    return []
  }
  const has = (name: string): boolean => typeof scripts[name] === 'string' && scripts[name].trim().length > 0

  let manager = 'npm'
  if (await exists(join(repoPath, 'pnpm-lock.yaml'))) manager = 'pnpm'
  else if (await exists(join(repoPath, 'yarn.lock'))) manager = 'yarn'
  else if ((await exists(join(repoPath, 'bun.lockb'))) || (await exists(join(repoPath, 'bun.lock')))) manager = 'bun'
  else if (await exists(join(repoPath, 'package-lock.json'))) manager = 'npm'

  const pick = (candidates: string[]): string | null => candidates.find(has) ?? null
  const defs: CheckDef[] = []
  const formatScript = pick(['format', 'format:fix', 'fmt', 'fmt:fix'])
  const lintScript = pick(['lint'])
  const typeScript = pick(['typecheck', 'type-check', 'check:type'])
  const shell = process.platform === 'win32'
  const make = (
    id: PrecommitStepId,
    label: string,
    script: string,
    timeoutMs: number
  ): CheckDef => ({
    id,
    label,
    command: `${manager} run ${script}`,
    tool: { cmd: manager, args: ['run', script], shell },
    timeoutMs
  })
  if (formatScript) defs.push(make('format', '格式化', formatScript, 120_000))
  if (lintScript) defs.push(make('lint', '代码检查', lintScript, 180_000))
  if (typeScript) defs.push(make('typecheck', '类型检查', typeScript, 180_000))
  return defs
}

async function detectFlutterChecks(repoPath: string, stagedPaths: string[]): Promise<CheckDef[]> {
  const defs: CheckDef[] = []
  const dartFiles: string[] = []
  for (const p of stagedPaths) {
    if (!p.endsWith('.dart')) continue
    if (await exists(join(repoPath, p))) dartFiles.push(p)
  }
  if (dartFiles.length) {
    defs.push({
      id: 'format',
      label: '格式化',
      command: `dart format（${dartFiles.length} 个文件）`,
      tool: { cmd: 'dart', args: ['format', ...dartFiles], shell: false },
      timeoutMs: 120_000
    })
  }
  defs.push({
    id: 'lint',
    label: '代码检查',
    command: 'flutter analyze',
    tool: { cmd: 'flutter', args: ['analyze'], shell: process.platform === 'win32' },
    timeoutMs: 180_000
  })
  return defs
}

async function detectChecks(repoPath: string, stagedPaths: string[]): Promise<CheckDef[]> {
  if (await exists(join(repoPath, 'pubspec.yaml'))) return detectFlutterChecks(repoPath, stagedPaths)
  if (await exists(join(repoPath, 'package.json'))) return detectNodeChecks(repoPath)
  return []
}

function toStep(def: CheckDef, status: PrecommitStepStatus, output = ''): PrecommitStep {
  return { id: def.id, label: def.label, command: def.command, status, output }
}

/** 检测项目脚本并依次执行格式化 / 代码检查 / 类型检查；失败阻断提交，工具缺失或超时则明确标记跳过 */
export async function runPrecommitChecks(
  repoPath: string,
  stagedPaths: string[],
  opts: RunOptions = {},
  onProgress?: (step: PrecommitStep) => void
): Promise<PrecommitReport> {
  let defs: CheckDef[]
  try {
    defs = await detectChecks(repoPath, stagedPaths)
  } catch {
    defs = []
  }
  const steps: PrecommitStep[] = []
  for (const def of defs) {
    if (def.id === 'format' && opts.skipFormat) {
      const step = toStep(def, 'skip', '存在部分暂存的文件，已跳过自动格式化，避免把未暂存改动带入提交')
      steps.push(step)
      onProgress?.(step)
      continue
    }
    onProgress?.(toStep(def, 'running'))
    const r = await runTool(def.tool, repoPath, def.timeoutMs)
    const out = cleanOutput(r.output)
    let step: PrecommitStep
    if (r.timedOut) {
      step = toStep(def, 'skip', `执行超时（${Math.round(def.timeoutMs / 1000)} 秒），已跳过${out ? `\n${out}` : ''}`)
    } else if (r.code === 0) {
      step = toStep(def, 'pass')
    } else if (looksUnavailable(r)) {
      step = toStep(def, 'skip', `未找到可用命令，已跳过${out ? `\n${out}` : ''}`)
    } else {
      step = toStep(def, 'fail', out || `退出码 ${r.code}`)
    }
    steps.push(step)
    onProgress?.(step)
  }
  return { ok: steps.every((s) => s.status !== 'fail'), steps }
}