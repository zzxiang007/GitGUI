export interface CommitType {
  code: string
  label: string
  color: string
  bg: string
}

const CHIP_BG = '#f2f2f4'
const CHIP_INK = '#3c3c41'

export const COMMIT_TYPES: CommitType[] = [
  { code: 'feat', label: '新功能', color: '#248a3d', bg: CHIP_BG },
  { code: 'docs', label: '文档', color: '#0066cc', bg: CHIP_BG },
  { code: 'refactor', label: '重构', color: '#b25000', bg: CHIP_BG },
  { code: 'test', label: '测试', color: '#8944ab', bg: CHIP_BG },
  { code: 'ci', label: '持续集成', color: '#007c89', bg: CHIP_BG },
  { code: 'revert', label: '回滚', color: '#d1382e', bg: CHIP_BG },
  { code: 'fix', label: '修复', color: '#d1382e', bg: CHIP_BG },
  { code: 'style', label: '样式', color: '#6e6e73', bg: CHIP_BG },
  { code: 'perf', label: '性能', color: '#b25000', bg: CHIP_BG },
  { code: 'build', label: '构建', color: '#8e5a2b', bg: CHIP_BG },
  { code: 'chore', label: '杂项', color: '#6e6e73', bg: CHIP_BG }
]

export const TYPE_PREFIX_RE = /^[a-zA-Z]+(\([^)]*\))?!?:\s*/

export function currentTypeOf(title: string): string | null {
  const m = title.match(/^([a-zA-Z]+)(?:\([^)]*\))?!?:\s/)
  if (!m) return null
  const code = m[1].toLowerCase()
  return COMMIT_TYPES.some((t) => t.code === code) ? code : null
}

/** 拆出已识别的类型前缀，未识别时 code 为 null 并原样返回 subject */
export function splitTypePrefix(subject: string): { code: string | null; text: string } {
  const m = subject.match(/^([a-zA-Z]+)(?:\([^)]*\))?!?:\s+([\s\S]*)$/)
  if (!m) return { code: null, text: subject }
  const code = m[1].toLowerCase()
  if (!COMMIT_TYPES.some((t) => t.code === code)) return { code: null, text: subject }
  return { code, text: m[2] }
}

export function typeColor(type: string): string {
  return COMMIT_TYPES.find((t) => t.code === type)?.color ?? '#8b9199'
}

export interface StyledSubject {
  code: string
  scope: string
  text: string
}

/** 拆出类型、可选的模块标记与正文，保留模块原文供历史列表着色展示 */
export function splitStyledSubject(subject: string): StyledSubject | null {
  const m = subject.match(/^([a-zA-Z]+)((?:\([^)]*\))?!?):\s*(\S[\s\S]*)$/)
  if (!m) return null
  const code = m[1].toLowerCase()
  if (!COMMIT_TYPES.some((t) => t.code === code)) return null
  return { code, scope: `${m[2]}:`, text: m[3].trimEnd() }
}

export function typeStyle(type: string): Record<string, string> {
  const t = COMMIT_TYPES.find((x) => x.code === type)
  if (!t) return { color: CHIP_INK, background: CHIP_BG }
  return { color: t.color, background: `color-mix(in srgb, ${t.color} 13%, white)` }
}