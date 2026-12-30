import type { CSSProperties } from 'vue'

const AVATAR_COLORS = ['#0a66c2', '#1f8a3b', '#8e44ad', '#b25000', '#007c89', '#bf3b5b', '#4f5bd5']

/** 根据姓名生成稳定的柔和头像配色 */
export function avatarStyle(name: string): CSSProperties {
  const s = name || '?'
  let h = 0
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0
  const c = AVATAR_COLORS[h % AVATAR_COLORS.length]
  return { background: hexToRgba(c, 0.13), color: c }
}

export function avatarInitial(name: string): string {
  const s = (name || '?').trim()
  return (s[0] ?? '?').toUpperCase()
}

function hexToRgba(hex: string, a: number): string {
  const n = parseInt(hex.slice(1), 16)
  const r = (n >> 16) & 255
  const g = (n >> 8) & 255
  const b = n & 255
  return `rgba(${r}, ${g}, ${b}, ${a})`
}