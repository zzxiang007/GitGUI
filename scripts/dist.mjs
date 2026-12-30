#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(import.meta.url)
const rawArgs = process.argv.slice(2)
const target = rawArgs.find((a) => !a.startsWith('-')) || 'win'
const bump = !rawArgs.includes('--no-bump')
const publish = rawArgs.includes('--publish')
const bumpKind = rawArgs.includes('--major') ? 'major' : rawArgs.includes('--minor') ? 'minor' : 'patch'

if (!['win', 'linux'].includes(target)) {
  console.error('用法：node scripts/dist.mjs <win|linux> [--no-bump] [--minor|--major] [--publish]')
  process.exit(1)
}

function run(cmd, args) {
  console.log(`\n$ ${cmd} ${args.join(' ')}`)
  const r = spawnSync(cmd, args, { cwd: root, stdio: 'inherit' })
  if (r.error) throw r.error
  if (r.status !== 0) process.exit(r.status ?? 1)
}

const viteBin = join(dirname(require.resolve('electron-vite/package.json')), 'bin', 'electron-vite.js')
const builderBin = join(dirname(require.resolve('electron-builder/package.json')), 'cli.js')

if (bump) run(process.execPath, [join(root, 'scripts', 'version.mjs'), bumpKind])
run(process.execPath, [viteBin, 'build'])

const publishArgs = publish ? [] : ['--publish', 'never']
const builderArgs =
  target === 'win'
    ? [builderBin, '--win', 'nsis', '--x64', ...publishArgs]
    : [builderBin, '--linux', 'AppImage', '--x64', ...publishArgs]
run(process.execPath, builderArgs)