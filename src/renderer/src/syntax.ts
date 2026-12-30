import hljs from 'highlight.js/lib/core'
import bash from 'highlight.js/lib/languages/bash'
import c from 'highlight.js/lib/languages/c'
import cpp from 'highlight.js/lib/languages/cpp'
import csharp from 'highlight.js/lib/languages/csharp'
import css from 'highlight.js/lib/languages/css'
import dart from 'highlight.js/lib/languages/dart'
import diff from 'highlight.js/lib/languages/diff'
import dockerfile from 'highlight.js/lib/languages/dockerfile'
import go from 'highlight.js/lib/languages/go'
import gradle from 'highlight.js/lib/languages/gradle'
import groovy from 'highlight.js/lib/languages/groovy'
import ini from 'highlight.js/lib/languages/ini'
import java from 'highlight.js/lib/languages/java'
import javascript from 'highlight.js/lib/languages/javascript'
import json from 'highlight.js/lib/languages/json'
import kotlin from 'highlight.js/lib/languages/kotlin'
import less from 'highlight.js/lib/languages/less'
import lua from 'highlight.js/lib/languages/lua'
import makefile from 'highlight.js/lib/languages/makefile'
import markdown from 'highlight.js/lib/languages/markdown'
import nginx from 'highlight.js/lib/languages/nginx'
import php from 'highlight.js/lib/languages/php'
import plaintext from 'highlight.js/lib/languages/plaintext'
import powershell from 'highlight.js/lib/languages/powershell'
import protobuf from 'highlight.js/lib/languages/protobuf'
import python from 'highlight.js/lib/languages/python'
import r from 'highlight.js/lib/languages/r'
import ruby from 'highlight.js/lib/languages/ruby'
import rust from 'highlight.js/lib/languages/rust'
import scss from 'highlight.js/lib/languages/scss'
import sql from 'highlight.js/lib/languages/sql'
import swift from 'highlight.js/lib/languages/swift'
import typescript from 'highlight.js/lib/languages/typescript'
import xml from 'highlight.js/lib/languages/xml'
import yaml from 'highlight.js/lib/languages/yaml'

const LANGS: Record<string, unknown> = {
  bash,
  c,
  cpp,
  csharp,
  css,
  dart,
  diff,
  dockerfile,
  go,
  groovy,
  gradle,
  ini,
  java,
  javascript,
  json,
  kotlin,
  less,
  lua,
  makefile,
  markdown,
  nginx,
  php,
  plaintext,
  powershell,
  protobuf,
  python,
  r,
  ruby,
  rust,
  scss,
  sql,
  swift,
  typescript,
  xml,
  yaml
}

for (const [name, lang] of Object.entries(LANGS)) hljs.registerLanguage(name, lang as never)

const EXACT: Record<string, string> = {
  dockerfile: 'dockerfile',
  makefile: 'makefile',
  gnumakefile: 'makefile',
  '.env': 'ini',
  '.npmrc': 'ini',
  '.editorconfig': 'ini',
  '.eslintrc': 'json',
  '.prettierrc': 'json',
  '.babelrc': 'json'
}

const EXT: Record<string, string> = {
  ts: 'typescript',
  tsx: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  js: 'javascript',
  jsx: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  json: 'json',
  jsonc: 'json',
  json5: 'json',
  md: 'markdown',
  mdx: 'markdown',
  markdown: 'markdown',
  vue: 'xml',
  html: 'xml',
  htm: 'xml',
  xml: 'xml',
  svg: 'xml',
  css: 'css',
  scss: 'scss',
  sass: 'scss',
  less: 'less',
  yml: 'yaml',
  yaml: 'yaml',
  sh: 'bash',
  bash: 'bash',
  zsh: 'bash',
  ps1: 'powershell',
  psm1: 'powershell',
  psd1: 'powershell',
  py: 'python',
  pyw: 'python',
  java: 'java',
  kt: 'kotlin',
  kts: 'kotlin',
  go: 'go',
  rs: 'rust',
  c: 'c',
  h: 'c',
  cpp: 'cpp',
  cc: 'cpp',
  cxx: 'cpp',
  hpp: 'cpp',
  hh: 'cpp',
  hxx: 'cpp',
  cs: 'csharp',
  php: 'php',
  rb: 'ruby',
  swift: 'swift',
  sql: 'sql',
  toml: 'ini',
  ini: 'ini',
  cfg: 'ini',
  conf: 'ini',
  properties: 'ini',
  diff: 'diff',
  patch: 'diff',
  lua: 'lua',
  dart: 'dart',
  r: 'r',
  proto: 'protobuf',
  gradle: 'gradle',
  groovy: 'groovy',
  mk: 'makefile',
  nginx: 'nginx'
}

