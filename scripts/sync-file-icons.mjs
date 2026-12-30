#!/usr/bin/env node
/**
 * 生成无底板的文件类型图标、目录图标及文件名/扩展名匹配表。
 * 每个类型直接使用自身的字形或符号轮廓，不再套统一纸页容器，保证 16px 下清晰可辨。
 */
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const publicDir = join(root, 'src', 'renderer', 'public', 'file-icons')
const outTs = join(root, 'src', 'renderer', 'src', 'fileIcons.generated.ts')

rmSync(publicDir, { recursive: true, force: true })
mkdirSync(publicDir, { recursive: true })

const FONT = "'Helvetica Neue',Arial,sans-serif"

const svg = (inner) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">${inner}</svg>\n`

const stroke = (d, color, width = 2.6) =>
  `<path d="${d}" fill="none" stroke="${color}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round"/>`

const fill = (d, color, extra = '') => `<path d="${d}" fill="${color}" ${extra}/>`

const dot = (cx, cy, r, color) => `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${color}"/>`

const label = (text, color, size = 21, x = 16, y = 23.5, spacing = '-.8', extra = '') =>
  `<text x="${x}" y="${y}" text-anchor="middle" font-family="${FONT}" font-weight="700" font-size="${size}" letter-spacing="${spacing}" fill="${color}" ${extra}>${text}</text>`

