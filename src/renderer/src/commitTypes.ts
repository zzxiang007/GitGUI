export interface CommitType {
  code: string
  label: string
  color: string
  bg: string
}

const CHIP_BG = 'var(--chip-bg)'
const CHIP_INK = 'var(--chip-ink)'

export const COMMIT_TYPES: CommitType[] = [
  { code: 'feat', label: '新功能', color: 'var(--type-feat)', bg: CHIP_BG },
  { code: 'docs', label: '文档', color: 'var(--type-docs)', bg: CHIP_BG },
  { code: 'refactor', label: '重构', color: 'var(--type-refactor)', bg: CHIP_BG },
  { code: 'test', label: '测试', color: 'var(--type-test)', bg: CHIP_BG },
  { code: 'ci', label: '持续集成', color: 'var(--type-ci)', bg: CHIP_BG },
  { code: 'revert', label: '回滚', color: 'var(--type-revert)', bg: CHIP_BG },
  { code: 'fix', label: '修复', color: 'var(--type-fix)', bg: CHIP_BG },
  { code: 'style', label: '样式', color: 'var(--type-style)', bg: CHIP_BG },
  { code: 'perf', label: '性能', color: 'var(--type-perf)', bg: CHIP_BG },
  { code: 'build', label: '构建', color: 'var(--type-build)', bg: CHIP_BG },
  { code: 'chore', label: '杂项', color: 'var(--type-chore)', bg: CHIP_BG }
]

/** 拆出已识别的类型前缀，未识别时 code 为 null 并原样返回 subject */
export function splitTypePrefix(subject: string): { code: string | null; text: string } {
  const m = subject.match(/^([a-zA-Z]+)(?:\([^)]*\))?!?:\s+([\s\S]*)$/)
  if (!m) return { code: null, text: subject }
  const code = m[1].toLowerCase()
  if (!COMMIT_TYPES.some((t) => t.code === code)) return { code: null, text: subject }
  return { code, text: m[2] }
}

export function typeColor(type: string): string {
  return COMMIT_TYPES.find((t) => t.code === type)?.color ?? 'var(--type-unknown)'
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
  return { color: t.color, background: `color-mix(in srgb, ${t.color} 14%, var(--surface))` }
}