export interface HighlightResult {
  html: string
  language: string | null
  skipped?: boolean
}

const MAX_HIGHLIGHT_CHARS = 300_000

function escapeHtml(text: string): string {
  return text.replace(/[&<>]/g, (ch) => (ch === '&' ? '&amp;' : ch === '<' ? '&lt;' : '&gt;'))
}

const PLAIN_FENCE_TAGS = new Set(['', 'text', 'txt', 'plain', 'plaintext', 'output', 'log'])

function fenceLanguage(info: string): string | null {
  const tag = info.trim().split(/\s+/)[0]?.toLowerCase() ?? ''
  if (PLAIN_FENCE_TAGS.has(tag)) return null
  const alias = tag === 'shell' || tag === 'console' ? 'bash' : tag
  const language = EXT[alias] ?? EXACT[alias] ?? alias
  return hljs.getLanguage(language) ? language : null
}

function isFenceClose(line: string, marker: string, minLen: number): boolean {
  const m = /^[ \t]{0,3}(`{3,}|~{3,})[ \t]*$/.exec(line)
  return !!m && m[1][0] === marker && m[1].length >= minLen
}

function highlightMarkdown(code: string): string {
  const lines = code.split('\n')
  const out: string[] = []
  const blocks: Array<{ token: string; html: string }> = []

  for (let i = 0; i < lines.length; i++) {
    const open = /^[ \t]{0,3}(`{3,}|~{3,})[ \t]*(.*)$/.exec(lines[i])
    if (!open || (open[1][0] === '`' && open[2].includes('`'))) {
      out.push(lines[i])
      continue
    }
    const fence = open[1]
    const marker = fence[0]
    let j = i + 1
    while (j < lines.length && !isFenceClose(lines[j], marker, fence.length)) j++
    if (j >= lines.length) {
      out.push(lines[i])
      continue
    }

    const innerLines = lines.slice(i + 1, j)
    const lang = fenceLanguage(open[2])
    const openHtml = `<span class="hljs-meta">${escapeHtml(lines[i])}</span>`
    const closeHtml = `<span class="hljs-meta">${escapeHtml(lines[j])}</span>`
    let html = `${openHtml}\n${closeHtml}`
    if (innerLines.length) {
      const inner = innerLines.join('\n')
      const body = lang ? hljs.highlight(inner, { language: lang, ignoreIllegals: true }).value : escapeHtml(inner)
      html = `${openHtml}\n${body}\n${closeHtml}`
    }
    const token = `ZQHLJSBLOCK${blocks.length}QZ`
    blocks.push({ token, html })
    out.push(token)
    i = j
  }

  const md = hljs.highlight(out.join('\n'), { language: 'markdown', ignoreIllegals: true }).value
  return blocks.reduce((acc, block) => acc.split(block.token).join(block.html), md)
}

export function detectLanguage(path?: string): string | null {
  if (!path) return null
  const base = (path.replace(/\\/g, '/').split('/').pop() ?? '').toLowerCase()
  if (!base) return null
  if (EXACT[base]) return EXACT[base]
  if (base.startsWith('dockerfile.')) return 'dockerfile'
  if (base.startsWith('.env.')) return 'ini'
  const dot = base.lastIndexOf('.')
  if (dot <= 0) return null
  return EXT[base.slice(dot + 1)] ?? null
}

export function highlightCode(code: string, path?: string): HighlightResult {
  const language = detectLanguage(path)
  if (!language || !hljs.getLanguage(language)) return { html: escapeHtml(code), language: null }
  if (code.length > MAX_HIGHLIGHT_CHARS) return { html: escapeHtml(code), language, skipped: true }
  if (language === 'markdown') return { html: highlightMarkdown(code), language }
  return { html: hljs.highlight(code, { language, ignoreIllegals: true }).value, language }
}