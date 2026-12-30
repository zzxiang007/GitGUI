import { protocol } from 'electron'
import { extname } from 'node:path'
import * as git from './git'

const MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
  '.svg': 'image/svg+xml',
  '.avif': 'image/avif',
  '.pdf': 'application/pdf',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.flac': 'audio/flac',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.m4v': 'video/x-m4v',
  '.ogv': 'video/ogg'
}

function mimeForPath(path: string): string | null {
  return MIME[extname(path).toLowerCase()] ?? null
}

function notFound(): Response {
  return new Response('Not found', { status: 404 })
}

/** 仅向渲染层提供当前仓库内的媒体文件或指定提交中的 blob */
export function registerMediaProtocol(getRepo: () => string | null): void {
  protocol.handle('gitgui', async (request) => {
    const repo = getRepo()
    if (!repo) return notFound()
    let url: URL
    try {
      url = new URL(request.url)
    } catch {
      return new Response('Bad request', { status: 400 })
    }
    if (url.hostname !== 'media') return notFound()

    const parts = url.pathname.replace(/^\/+/, '').split('/')
    const mode = parts[0]
    let hash: string | undefined
    let rawPath: string
    if (mode === 'commit') {
      hash = decodeURIComponent(parts[1] ?? '')
      rawPath = parts.slice(2).join('/')
    } else if (mode === 'work') {
      rawPath = parts.slice(1).join('/')
    } else {
      return notFound()
    }
    let relPath: string
    try {
      relPath = decodeURIComponent(rawPath)
    } catch {
      return new Response('Bad request', { status: 400 })
    }
    if (!relPath) return notFound()
    const mime = mimeForPath(relPath)
    if (!mime) return new Response('Unsupported', { status: 415 })

    const staged = url.searchParams.get('staged') === '1'
    const buf = await git.readPreviewFile(repo, relPath, { staged, hash }).catch(() => null)
    if (!buf) return notFound()
    return new Response(new Uint8Array(buf), {
      status: 200,
      headers: {
        'Content-Type': mime,
        'Cache-Control': 'no-store',
        'Content-Length': String(buf.length),
        'Access-Control-Allow-Origin': '*'
      }
    })
  })
}