interface LineEdit {
  start: number
  end: number
  repl: string[]
}

const MAX_LINES = 300

function splitLines(text: string): string[] {
  return text === '' ? [] : text.split('\n')
}

/** 基于 LCS 求把 base 变成 side 需要替换的行区间（区间互不重叠、按位置升序） */
function diffEdits(base: string[], side: string[]): LineEdit[] {
  const n = base.length
  const m = side.length
  const w = m + 1
  const dp = new Int32Array((n + 1) * w)
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i * w + j] =
        base[i] === side[j]
          ? dp[(i + 1) * w + j + 1] + 1
          : Math.max(dp[(i + 1) * w + j], dp[i * w + j + 1])
    }
  }
  const matches: [number, number][] = []
  let i = 0
  let j = 0
  while (i < n && j < m) {
    if (base[i] === side[j]) {
      matches.push([i, j])
      i++
      j++
    } else if (dp[(i + 1) * w + j] >= dp[i * w + j + 1]) {
      i++
    } else {
      j++
    }
  }
  const edits: LineEdit[] = []
  let pb = 0
  let ps = 0
  for (const [b, s] of matches) {
    if (b > pb || s > ps) edits.push({ start: pb, end: b, repl: side.slice(ps, s) })
    pb = b + 1
    ps = s + 1
  }
  if (pb < n || ps < m) edits.push({ start: pb, end: n, repl: side.slice(ps, m) })
  return edits
}

function sameEdit(a: LineEdit, b: LineEdit): boolean {
  return (
    a.start === b.start &&
    a.end === b.end &&
    a.repl.length === b.repl.length &&
    a.repl.every((x, k) => x === b.repl[k])
  )
}

/**
 * 行级三方合并：把本地与远端各自对祖先的改动按行区间拼接。
 * 仅当两边都改了内容、且改动区间互不重叠（允许相邻行各自修改）时返回合并文本，否则返回 null。
 */
export function smartMergeBlock(base: string, local: string, remote: string): string | null {
  const b = splitLines(base)
  const l = splitLines(local)
  const r = splitLines(remote)
  if (b.length > MAX_LINES || l.length > MAX_LINES || r.length > MAX_LINES) return null
  const localEdits = diffEdits(b, l)
  const remoteEdits = diffEdits(b, r)
  if (!localEdits.length || !remoteEdits.length) return null

  const merged: LineEdit[] = []
  const usedRemote = new Set<number>()
  for (const e of localEdits) {
    merged.push(e)
    const idx = remoteEdits.findIndex((x, k) => !usedRemote.has(k) && sameEdit(e, x))
    if (idx >= 0) usedRemote.add(idx)
  }
  for (let k = 0; k < remoteEdits.length; k++) {
    if (!usedRemote.has(k)) merged.push(remoteEdits[k])
  }

  for (let a = 0; a < merged.length; a++) {
    for (let c = a + 1; c < merged.length; c++) {
      const x = merged[a]
      const y = merged[c]
      // 两条替换区间相交，或同一位置各自插入不同内容：无法安全合并
      if (Math.max(x.start, y.start) < Math.min(x.end, y.end)) return null
      if (x.start === x.end && y.start === y.end && x.start === y.start) return null
    }
  }

  merged.sort((x, y) => {
    if (x.start !== y.start) return x.start - y.start
    const xi = x.start === x.end ? 0 : 1
    const yi = y.start === y.end ? 0 : 1
    return xi - yi
  })

  const out: string[] = []
  let cur = 0
  for (const e of merged) {
    if (e.start < cur) return null
    for (let k = cur; k < e.start; k++) out.push(b[k])
    for (const line of e.repl) out.push(line)
    cur = e.end
  }
  for (let k = cur; k < b.length; k++) out.push(b[k])
  return out.join('\n')
}