const ICONS = {
  file: svg(
    stroke(
      'M9 4.5h9.5l6 6v14a2.5 2.5 0 0 1-2.5 2.5H9A2.5 2.5 0 0 1 6.5 24.5v-17.5A2.5 2.5 0 0 1 9 4.5Z',
      '#9CA3AE',
      2.2
    ) + stroke('M18.5 4.7v4.3a1.5 1.5 0 0 0 1.5 1.5h4.3', '#9CA3AE', 2.1)
  ),
  text: svg(
    stroke('M5 8.5h22M5 16h22M5 23.5h14', '#8C929D', 2.7)
  ),
  ts: svg(label('TS', '#2F74C8', 21, 16, 23.5, '-.9')),
  js: svg(label('JS', '#C58A00', 21, 16, 23.5, '-.9')),
  vue: svg(
    fill('M2.5 6h8.3L16 15.2 21.2 6h8.3L16 27.6z', '#41B883') +
      fill('M10.8 6h4.5L16 8.9 16.7 6h4.5L16 15.8z', '#35495E')
  ),
  react: svg(
    `<g fill="none" stroke="#149ECA" stroke-width="1.95"><ellipse cx="16" cy="16" rx="11.3" ry="4.4"/><ellipse cx="16" cy="16" rx="11.3" ry="4.4" transform="rotate(60 16 16)"/><ellipse cx="16" cy="16" rx="11.3" ry="4.4" transform="rotate(-60 16 16)"/></g>` +
      dot(16, 16, 2.5, '#149ECA')
  ),
  json: svg(
    stroke(
      'M12.8 5.5c-2.8 0-3.5 1.4-3.5 3.4v3.1c0 1.5-.6 2.7-2.3 4 1.7 1.3 2.3 2.5 2.3 4v3.1c0 2 .7 3.4 3.5 3.4',
      '#D9822B',
      2.6
    ) +
      stroke(
        'M19.2 5.5c2.8 0 3.5 1.4 3.5 3.4v3.1c0 1.5.6 2.7 2.3 4-1.7 1.3-2.3 2.5-2.3 4v3.1c0 2-.7 3.4-3.5 3.4',
        '#D9822B',
        2.6
      )
  ),
  markdown: svg(
    stroke('M4 24V8.6l6 7.8 6-7.8V24', '#4C74A6', 3) +
      stroke('M24.5 8.2v14M19.5 17.4l5 5 5-5', '#4C74A6', 3)
  ),
  readme: svg(
    stroke(
      'M16 9.2C13.4 7.3 9.7 6.7 5 7.4v14.5c4.7-.7 8.4-.1 11 1.8 2.6-1.9 6.3-2.5 11-1.8V7.4c-4.7-.7-8.4-.1-11 1.8Z',
      '#2E7DE0',
      2.35
    ) + stroke('M16 9.2v14.5', '#2E7DE0', 2.2)
  ),
  html: svg(
    stroke('M11.5 8.5 4 16l7.5 7.5M20.5 8.5 28 16l-7.5 7.5M18.6 6.5l-5.2 19', '#E2622B', 2.9)
  ),
  xml: svg(
    stroke('M12.8 7.5 5 16l7.8 8.5M19.2 7.5 27 16l-7.8 8.5', '#5C7C99', 2.7) +
      fill('M16 12.6 19.4 16 16 19.4 12.6 16z', '#5C7C99')
  ),
  css: svg(
    stroke('M12.5 5.5 10 26.5M21.5 5.5 19 26.5M5.5 12h21M5 20h21', '#2F7BC4', 2.9)
  ),
  sass: svg(label('$', '#C25A8F', 25.5, 16, 24.2, '0')),
  yaml: svg(
    dot(6.8, 9.5, 2, '#B86B3D') +
      dot(6.8, 16, 2, '#B86B3D') +
      dot(6.8, 22.5, 2, '#B86B3D') +
      stroke('M13 9.5h14.5M13 16h14.5M13 22.5h9.5', '#B86B3D', 2.7)
  ),
  shell: svg(
    stroke('M7.5 8.8 16 16l-8.5 7.2M18.5 23.2h7.5', '#505965', 2.9)
  ),
  powershell: svg(
    stroke('M6.5 8.3 14.7 16l-8.2 7.7M17.2 23.5h8.3', '#2673C9', 3)
  ),
  python: svg(
    fill(
      'M15.9 3c-5.8 0-5.4 2.5-5.4 2.5v2.6h5.5v.9H8.1S3 8.6 3 15.9c0 7.2 4.4 7 4.4 7h2.6v-3.9s-.1-4.3 4.3-4.3h6.4s3.8.1 3.8-3.7V6.6S25 3 15.9 3Zm-2.7 2a1.2 1.2 0 1 1 0 2.4 1.2 1.2 0 0 1 0-2.4Z',
      '#3776AB',
      'fill-rule="evenodd"'
    ) +
      fill(
        'M16.1 29c5.8 0 5.4-2.5 5.4-2.5v-2.6h-5.5v-.9h7.9S29 23.4 29 16.1c0-7.2-4.4-7-4.4-7h-2.6v3.9s.1 4.3-4.3 4.3h-6.4s-3.8-.1-3.8 3.7v6.4S7 29 16.1 29Zm2.7-2a1.2 1.2 0 1 1 0-2.4 1.2 1.2 0 0 1 0 2.4Z',
        '#FFD343',
        'fill-rule="evenodd"'
      )
  ),
  ruby: svg(
    fill('M9.5 5.5h13L28.5 13 16 27 3.5 13z', '#E24B52') +
      fill('M9.5 5.5h13l2.7 7.5H6.8z', '#F27276') +
      fill('M6.8 13h18.4L16 27z', '#DA4148') +
      fill('M3.5 13h3.3L16 27z', '#C9343C') +
      fill('M28.5 13h-3.3L16 27z', '#C9343C') +
      `<path d="M6.8 13h18.4M9.5 5.5l-2.7 7.5L16 27l9.2-14 2.3-7.5" fill="none" stroke="#fff" stroke-opacity=".35" stroke-width="1" stroke-linejoin="round"/>`
  ),
  go: svg(label('GO', '#159DBE', 21, 15.5, 23.5, '-.9', 'font-style="italic"')),
  rust: svg(label('RS', '#B65C35', 21, 16, 23.5, '-.9')),
  java: svg(
    stroke(
      'M7.5 13.6h14v6.1a5.3 5.3 0 0 1-5.3 5.3h-3.4a5.3 5.3 0 0 1-5.3-5.3z',
      '#C7792E',
      2.5
    ) +
      stroke('M21.5 14.9h2.1a3.2 3.2 0 0 1 0 6.4h-2.1', '#C7792E', 2.5) +
      stroke('M11.5 10.2c-.7-1.2.7-1.9 0-3.1M16 10.2c-.7-1.2.7-1.9 0-3.1M20.5 10.2c-.7-1.2.7-1.9 0-3.1', '#C7792E', 2.2)
  ),
  kotlin: svg(label('K', '#7B57E0', 25, 16, 24.2, '0')),
  c: svg(
    stroke('M23.2 9.2A10 10 0 1 0 23.2 22.8', '#5A6FB0', 4.1)
  ),
  cpp: svg(label('C++', '#5A6FB0', 16, 16, 22.2, '-1.4')),
  csharp: svg(label('C#', '#7B4FC0', 16.5, 16, 22.2, '-1.1')),
  php: svg(label('php', '#6773C4', 16.5, 16, 22.8, '-.9')),
  swift: svg(label('SW', '#F05138', 21, 16, 23.5, '-.9')),
  sql: svg(
    stroke(
      'M7 9v13.5c0 1.9 4 3.5 9 3.5s9-1.6 9-3.5V9M7 15.7c0 1.9 4 3.5 9 3.5s9-1.6 9-3.5',
      '#337DA8',
      2.5
    ) + `<ellipse cx="16" cy="9" rx="9" ry="3.3" fill="none" stroke="#337DA8" stroke-width="2.5"/>`
  ),
  image: svg(
    dot(22.8, 9.2, 3.1, '#F0AF3A') +
      fill('M3 26 11.8 12.8 16.4 20.4 20.4 15.2 28.8 26z', '#2E9BC4') +
      fill('M11.8 12.8 15 18.2 12.8 20.2 10.4 17.2z', '#7CC8DD')
  ),
  pdf: svg(label('PDF', '#D93A32', 15.4, 16, 22, '-1.2')),
  zip: svg(
    `<rect x="4.5" y="6" width="23" height="20.5" rx="3.6" fill="none" stroke="#B27A2B" stroke-width="2.5"/>` +
      stroke('M4.8 11.8h22.4', '#B27A2B', 2.2) +
      stroke('M16 12v14M12.8 16.6h6.4M12.8 20h6.4M12.8 23.4h6.4', '#B27A2B', 2) +
      `<rect x="13" y="12.6" width="6" height="4.2" rx="1.5" fill="#B27A2B"/>`
  ),
  binary: svg(label('01', '#6B7280', 20.5, 16, 23.4, '-.9')),
  git: svg(
    stroke('M10 10v12M10 18.6c6.8 0 12-2.4 12-7.1', '#E24329', 2.5) +
      dot(10, 7.5, 3, '#E24329') +
      dot(10, 24.5, 3, '#E24329') +
      dot(22, 8.5, 3, '#E24329')
  ),
  node: svg(
    fill('M16 3.4 27 9.7v12.6L16 28.6 5 22.3V9.7z', '#3F9B4F') +
      `<text x="16" y="20.5" text-anchor="middle" font-family="${FONT}" font-weight="700" font-size="11.2" letter-spacing="-.4" fill="#fff">JS</text>`
  ),
  package: svg(
    stroke('M16 4.2 26.8 10.4v11.2L16 27.8 5.2 21.6V10.4z', '#C77C1E', 2.5) +
      stroke('M5.2 10.4 16 16.6l10.8-6.2M16 16.6v11.2', '#C77C1E', 2.2)
  ),
  docker: svg(
    [
      [1.1, 17.2, 5], [7.3, 17.2, 5], [13.5, 17.2, 5], [19.7, 17.2, 5], [25.9, 17.2, 5],
      [7.3, 11, 5], [13.5, 11, 5], [19.7, 11, 5],
      [13.5, 4.8, 5]
    ]
      .map(([x, y, s]) => `<rect x="${x}" y="${y}" width="${s}" height="${s}" rx="1.3" fill="#2496ED"/>`)
      .join('')
  ),
  vite: svg(
    `<defs><linearGradient id="v" x1=".2" y1="0" x2=".8" y2="1"><stop offset="0" stop-color="#A78BFA"/><stop offset="1" stop-color="#5B5BF0"/></linearGradient></defs>` +
      fill('M18.3 3.2 6.8 17.8h6.3l-1.1 11L23 13h-6.4z', 'url(#v)')
  ),
  config: svg(
    dot(10.5, 9.2, 3.2, '#6E7681') +
      dot(21.5, 16, 3.2, '#6E7681') +
      dot(14, 22.8, 3.2, '#6E7681') +
      stroke('M4 9.2h3.3M13.7 9.2H28M4 16h14.3M24.7 16H28M4 22.8h6.8M17.2 22.8H28', '#6E7681', 2.5)
  ),
  env: svg(
    `<circle cx="9.5" cy="9.5" r="4.6" fill="none" stroke="#2E9D78" stroke-width="2.6"/>` +
      stroke('M12.8 12.8 26.2 26.2M21 21l-3.2 3.2M24.5 24.5l-3 3', '#2E9D78', 2.7)
  ),
  license: svg(
    `<circle cx="16" cy="16" r="10.8" fill="none" stroke="#8A8F98" stroke-width="2.5"/>` +
      label('C', '#8A8F98', 14, 16, 21, '0')
  ),
  lock: svg(
    `<rect x="7" y="14.5" width="18" height="12.5" rx="3.2" fill="none" stroke="#6C737E" stroke-width="2.5"/>` +
      stroke('M11 14.5v-3.3a5 5 0 0 1 10 0v3.3', '#6C737E', 2.5) +
      dot(16, 20.1, 1.7, '#6C737E') +
      stroke('M16 20.5v3', '#6C737E', 2.2)
  ),
  diff: svg(
    stroke('M6.5 10h10M11.5 5v10', '#2FA84F', 3) +
      stroke('M15 22.5h10.5', '#E5484D', 3)
  ),
  csv: svg(
    `<rect x="5" y="6.5" width="22" height="19" rx="2.6" fill="none" stroke="#1F8A5B" stroke-width="2.4"/>` +
      stroke('M5 13h22M5 19h22M12 6.5v19M19.5 6.5v19', '#1F8A5B', 1.9)
  ),
  audio: svg(
    dot(9, 23.4, 3, '#AF52DE') +
      dot(22, 21, 3, '#AF52DE') +
      stroke('M11.9 23V8.2M24.9 20.8V5.8', '#AF52DE', 2.6) +
      fill('M11.9 8.2 24.9 5.8v4.8L11.9 13z', '#AF52DE')
  ),
  video: svg(
    `<defs><linearGradient id="p" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#7B7BF0"/><stop offset="1" stop-color="#5553D4"/></linearGradient></defs>` +
      fill('M9.5 6.5c0-2 2.2-3.2 4-2.1l13.4 8.6c1.6 1 1.6 3.2 0 4.2L13.5 26.1c-1.8 1.1-4-.1-4-2.1z', 'url(#p)')
  ),
  word: svg(label('W', '#2B6CB0', 25, 16, 24.2, '0')),
  proto: svg(
    stroke('M16 10.7 9.8 19.7M16 10.7l6.2 9M11.2 22.5h9.6', '#7C6BE0', 2.4) +
      dot(16, 7.6, 3.2, '#7C6BE0') +
      dot(8, 22.5, 3.2, '#7C6BE0') +
      dot(24, 22.5, 3.2, '#7C6BE0')
  ),
  lua: svg(
    fill('M22 5.2a11 11 0 1 0 5.2 14.6A9.2 9.2 0 0 1 22 5.2z', '#5A60B8') +
      dot(24.5, 8.2, 1.6, '#5A60B8')
  ),
  dart: svg(label('D', '#1682C4', 25, 16, 24.2, '0')),
  r: svg(label('R', '#2B6CB0', 25, 16, 24.2, '0'))
}

