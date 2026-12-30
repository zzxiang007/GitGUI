#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const pkgPath = join(root, 'package.json')
const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'))
const current = String(pkg.version)
const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(current)
if (!m) {
  console.error(`无法递增版本：${current} 不是 x.y.z 格式`)
  process.exit(1)
}

const kind = process.argv[2] || 'patch'
if (!['major', 'minor', 'patch'].includes(kind)) {
  console.error('用法：node scripts/version.mjs [major|minor|patch]')
  process.exit(1)
}

const major = Number(m[1])
const minor = Number(m[2])
const patch = Number(m[3])
const next =
  kind === 'major'
    ? `${major + 1}.0.0`
    : kind === 'minor'
      ? `${major}.${minor + 1}.0`
      : `${major}.${minor}.${patch + 1}`

pkg.version = next
writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`)

for (const rel of ['src-tauri/Cargo.toml', 'src-tauri/tauri.conf.json']) {
  const filePath = join(root, rel)
  const before = readFileSync(filePath, 'utf8')
  const after = rel.endsWith('.json')
    ? before.replace(/("version"\s*:\s*")[^"]+(")/, `$1${next}$2`)
    : before.replace(/^version\s*=\s*"[^"]+"/m, `version = "${next}"`)
  if (after !== before) writeFileSync(filePath, after)
}

const readmePath = join(root, 'README.md')
const readme = readFileSync(readmePath, 'utf8')
const updated = readme
  .replace(/(badge\/version-)\d+\.\d+\.\d+(-)/, `$1${next}$2`)
  .replace(/(alt="version )\d+\.\d+\.\d+(")/, `$1${next}$2`)
if (updated !== readme) writeFileSync(readmePath, updated)

console.log(`版本已递增（${kind}）：${current} -> ${next}`)