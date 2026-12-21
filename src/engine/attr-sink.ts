// The canvas data-* hooks (E3 O5): the e2e specs, the harness and the review tool read them, and the frame writes about 35
// of them every frame. The sink keeps the last value of each key and touches the DOM only on a change (as the old setAttr
// did), and `num` / `fixed` / `changed` compare the source numbers before formatting, so a frame where nothing moved builds
// no string at all. One key goes through one door: `num` and `fixed` keys stay numeric, a `changed` key is then written
// with `str` by its caller, a plain `str` key is a string the caller already has.

export interface AttrSink {
  /** The string as it is (deduped like the old setAttr) */
  str(k: string, v: string): void
  /** String(v), formatted only when v differs from the last v of this key */
  num(k: string, v: number): void
  /** v.toFixed(digits), formatted only when v differs from the last v of this key */
  fixed(k: string, v: number, digits: number): void
  /** True (and remembers the values) when any of up to four numbers differ from the last call for k: format, then str */
  changed(k: string, a: number, b?: number, c?: number, e?: number): boolean
}

const same = (a: number, b: number | undefined) => a === b || (a !== a && b !== b)

export function createAttrSink(el: { setAttribute(k: string, v: string): void }): AttrSink {
  const strs = new Map<string, string>()
  const nums = new Map<string, number>()
  const tuples = new Map<string, Float64Array>()
  const str = (k: string, v: string) => {
    if (strs.get(k) === v) return
    strs.set(k, v)
    el.setAttribute(`data-${k}`, v)
  }
  return {
    str,
    num: (k, v) => {
      if (same(v, nums.get(k))) return
      nums.set(k, v)
      str(k, String(v))
    },
    fixed: (k, v, digits) => {
      if (same(v, nums.get(k))) return
      nums.set(k, v)
      str(k, v.toFixed(digits))
    },
    changed: (k, a, b = 0, c = 0, e = 0) => {
      let t = tuples.get(k)
      if (!t) {
        t = new Float64Array(4)
        tuples.set(k, t)
      } else if (same(a, t[0]) && same(b, t[1]) && same(c, t[2]) && same(e, t[3])) return false
      t[0] = a
      t[1] = b
      t[2] = c
      t[3] = e
      return true
    },
  }
}