const FOLDER_ICON =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">' +
  '<defs><linearGradient id="f" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#63b1ff"/><stop offset="1" stop-color="#2e8cf6"/></linearGradient></defs>' +
  '<path d="M4.6 9.2A3.2 3.2 0 0 1 7.8 6h5.1c1 0 1.9.45 2.5 1.2l1.3 1.6h7.5a3.2 3.2 0 0 1 3.2 3.2v12.3a3.2 3.2 0 0 1-3.2 3.2H7.8a3.2 3.2 0 0 1-3.2-3.2z" fill="#3b97fa"/>' +
  '<path d="M4.6 12.9c0-.85.7-1.55 1.55-1.55h19.7c.85 0 1.55.7 1.55 1.55v11.5a3.2 3.2 0 0 1-3.2 3.2H7.8a3.2 3.2 0 0 1-3.2-3.2z" fill="url(#f)" stroke="#2f86e8" stroke-width=".6"/>' +
  '</svg>\n'

writeFileSync(join(publicDir, 'folder.svg'), FOLDER_ICON)
for (const [id, icon] of Object.entries(ICONS)) {
  writeFileSync(join(publicDir, id + '.svg'), icon)
}

const EXTS = {
  ts: 'ts', tsx: 'react', mts: 'ts', cts: 'ts',
  js: 'js', jsx: 'react', mjs: 'js', cjs: 'js',
  vue: 'vue',
  json: 'json', jsonc: 'json', json5: 'json', jsonl: 'json',
  md: 'markdown', mdx: 'markdown', markdown: 'markdown', rmd: 'markdown',
  html: 'html', htm: 'html', xhtml: 'html',
  xml: 'xml', xsl: 'xml', xslt: 'xml', xsd: 'xml', plist: 'xml',
  css: 'css', scss: 'sass', sass: 'sass', less: 'css', styl: 'css', pcss: 'css',
  yml: 'yaml', yaml: 'yaml',
  sh: 'shell', bash: 'shell', zsh: 'shell', fish: 'shell', ksh: 'shell', bat: 'shell', cmd: 'shell',
  ps1: 'powershell', psm1: 'powershell', psd1: 'powershell',
  py: 'python', pyw: 'python', pyi: 'python', ipynb: 'python',
  rb: 'ruby', gemspec: 'ruby', rake: 'ruby',
  go: 'go', rs: 'rust',
  java: 'java', jsp: 'java', kt: 'kotlin', kts: 'kotlin', groovy: 'java', gradle: 'java',
  c: 'c', h: 'c', cpp: 'cpp', cc: 'cpp', cxx: 'cpp', hpp: 'cpp', hh: 'cpp', hxx: 'cpp', inl: 'cpp',
  cs: 'csharp', csx: 'csharp', csproj: 'csharp', sln: 'csharp',
  php: 'php', phtml: 'php', swift: 'swift',
  sql: 'sql', sqlite: 'sql', sqlite3: 'sql', db: 'sql',
  png: 'image', jpg: 'image', jpeg: 'image', gif: 'image', webp: 'image', bmp: 'image', ico: 'image',
  tif: 'image', tiff: 'image', avif: 'image', heic: 'image', heif: 'image', psd: 'image', ai: 'image',
  sketch: 'image', fig: 'image', svg: 'image',
  pdf: 'pdf',
  zip: 'zip', gz: 'zip', tar: 'zip', tgz: 'zip', bz2: 'zip', xz: 'zip', '7z': 'zip', rar: 'zip',
  zst: 'zip', jar: 'zip', war: 'zip', apk: 'zip', ipa: 'zip', dmg: 'zip', iso: 'zip',
  exe: 'binary', dll: 'binary', so: 'binary', dylib: 'binary', bin: 'binary', o: 'binary',
  obj: 'binary', class: 'binary', wasm: 'binary', a: 'binary', lib: 'binary',
  toml: 'config', ini: 'config', cfg: 'config', conf: 'config', properties: 'config',
  editorconfig: 'config', rc: 'config', env: 'env',
  diff: 'diff', patch: 'diff',
  txt: 'text', text: 'text', log: 'text', rst: 'text', adoc: 'text', tex: 'text', bib: 'text',
  csv: 'csv', tsv: 'csv', xls: 'csv', xlsx: 'csv',
  doc: 'word', docx: 'word', odt: 'word', rtf: 'word',
  mp3: 'audio', wav: 'audio', flac: 'audio', m4a: 'audio', ogg: 'audio', aac: 'audio', opus: 'audio', wma: 'audio',
  mp4: 'video', mov: 'video', avi: 'video', mkv: 'video', webm: 'video', m4v: 'video', wmv: 'video', flv: 'video',
  proto: 'proto', lua: 'lua', dart: 'dart', r: 'r',
  lock: 'lock', lockb: 'lock'
}

