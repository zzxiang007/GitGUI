export interface GraphCommit {
  hash: string
  parents: string[]
}

export interface GraphRow {
  hash: string
  lane: number
  color: string
  before: (string | null)[]
  after: (string | null)[]
  beforeColors: string[]
  afterColors: string[]
  inLanes: number[]
  outLanes: number[]
}

export interface GraphLayout {
  rows: GraphRow[]
  lanes: number
}

export interface GraphGeom {
  paths: { d: string; color: string }[]
  nodeX: number
  nodeY: number
  nodeColor: string
  /** 本行所有分支线（含穿行线）横向占据到的最右位置，用于让文案对齐到最近的分支线之后 */
  maxX: number
}

export const LANE_W = 12
export const ROW_H = 46

const PALETTE = [
  'var(--graph-0)',
  'var(--graph-1)',
  'var(--graph-2)',
  'var(--graph-3)',
  'var(--graph-4)',
  'var(--graph-5)',
  'var(--graph-6)'
]

function pickColor(colors: string[]): string {
  const used = new Set(colors.filter(Boolean))
  return PALETTE.find((c) => !used.has(c)) ?? PALETTE[colors.length % PALETTE.length]
}

export function layoutGraph(commits: GraphCommit[]): GraphLayout {
  const present = new Set(commits.map((c) => c.hash))
  const lanes: (string | null)[] = []
  const colors: string[] = []
  const rows: GraphRow[] = []
  let laneCount = 1

  for (const c of commits) {
    let lane = lanes.indexOf(c.hash)
    if (lane === -1) {
      lane = lanes.indexOf(null)
      if (lane === -1) {
        lane = lanes.length
        lanes.push(null)
        colors.push('')
      }
      lanes[lane] = c.hash
      colors[lane] = pickColor(colors)
    }
    const color = colors[lane] || PALETTE[0]
    const before = lanes.slice()
    const beforeColors = colors.slice()
    const inLanes: number[] = []
    for (let i = 0; i < lanes.length; i++) {
      if (lanes[i] === c.hash) {
        inLanes.push(i)
        lanes[i] = null
        colors[i] = ''
      }
    }
    const outLanes: number[] = []
    const parents = c.parents.filter((p) => present.has(p))
    for (let k = 0; k < parents.length; k++) {
      const p = parents[k]
      let slot = lanes.indexOf(p)
      if (slot === -1) {
        if (k === 0 && lanes[lane] === null) slot = lane
        else {
          slot = lanes.indexOf(null)
          if (slot === -1) {
            slot = lanes.length
            lanes.push(null)
            colors.push('')
          }
        }
        lanes[slot] = p
        colors[slot] = slot === lane ? color : pickColor(colors)
      }
      if (!outLanes.includes(slot)) outLanes.push(slot)
    }
    while (lanes.length && lanes[lanes.length - 1] === null) {
      lanes.pop()
      colors.pop()
    }
    const after = lanes.slice()
    const afterColors = colors.slice()
    laneCount = Math.max(laneCount, before.length, after.length, lane + 1)
    rows.push({ hash: c.hash, lane, color, before, after, beforeColors, afterColors, inLanes, outLanes })
  }
  return { rows, lanes: laneCount }
}

export function graphGeometry(row: GraphRow, laneW = LANE_W, rowH = ROW_H): GraphGeom {
  const x = (i: number): number => i * laneW + laneW / 2
  const mid = rowH / 2
  const paths: { d: string; color: string }[] = []
  const inSet = new Set(row.inLanes)

  const nodeX = x(row.lane)
  let maxX = nodeX
  const c1 = mid * 0.4
  const c2 = mid * 0.4
  for (let i = 0; i < row.before.length; i++) {
    const hash = row.before[i]
    if (!hash || inSet.has(i)) continue
    if (row.after[i] === hash) {
      maxX = Math.max(maxX, x(i))
      paths.push({ d: `M ${x(i)} 0 L ${x(i)} ${rowH}`, color: row.beforeColors[i] || row.color })
    }
  }

  for (const i of row.inLanes) {
    if (i === row.lane) {
      paths.push({ d: `M ${nodeX} 0 L ${nodeX} ${mid}`, color: row.beforeColors[i] || row.color })
    } else {
      const xi = x(i)
      maxX = Math.max(maxX, xi)
      paths.push({ d: `M ${xi} 0 C ${xi} ${c1}, ${nodeX} ${c2}, ${nodeX} ${mid}`, color: row.beforeColors[i] || row.color })
    }
  }

  const down = rowH - mid
  const d1 = mid + down * 0.4
  const d2 = mid + down * 0.4
  for (const j of row.outLanes) {
    const xj = x(j)
    const color = j === row.lane ? row.color : row.afterColors[j] || row.color
    if (j === row.lane) {
      paths.push({ d: `M ${nodeX} ${mid} L ${nodeX} ${rowH}`, color })
    } else {
      maxX = Math.max(maxX, xj)
      paths.push({ d: `M ${nodeX} ${mid} C ${nodeX} ${d1}, ${xj} ${d2}, ${xj} ${rowH}`, color })
    }
  }

  return { paths, nodeX, nodeY: mid, nodeColor: row.color, maxX }
}