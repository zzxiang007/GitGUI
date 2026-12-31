'use strict'

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { createRequire } = require('node:module')
const { Worker, isMainThread, parentPort, workerData } = require('node:worker_threads')

const root = workerData && workerData.root ? workerData.root : process.cwd()
const requireFromProject = createRequire(path.join(root, 'package.json'))
let files = workerData && Array.isArray(workerData.files) ? workerData.files : process.argv.slice(2)
if (!workerData && files.length === 1 && files[0].toLowerCase().endsWith('.json') && fs.existsSync(files[0])) {
  try {
    const parsed = JSON.parse(fs.readFileSync(files[0], 'utf8'))
    if (Array.isArray(parsed)) files = parsed
  } catch {}
}
const problems = []
let typescript = null
let vueSfc = null

function unavailable(message) {
  process.stdout.write(message)
  process.exit(3)
}

function loadTypeScript() {
  if (!typescript) {
    try {
      typescript = requireFromProject('typescript')
    } catch {
      unavailable('未找到 TypeScript，无法检查暂存文件')
    }
  }
  return typescript
}

function loadVueSfc() {
  if (!vueSfc) {
    try {
      vueSfc = requireFromProject('vue/compiler-sfc')
    } catch {
      unavailable('未找到 Vue 编译器，无法检查暂存文件')
    }
  }
  return vueSfc
}

function push(rel, line, column, message) {
  problems.push(`${rel}(${line},${column}): error: ${message}`)
}

function tsKind(ts, lang) {
  if (lang === 'tsx') return ts.ScriptKind.TSX
  if (lang === 'ts' || lang === 'mts' || lang === 'cts') return ts.ScriptKind.TS
  if (lang === 'jsx') return ts.ScriptKind.JSX
  return ts.ScriptKind.JS
}

function checkTypeScript(rel, source, lang, lineOffset) {
  const ts = loadTypeScript()
  const file = ts.createSourceFile(rel, source, ts.ScriptTarget.Latest, true, tsKind(ts, lang))
  for (const diag of file.parseDiagnostics || []) {
    const pos = typeof diag.start === 'number' ? file.getLineAndCharacterOfPosition(diag.start) : { line: 0, character: 0 }
    const message = ts.flattenDiagnosticMessageText(diag.messageText, ' ')
    push(rel, lineOffset + pos.line + 1, pos.character + 1, message)
  }
}

function checkVue(rel, abs) {
  const sfc = loadVueSfc()
  const source = fs.readFileSync(abs, 'utf8')
  let parsed
  try {
    parsed = sfc.parse(source, { filename: abs })
  } catch (err) {
    push(rel, 1, 1, err && err.message ? err.message : String(err))
    return
  }
  const { descriptor, errors } = parsed
  for (const err of errors || []) {
    const line = err && err.loc && err.loc.start ? err.loc.start.line : 1
    const column = err && err.loc && err.loc.start ? err.loc.start.column + 1 : 1
    push(rel, line, column, err && err.message ? err.message : String(err))
  }
  if (errors && errors.length > 0) return

  const scriptLang =
    (descriptor.scriptSetup && descriptor.scriptSetup.lang) || (descriptor.script && descriptor.script.lang) || 'js'
  for (const block of [descriptor.script, descriptor.scriptSetup]) {
    if (!block || block.src || !block.content.trim()) continue
    const lang = block.lang || 'js'
    const lineOffset = block.loc && block.loc.start ? block.loc.start.line - 1 : 0
    checkTypeScript(rel, block.content, lang, lineOffset)
  }

  const template = descriptor.template
  if (template && !template.src && template.content.trim() && (!template.lang || template.lang === 'html')) {
    try {
      const result = sfc.compileTemplate({
        source: template.content,
        filename: abs,
        id: 'gitgui-' + rel,
        compilerOptions: {
          expressionPlugins: /^(ts|tsx)$/.test(scriptLang) ? ['typescript'] : [],
        },
      })
      const lineOffset = template.loc && template.loc.start ? template.loc.start.line - 1 : 0
      for (const err of result.errors || []) {
        const loc = err && typeof err === 'object' ? err.loc : null
        const line = loc && loc.start ? lineOffset + loc.start.line : 1
        const column = loc && loc.start ? loc.start.column + 1 : 1
        const message = err && err.message ? err.message : String(err)
        push(rel, line, column, message)
      }
    } catch (err) {
      push(rel, 1, 1, err && err.message ? err.message : String(err))
    }
  }
}

function checkFiles(list) {
  for (const raw of list) {
    const rel = raw.replace(/\\/g, '/')
    const abs = path.resolve(root, rel)
    const ext = path.extname(rel).toLowerCase()
    if (ext === '.vue') {
      checkVue(rel, abs)
    } else if (['.ts', '.tsx', '.mts', '.cts'].includes(ext)) {
      checkTypeScript(rel, fs.readFileSync(abs, 'utf8'), ext.slice(1), 0)
    }
  }
}

function runWorker(chunk) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(__filename, { workerData: { root, files: chunk } })
    let settled = false
    worker.on('message', (msg) => {
      settled = true
      resolve(Array.isArray(msg) ? msg : [])
    })
    worker.on('error', (err) => {
      if (!settled) {
        settled = true
        reject(err)
      }
    })
    worker.on('exit', (code) => {
      if (!settled) {
        settled = true
        reject(new Error(`fast syntax worker exited with code ${code}`))
      }
    })
  })
}

async function main() {
  const cores = typeof os.availableParallelism === 'function' ? os.availableParallelism() : os.cpus().length
  const workerCount = Math.min(2, Math.floor(cores / 2))
  if (files.length >= 120 && workerCount >= 2) {
    const size = Math.ceil(files.length / workerCount)
    const chunks = []
    for (let i = 0; i < files.length; i += size) chunks.push(files.slice(i, i + size))
    try {
      const results = await Promise.all(chunks.map((chunk) => runWorker(chunk)))
      return results.flat()
    } catch {
      /* 并行不可用时退回单进程检查 */
    }
  }
  checkFiles(files)
  return problems
}

if (!isMainThread) {
  checkFiles(files)
  if (parentPort) parentPort.postMessage(problems)
} else {
  main()
    .then((list) => {
      if (list.length > 0) {
        process.stdout.write(list.join('\n'))
        process.exit(2)
      }
    })
    .catch((err) => {
      process.stdout.write(err && err.message ? err.message : String(err))
      process.exit(3)
    })
}
