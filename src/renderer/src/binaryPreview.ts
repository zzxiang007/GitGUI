export type BinaryPreviewKind = 'image' | 'pdf' | 'audio' | 'video' | 'other'

export interface BinarySource {
  path: string
  staged?: boolean
  untracked?: boolean
  hash?: string
}

const IMAGE_EXT = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'ico', 'svg', 'avif'])
const AUDIO_EXT = new Set(['mp3', 'wav', 'ogg', 'm4a', 'aac', 'flac'])
const VIDEO_EXT = new Set(['mp4', 'webm', 'mov', 'm4v', 'ogv'])

function extension(path: string): string {
  const name = path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1)
  const dot = name.lastIndexOf('.')
  return dot < 0 ? '' : name.slice(dot + 1).toLowerCase()
}

export function binaryPreviewKind(path: string): BinaryPreviewKind {
  const ext = extension(path)
  if (IMAGE_EXT.has(ext)) return 'image'
  if (ext === 'pdf') return 'pdf'
  if (AUDIO_EXT.has(ext)) return 'audio'
  if (VIDEO_EXT.has(ext)) return 'video'
  return 'other'
}

export function binaryPreviewUrl(src: BinarySource): string {
  const base = '__TAURI_INTERNALS__' in window ? 'http://gitgui.localhost/media' : 'gitgui://media'
  if (src.hash) {
    return `${base}/commit/${encodeURIComponent(src.hash)}/${encodeURIComponent(src.path)}`
  }
  return `${base}/work/${encodeURIComponent(src.path)}?staged=${src.staged ? 1 : 0}`
}