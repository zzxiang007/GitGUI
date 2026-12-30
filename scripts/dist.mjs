#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const rawArgs = process.argv.slice(2)
const target = rawArgs.find((a) => !a.startsWith('-')) || 'win'
const bump = !rawArgs.includes('--no-bump')
const bumpKind = rawArgs.includes('--major') ? 'major' : rawArgs.includes('--minor') ? 'minor' : 'patch'

if (target !== 'win') {
  console.error('用法：node scripts/dist.mjs win [--no-bump] [--minor|--major]')
  process.exit(1)
}

function run(cmd, args, opts = {}) {
  console.log(`\n$ ${cmd} ${args.join(' ')}`)
  const r = spawnSync(cmd, args, { cwd: root, stdio: 'inherit', ...opts })
  if (r.error) throw r.error
  if (r.status !== 0) process.exit(r.status ?? 1)
}

function findFirst(patterns) {
  for (const p of patterns) {
    if (!p) continue
    if (existsSync(p)) return p
  }
  for (const base of patterns.filter(Boolean)) {
    const dir = dirname(base)
    if (!existsSync(dir)) continue
    for (const entry of readdirSync(dir)) {
      const candidate = join(dir, entry)
      if (existsSync(candidate)) return candidate
    }
  }
  return null
}

function readVersion() {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  return String(pkg.version)
}

if (bump) run(process.execPath, [join(root, 'scripts', 'version.mjs'), bumpKind])
const version = readVersion()

const env = { ...process.env }
if (existsSync('D:\\rust\\cargo\\bin')) env.PATH = `D:\\rust\\cargo\\bin;${env.PATH}`
if (existsSync('D:\\msys\\mingw64\\bin')) env.PATH = `D:\\msys\\mingw64\\bin;${env.PATH}`
if (existsSync('D:\\rust\\cargo')) env.CARGO_HOME ||= 'D:\\rust\\cargo'
if (existsSync('D:\\rust\\rustup')) env.RUSTUP_HOME ||= 'D:\\rust\\rustup'

// 1. 前端构建
run(process.execPath, [join(root, 'node_modules', 'vite', 'bin', 'vite.js'), 'build'], { env })

// 2. Rust release 构建
run('cargo', ['build', '--release', '--features', 'tauri/custom-protocol', '--manifest-path', join(root, 'src-tauri', 'Cargo.toml')], { env })

const releaseDir = join(root, 'src-tauri', 'target', 'release')
const exePath = join(releaseDir, 'GitGUI.exe')
if (!existsSync(exePath)) {
  console.error(`未找到构建产物：${exePath}`)
  process.exit(1)
}

// 3. 打包应用文件（7z）
const stageDir = join(root, 'out', 'nsis')
const appArchive = join(stageDir, 'app-64.7z')
rmSync(stageDir, { recursive: true, force: true })
mkdirSync(stageDir, { recursive: true })
copyFileSync(exePath, join(stageDir, 'GitGUI.exe'))
const loader = join(releaseDir, 'WebView2Loader.dll')
if (existsSync(loader)) copyFileSync(loader, join(stageDir, 'WebView2Loader.dll'))

const sevenZip = findFirst([
  process.env.SEVEN_ZIP,
  'C:\\Users\\admin\\AppData\\Local\\electron-builder\\Cache\\7zip@1.0.0\\7zip-win-x64-1nrf7\\bin\\7za.exe',
  'C:\\Program Files\\7-Zip\\7z.exe',
  'D:\\msys\\mingw64\\bin\\7za.exe',
  'D:\\msys\\usr\\bin\\7za.exe',
])
if (!sevenZip) {
  console.error('未找到 7za/7z，可通过环境变量 SEVEN_ZIP 指定')
  process.exit(1)
}
const archiveEntries = ['GitGUI.exe']
if (existsSync(join(stageDir, 'WebView2Loader.dll'))) archiveEntries.push('WebView2Loader.dll')
run(sevenZip, ['a', '-t7z', '-mx=9', '-ms=on', appArchive, ...archiveEntries], { cwd: stageDir })

// 4. 自定义 NSIS 安装器
const nsis = findFirst([
  process.env.MAKENSIS,
  'C:\\Program Files (x86)\\NSIS\\makensis.exe',
  'C:\\Users\\admin\\AppData\\Local\\electron-builder\\Cache\\nsis-3.0.4.1\\nsis-3.0.4.1-1mx3n\\makensis.exe',
])
if (!nsis) {
  console.error('未找到 makensis，可通过环境变量 MAKENSIS 指定')
  process.exit(1)
}
const setupOut = join(stageDir, `GitGUI-${version}-win-x64-setup.exe`)
const tmp = existsSync('D:\\Temp') ? 'D:\\Temp' : tmpdir()
const nsisArgs = [
  '/V3',
  '/INPUTCHARSET',
  'UTF8',
  `/DAPP_64=${appArchive}`,
  `/DVERSION=${version}`,
  `/DBUILD_RESOURCES_DIR=${join(root, 'build')}`,
  `/DOUT_FILE=${setupOut}`,
  join(root, 'build', 'installer.nsi'),
]
run(nsis, nsisArgs, { cwd: root, env: { ...env, TEMP: tmp, TMP: tmp } })

// 5. 收集产物
const distDir = join(root, 'dist')
mkdirSync(distDir, { recursive: true })
const finalSetup = join(distDir, `GitGUI-${version}-win-x64-setup.exe`)
copyFileSync(setupOut, finalSetup)

// 6. 生成自动更新清单（客户端 updater 读取 latest.yml 并校验 sha512）
const setupName = `GitGUI-${version}-win-x64-setup.exe`
const setupBuf = readFileSync(finalSetup)
const sha512 = createHash('sha512').update(setupBuf).digest('base64')
const latestYml = [
  `version: ${version}`,
  'files:',
  `  - url: ${setupName}`,
  `    sha512: ${sha512}`,
  `    size: ${setupBuf.length}`,
  `path: ${setupName}`,
  `sha512: ${sha512}`,
  `releaseDate: '${new Date().toISOString()}'`,
  ''
].join('\n')
writeFileSync(join(distDir, 'latest.yml'), latestYml)

const sizeMb = (setupBuf.length / 1024 / 1024).toFixed(2)
console.log(`\n安装包已生成：${finalSetup}（${sizeMb} MB）`)
console.log(`更新清单已生成：${join(distDir, 'latest.yml')}`)
