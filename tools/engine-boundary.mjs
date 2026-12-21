#!/usr/bin/env node
// The engine's boundary ratchet (E8a, kept in the terrae repo since E9). The engine is its own repo: it cannot import the
// app it runs in, a game, or anything outside this folder, and it reads no page globals in the v2 runtime. This tool
// counts both and fails when a count grows. The counts may only go down (--update after a cut, in the same commit).
//
//   node tools/engine-boundary.mjs            print the counts, the baseline and the worst offenders
//   node tools/engine-boundary.mjs --check    exit 1 when a count is above the baseline (src/engine/boundary.test.ts)
//   node tools/engine-boundary.mjs --update   write today's counts as the baseline (refuses to raise one; --force does)
//   node tools/engine-boundary.mjs --json     the counts and the lists as JSON
//
// What it reads: every .ts under src/ (no __fixtures__), its relative `import` / `export … from` / `import()` resolved to
// a file, and its bare imports. Paths are relative to the repo root. The counts:
//   engineToApp        non-test imports resolving outside this repo (relative paths leaving the folder) or bare imports of
//                      a package that is not in package.json (dependencies + peerDependencies)
//   engineToAppTests   the same from tests (devDependencies and node: builtins allowed)
//   closureAppDirect   files outside src/ the v2 runtime reaches (value imports from the roots): 0 by construction
//   closureAppAll      the same, not stopping at the first one
//   importMetaEnv      `import.meta.env` reads in non-test engine files (the engine may have none)
// The page globals in the v2 runtime closure (E8e: the engine takes its switches, dev globals and stored lists as options),
// counted in code only (comments stripped), per file of the closure (value imports from the roots):
//   closureLocation    the page's location (`location.search`, `window.location`, `new URLSearchParams(location…)`)
//   closureStorage     localStorage / sessionStorage
//   closureDevGlobals  dev globals on the page (`window.__x`, `(window as …).__x`, `globalThis['__x']`, Object.assign(window, …),
//                      Reflect.deleteProperty(window, …))
//   closureEnv         `import.meta.env` reads
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const BASELINE = join(ROOT, 'tools/engine-boundary.baseline.json')
const ROOTS = ['src/v2-scene/create-world-v2.ts', 'src/engine/index.ts']
const COUNTS = ['engineToApp', 'engineToAppTests', 'closureAppDirect', 'closureAppAll', 'importMetaEnv', 'closureLocation', 'closureStorage', 'closureDevGlobals', 'closureEnv']
const PKG = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
const RUNTIME_DEPS = new Set([...Object.keys(PKG.dependencies ?? {}), ...Object.keys(PKG.peerDependencies ?? {})])
const TEST_DEPS = new Set([...RUNTIME_DEPS, ...Object.keys(PKG.devDependencies ?? {})])
/** The package name of a bare specifier (`@scope/name/x` -> `@scope/name`) */
const pkgOf = (spec) => spec.split('/').slice(0, spec.startsWith('@') ? 2 : 1).join('/')

const isEngine = (f) => f.startsWith('src/')
const isTest = (f) => /\.test\.tsx?$/.test(f)

function walk(dir, out) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name)
    if (e.isDirectory()) {
      if (e.name !== 'node_modules' && e.name !== '__fixtures__') walk(p, out)
    } else if (/\.tsx?$/.test(e.name)) out.push(p)
  }
  return out
}

function resolveSpec(from, spec) {
  const base = resolve(dirname(from), spec)
  for (const c of [base, `${base}.ts`, `${base}.tsx`, join(base, 'index.ts'), join(base, 'index.tsx'), base.replace(/\.js$/, '.ts')]) {
    if (existsSync(c) && statSync(c).isFile()) return c
  }
  return base
}

/** The text without its comments (line comments after code too; a `//` inside a string such as a URL is kept) */
export function stripComments(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' ')).replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1')
}

