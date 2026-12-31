import { invoke } from '@tauri-apps/api/core'

type GitPriority = 'high' | 'low'

interface GitJob {
  cmd: string
  args?: Record<string, unknown>
  resolve: (value: unknown) => void
  reject: (reason: unknown) => void
}

const MAX_HIGH = 2
const MAX_LOW = 1
const highQueue: GitJob[] = []
const lowQueue: GitJob[] = []
let activeHigh = 0
let activeLow = 0
let backgroundDepth = 0

/** 在后台预取上下文中调用 API；只有同步发起的调用会被视为低优先级 */
export function runBackground<T>(fn: () => Promise<T>): Promise<T> {
  backgroundDepth++
  try {
    return fn()
  } finally {
    backgroundDepth--
  }
}

/** 取消尚未开始的后台预取，已发出的请求由调用方通过代次丢弃结果 */
export function cancelLowPriority(): void {
  if (!lowQueue.length) return
  const jobs = lowQueue.splice(0, lowQueue.length)
  for (const job of jobs) job.reject(new Error('后台请求已取消'))
}

function normalizeError(e: unknown): Error {
  if (e instanceof Error) return e
  return new Error(typeof e === 'string' ? e : JSON.stringify(e))
}

function pump(): void {
  while (activeHigh < MAX_HIGH && highQueue.length) start(highQueue.shift()!, 'high')
  if (activeHigh === 0 && highQueue.length === 0 && activeLow < MAX_LOW && lowQueue.length) {
    start(lowQueue.shift()!, 'low')
  }
}

function start(job: GitJob, priority: GitPriority): void {
  if (priority === 'high') activeHigh++
  else activeLow++
  invoke<unknown>(job.cmd, job.args)
    .then(job.resolve, (e) => job.reject(normalizeError(e)))
    .finally(() => {
      if (priority === 'high') activeHigh--
      else activeLow--
      pump()
    })
}

/** 所有 git_* 命令走统一队列：用户前台操作优先，后台预取仅在空闲时单并发执行 */
export function gitCall<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const priority: GitPriority = backgroundDepth > 0 ? 'low' : 'high'
  if (priority === 'high') cancelLowPriority()
  const promise = new Promise<T>((resolve, reject) => {
    const job: GitJob = { cmd, args, resolve: resolve as (value: unknown) => void, reject }
    if (priority === 'high') highQueue.push(job)
    else lowQueue.push(job)
    pump()
  })
  if (priority === 'low') promise.catch(() => {})
  return promise
}
