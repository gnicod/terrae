// The engine boundary ratchet (E8a): tools/engine-boundary.mjs --check fails when the engine takes a new app import, a new
// build-env read or pulls a new app file into the v2 runtime. The counts may only go down; a job that cuts an edge lowers
// tools/engine-boundary.baseline.json with --update in the same commit.
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const TOOL = fileURLToPath(new URL('../../tools/engine-boundary.mjs', import.meta.url))

describe('engine boundary ratchet', () => {
  it('no count grows past the checked-in baseline', () => {
    let out = ''
    try {
      out = execFileSync(process.execPath, [TOOL, '--check'], { encoding: 'utf8', stdio: 'pipe' })
    } catch (e) {
      const err = e as { stdout?: string; stderr?: string }
      throw new Error(`engine-boundary --check failed\n${err.stdout ?? ''}${err.stderr ?? ''}`)
    }
    expect(out).toContain('engineToApp')
  })
})

describe('page globals (E8e)', async () => {
  // the plain .mjs tool, untyped: loaded by URL
  const tool = (await import(/* @vite-ignore */ new URL('../../tools/engine-boundary.mjs', import.meta.url).href)) as {
    PAGE_GLOBALS: Record<string, RegExp>
    stripComments(code: string): string
  }
  const hits = (k: string, code: string) => (tool.stripComments(code).match(tool.PAGE_GLOBALS[k]) ?? []).length
  it('counts the page location, not a tag or a key', () => {
    expect(hits('closureLocation', 'new URLSearchParams(window.location.search)')).toBe(1)
    expect(hits('closureLocation', 'const s = location.search')).toBe(1)
    expect(hits('closureLocation', "if (e.tags.location === 'roof') {}; const o = { location: 1 }")).toBe(0)
    expect(hits('closureLocation', '// reads window.location')).toBe(0)
  })
  it('counts storage, dev globals and env reads in code only', () => {
    expect(hits('closureStorage', 'window.localStorage.getItem(k) /* localStorage */')).toBe(1)
    expect(hits('closureDevGlobals', '(window as unknown as { __a?: 1 }).__a = 1; Object.assign(window, { __b: 1 })')).toBe(2)
    expect(hits('closureDevGlobals', "const u = 'https://x.y/z' // window.__c")).toBe(0)
    expect(hits('closureEnv', 'if (import.meta.env.DEV) {}')).toBe(1)
  })
})
