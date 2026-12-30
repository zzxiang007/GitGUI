import type { CSSProperties } from 'vue'

const AVATAR_COLORS = [
  'var(--avatar-0)',
  'var(--avatar-1)',
  'var(--avatar-2)',
  'var(--avatar-3)',
  'var(--avatar-4)',
  'var(--avatar-5)',
  'var(--avatar-6)'
]

/** 根据姓名生成稳定的柔和头像配色 */
export function avatarStyle(name: string): CSSProperties {
  const s = name || '?'
  let h = 0
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0
  const c = AVATAR_COLORS[h % AVATAR_COLORS.length]
  return { background: `color-mix(in srgb, ${c} var(--avatar-tint), transparent)`, color: c }
}

export function avatarInitial(name: string): string {
  const s = (name || '?').trim()
  return (s[0] ?? '?').toUpperCase()
}