/** The page-global patterns of the closure counts (see the header) */
export const PAGE_GLOBALS = {
  closureLocation: /\b(?:window|self|globalThis|document)\s*\.\s*location\b|(?<![\w$.'"`])location\s*\.\s*\w+|URLSearchParams\(\s*(?:window\.)?location\b/g,
  closureStorage: /\b(?:localStorage|sessionStorage)\b/g,
  closureDevGlobals: /\b(?:window|globalThis|self)\s*(?:\.\s*__\w+|\[\s*['"`]__\w+)|\(\s*(?:window|globalThis|self)\s+as\b[^;\n]*?\)\s*\.\s*__\w+|(?:Object\.assign|Reflect\.(?:set|deleteProperty|defineProperty))\(\s*(?:window|globalThis|self)\b/g,
  closureEnv: /import\.meta\.env/g,
}

/** Per page-global count: [file, n] for every file of `files` with a hit (code only) */
export function pageGlobals(files, root = ROOT) {
  const out = Object.fromEntries(Object.keys(PAGE_GLOBALS).map((k) => [k, []]))
  for (const f of files) {
    let text
    try {
      text = stripComments(readFileSync(join(root, f), 'utf8'))
    } catch {
      continue
    }
    for (const [k, re] of Object.entries(PAGE_GLOBALS)) {
      const n = text.match(re)?.length ?? 0
      if (n) out[k].push([f, n])
    }
  }
  return out
}

const IMPORT = /(?:import|export)\s+(type\s+)?(?:[^'"]*?\sfrom\s+)?['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)/g

/** Every import edge under src/ (relative ones resolved, bare ones outside the allowed packages as `bare:<spec>`) and the
 * import.meta.env reads per file (paths from `root`) */
export function scan(root = ROOT) {
  const edges = []
  const envReads = new Map()
  for (const file of walk(join(root, 'src'), [])) {
    const from = relative(root, file)
    const text = readFileSync(file, 'utf8')
    const env = text.match(/import\.meta\.env/g)?.length ?? 0
    if (env) envReads.set(from, env)
    for (const m of text.matchAll(IMPORT)) {
      const spec = m[2] ?? m[3]
      if (spec.startsWith('.')) {
        edges.push({ from, to: relative(root, resolveSpec(file, spec)), typeOnly: !!m[1] })
        continue
      }
      if (spec.startsWith('node:') && isTest(from)) continue
      const allowed = isTest(from) ? TEST_DEPS : RUNTIME_DEPS
      if (!allowed.has(pkgOf(spec))) edges.push({ from, to: `bare:${spec}`, typeOnly: !!m[1] })
    }
  }
  return { edges, envReads }
}

/** Every file the v2 runtime reaches through value imports from the roots (engine and app) */
function runtimeFiles(adj, roots = ROOTS) {
  const seen = new Set()
  const queue = [...roots]
  while (queue.length) {
    const f = queue.pop()
    if (seen.has(f)) continue
    seen.add(f)
    for (const e of adj.get(f) ?? []) if (!e.typeOnly) queue.push(e.to)
  }
  return [...seen].sort()
}

function closure(adj, stopAtApp, roots = ROOTS) {
  const seen = new Set()
  const queue = [...roots]
  while (queue.length) {
    const f = queue.pop()
    if (seen.has(f)) continue
    seen.add(f)
    if (stopAtApp && !isEngine(f)) continue
    for (const e of adj.get(f) ?? []) if (!e.typeOnly) queue.push(e.to)
  }
  return [...seen].filter((f) => !isEngine(f)).sort()
}

/** The counts and what is behind them */
export function measure(root = ROOT) {
  const { edges, envReads } = scan(root)
  const out = edges.filter((e) => isEngine(e.from) && !isEngine(e.to))
  const adj = new Map()
  for (const e of edges) if (!isTest(e.from)) (adj.get(e.from) ?? adj.set(e.from, []).get(e.from)).push(e)
  const direct = closure(adj, true)
  const all = closure(adj, false)
  const envFiles = [...envReads].filter(([f]) => isEngine(f) && !isTest(f))
  const runtime = runtimeFiles(adj)
  const globals = pageGlobals(runtime, root)
  const sum = (k) => globals[k].reduce((a, [, n]) => a + n, 0)
  const counts = {
    engineToApp: out.filter((e) => !isTest(e.from)).length,
    engineToAppTests: out.filter((e) => isTest(e.from)).length,
    closureAppDirect: direct.length,
    closureAppAll: all.length,
    importMetaEnv: envFiles.reduce((a, [, n]) => a + n, 0),
    closureLocation: sum('closureLocation'),
    closureStorage: sum('closureStorage'),
    closureDevGlobals: sum('closureDevGlobals'),
    closureEnv: sum('closureEnv'),
  }
  const tally = (key) => Object.entries(out.filter((e) => !isTest(e.from)).reduce((a, e) => ((a[e[key]] = (a[e[key]] ?? 0) + 1), a), {})).sort((a, b) => b[1] - a[1])
  return { counts, byTarget: tally('to'), bySource: tally('from'), direct, all, envFiles: envFiles.sort((a, b) => b[1] - a[1]), runtimeFiles: runtime.length, globals }
}

function readBaseline() {
  return existsSync(BASELINE) ? JSON.parse(readFileSync(BASELINE, 'utf8')) : null
}

function main() {
  const args = process.argv.slice(2)
  const m = measure()
  const base = readBaseline()
  if (args.includes('--json')) {
    console.log(JSON.stringify({ ...m, baseline: base?.counts ?? null }, null, 2))
    return 0
  }
  const grown = base ? COUNTS.filter((k) => m.counts[k] > base.counts[k]) : []
  const shrunk = base ? COUNTS.filter((k) => m.counts[k] < base.counts[k]) : []
  if (args.includes('--update')) {
    if (grown.length && !args.includes('--force')) {
      console.error(`engine-boundary: refusing to raise ${grown.join(', ')} (the counts may only go down; --force if a founder said so)`)
      return 1
    }
    writeFileSync(BASELINE, `${JSON.stringify({ note: 'tools/engine-boundary.mjs: counts may only go down (--update after a cut)', counts: m.counts }, null, 2)}\n`)
    console.log(`engine-boundary: baseline written ${JSON.stringify(m.counts)}`)
    return 0
  }
  for (const k of COUNTS) console.log(`${k.padEnd(18)} ${String(m.counts[k]).padStart(4)}${base ? `  (baseline ${base.counts[k]})` : ''}`)
  if (args.includes('--check')) {
    if (!base) {
      console.error('engine-boundary: no baseline (tools/engine-boundary.baseline.json)')
      return 1
    }
    if (grown.length) {
      console.error(`engine-boundary: ${grown.join(', ')} grew past the baseline: the engine may not import outside this repo`)
      for (const k of grown) if (k === 'engineToApp') console.error(m.bySource.slice(0, 10).map(([f, n]) => `  ${n} ${f}`).join('\n'))
      return 1
    }
    if (shrunk.length) console.log(`engine-boundary: ${shrunk.join(', ')} went down: lower the baseline with --update in this commit`)
    return 0
  }
  console.log('--- engine -> app by target')
  for (const [f, n] of m.byTarget.slice(0, 15)) console.log(`  ${n} ${f}`)
  console.log('--- engine -> app by engine file')
  for (const [f, n] of m.bySource.slice(0, 15)) console.log(`  ${n} ${f}`)
  console.log(`--- app files in the v2 runtime closure, direct: ${m.direct.join(' ')}`)
  console.log(`--- import.meta.env in engine files: ${m.envFiles.map(([f, n]) => `${f} ${n}`).join(', ')}`)
  console.log(`--- page globals in the v2 runtime (${m.runtimeFiles} files):`)
  for (const [k, list] of Object.entries(m.globals)) if (list.length) console.log(`  ${k}: ${list.map(([f, n]) => `${f} ${n}`).join(', ')}`)
  return 0
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main()