const NAMES = {
  '.gitignore': 'git', '.gitattributes': 'git', '.gitmodules': 'git', '.gitconfig': 'git',
  '.gitkeep': 'git', 'codeowners': 'git', '.mailmap': 'git',
  'dockerfile': 'docker', '.dockerignore': 'docker', 'docker-compose.yml': 'docker', 'docker-compose.yaml': 'docker',
  'compose.yml': 'docker', 'compose.yaml': 'docker',
  'package.json': 'node', 'package-lock.json': 'node', '.nvmrc': 'node', '.node-version': 'node',
  'pnpm-lock.yaml': 'package', 'pnpm-workspace.yaml': 'package', 'yarn.lock': 'package',
  'bun.lockb': 'package', 'bun.lock': 'package', '.npmrc': 'package', '.yarnrc': 'package',
  '.yarnrc.yml': 'package', 'lerna.json': 'package', 'nx.json': 'package', 'turbo.json': 'package',
  'tsconfig.json': 'ts', 'jsconfig.json': 'ts',
  '.eslintrc': 'config', '.eslintrc.json': 'config', '.eslintrc.js': 'config', '.eslintrc.cjs': 'config',
  '.eslintrc.yml': 'config', '.eslintrc.yaml': 'config', 'eslint.config.js': 'config',
  'eslint.config.mjs': 'config', 'eslint.config.ts': 'config',
  '.prettierrc': 'config', '.prettierrc.json': 'config', '.prettierrc.js': 'config',
  '.prettierrc.cjs': 'config', '.prettierrc.yml': 'config', '.prettierrc.yaml': 'config',
  'prettier.config.js': 'config', 'prettier.config.cjs': 'config',
  '.editorconfig': 'config', '.babelrc': 'config', 'babel.config.js': 'config', 'babel.config.cjs': 'config',
  '.stylelintrc': 'config', '.lintstagedrc': 'config', 'commitlint.config.js': 'config', 'commitlint.config.cjs': 'config',
  'gemfile': 'ruby', 'rakefile': 'ruby', 'podfile': 'ruby',
  'cargo.toml': 'rust', 'cargo.lock': 'rust',
  'go.mod': 'go', 'go.sum': 'go', 'go.work': 'go',
  'requirements.txt': 'python', 'pyproject.toml': 'python', 'pipfile': 'python',
  'setup.py': 'python', 'setup.cfg': 'python', 'tox.ini': 'python',
  'composer.json': 'php', 'composer.lock': 'lock',
  'cmakelists.txt': 'config', 'makefile': 'config', 'gnumakefile': 'config', 'justfile': 'shell',
  'vite.config.ts': 'vite', 'vite.config.js': 'vite', 'vite.config.mts': 'vite', 'vite.config.mjs': 'vite',
  'vitest.config.ts': 'vite', 'vitest.config.js': 'vite', 'vitest.config.mts': 'vite',
  'electron.vite.config.ts': 'vite', 'electron.vite.config.js': 'vite',
  'electron.vite.config.mjs': 'vite', 'electron.vite.config.cjs': 'vite'
}

const PREFIXES = [
  ['electron.vite.config', 'vite'],
  ['vitest.config', 'vite'],
  ['vite.config', 'vite'],
  ['tsconfig', 'ts'],
  ['jsconfig', 'ts'],
  ['readme', 'readme'],
  ['license', 'license'],
  ['licence', 'license'],
  ['copying', 'license'],
  ['notice', 'license'],
  ['.eslintrc', 'config'],
  ['.prettierrc', 'config'],
  ['.babelrc', 'config'],
  ['.stylelintrc', 'config'],
  ['.lintstagedrc', 'config'],
  ['.env', 'env'],
  ['dockerfile', 'docker'],
  ['docker-compose', 'docker'],
  ['compose.', 'docker']
]

for (const [ext, id] of Object.entries(EXTS)) {
  if (!ICONS[id]) throw new Error(`unknown icon id: ${id} (${ext})`)
}
for (const [name, id] of Object.entries(NAMES)) {
  if (!ICONS[id]) throw new Error(`unknown icon id: ${id} (${name})`)
}
for (const [, id] of PREFIXES) {
  if (!ICONS[id]) throw new Error(`unknown icon id: ${id}`)
}

const banner = '/* 由 scripts/sync-file-icons.mjs 生成，请勿手改。 */\n'
const body = [
  `export const DEFAULT_FILE_ICON = 'file'`,
  `export const FILE_ICON_NAMES: Record<string, string> = ${JSON.stringify(NAMES)}`,
  `export const FILE_ICON_PREFIXES: Array<[string, string]> = ${JSON.stringify(PREFIXES)}`,
  `export const FILE_ICON_EXTS: Record<string, string> = ${JSON.stringify(EXTS)}`,
  ''
].join('\n')
writeFileSync(outTs, banner + body, 'utf8')

console.log(
  `glyph file icons synced: ${Object.keys(ICONS).length + 1} svg, ${Object.keys(NAMES).length} names, ${PREFIXES.length} prefixes, ${Object.keys(EXTS).length} exts`
)