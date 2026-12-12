// A small reader for Lua table literals as found in generated addon data files: `X.Y = { ... }` assignments of tables,
// strings, numbers, booleans and nil, with `--` comments. Not a Lua interpreter: code (functions, expressions) is not
// read, only the literal on the right of an assignment.
//
// Tables come back with Lua's own shape: a table with only positional entries is an array; a table with keys (or keys
// and positional entries) is an object whose positional entries sit under "1", "2", … like Lua indices.

export type LuaValue = string | number | boolean | null | LuaValue[] | { [k: string]: LuaValue }

export class LuaParseError extends Error {}

const SPACE = new Set([32, 9, 10, 13, 12, 11])
const isDigit = (c: number) => c >= 48 && c <= 57
const isIdStart = (c: number) => (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95
const isId = (c: number) => isIdStart(c) || isDigit(c)

class Reader {
  pos: number
  readonly src: string
  constructor(src: string, pos = 0) {
    this.src = src
    this.pos = pos
  }

  fail(msg: string): never {
    const line = this.src.slice(0, this.pos).split('\n').length
    throw new LuaParseError(`${msg} (line ${line})`)
  }

  /** Skip whitespace and comments. */
  skip() {
    const s = this.src
    for (;;) {
      const c = s.charCodeAt(this.pos)
      if (SPACE.has(c)) {
        this.pos++
      } else if (c === 45 && s.charCodeAt(this.pos + 1) === 45) {
        // -- comment: block `--[[ … ]]` / `--[==[ … ]==]` or to end of line
        const m = /^\[(=*)\[/.exec(s.slice(this.pos + 2, this.pos + 40))
        if (m) {
          const close = `]${m[1]}]`
          const end = s.indexOf(close, this.pos + 2 + m[0].length)
          this.pos = end < 0 ? s.length : end + close.length
        } else {
          const nl = s.indexOf('\n', this.pos)
          this.pos = nl < 0 ? s.length : nl + 1
        }
      } else {
        return
      }
    }
  }

  value(): LuaValue {
    this.skip()
    const s = this.src
    const c = s.charCodeAt(this.pos)
    if (c === 123) return this.table() // {
    if (c === 34 || c === 39) return this.string(c) // " '
    if (c === 91 && /^\[=*\[/.test(s.slice(this.pos, this.pos + 20))) return this.longString()
    if (isDigit(c) || c === 45 || c === 46) return this.number()
    if (isIdStart(c)) {
      const w = this.ident()
      if (w === 'true') return true
      if (w === 'false') return false
      if (w === 'nil') return null
      this.fail(`unexpected word "${w}"`)
    }
    this.fail(`unexpected character "${s[this.pos] ?? 'end of file'}"`)
  }

  ident(): string {
    const s = this.src
    const start = this.pos
    while (isId(s.charCodeAt(this.pos))) this.pos++
    return s.slice(start, this.pos)
  }

  number(): number {
    const m = /^-?(?:0[xX][0-9a-fA-F]+|(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)/.exec(
      this.src.slice(this.pos, this.pos + 64),
    )
    if (!m) this.fail('bad number')
    this.pos += m[0].length
    return Number(m[0])
  }

  string(quote: number): string {
    const s = this.src
    let out = ''
    let i = this.pos + 1
    let run = i
    for (;;) {
      const c = s.charCodeAt(i)
      if (Number.isNaN(c) || c === 10) {
        this.pos = i
        this.fail('unterminated string')
      }
      if (c === quote) {
        out += s.slice(run, i)
        this.pos = i + 1
        return out
      }
      if (c === 92) {
        // backslash escape
        out += s.slice(run, i)
        const e = s[i + 1]
        const simple: Record<string, string> = {
          n: '\n',
          t: '\t',
          r: '\r',
          a: '\x07',
          b: '\b',
          f: '\f',
          v: '\v',
          '\\': '\\',
          '"': '"',
          "'": "'",
          '\n': '\n',
        }
        if (e in simple) {
          out += simple[e]
          i += 2
        } else if (/\d/.test(e)) {
          const d = /^\d{1,3}/.exec(s.slice(i + 1, i + 4))![0]
          out += String.fromCharCode(Number(d))
          i += 1 + d.length
        } else {
          out += e
          i += 2
        }
        run = i
        continue
      }
      i++
    }
  }

  longString(): string {
    const m = /^\[(=*)\[/.exec(this.src.slice(this.pos, this.pos + 20))!
    const close = `]${m[1]}]`
    let start = this.pos + m[0].length
    if (this.src[start] === '\n') start++ // a newline right after the opening bracket is skipped
    const end = this.src.indexOf(close, start)
    if (end < 0) this.fail('unterminated long string')
    this.pos = end + close.length
    return this.src.slice(start, end)
  }

  table(): LuaValue {
    const s = this.src
    this.pos++ // {
    const arr: LuaValue[] = []
    let obj: Record<string, LuaValue> | null = null
    for (;;) {
      this.skip()
      const c = s.charCodeAt(this.pos)
      if (c === 125) {
        // }
        this.pos++
        break
      }
      if (c === 91 && !/^\[=*\[/.test(s.slice(this.pos, this.pos + 20))) {
        // [key] = value
        this.pos++
        const k = this.value()
        this.skip()
        if (s[this.pos] !== ']') this.fail('expected ]')
        this.pos++
        this.skip()
        if (s[this.pos] !== '=') this.fail('expected =')
        this.pos++
        obj ??= {}
        obj[String(k)] = this.value()
      } else if (isIdStart(c)) {
        // name = value, or a bare true/false/nil
        const save = this.pos
        const name = this.ident()
        this.skip()
        if (s[this.pos] === '=' && s[this.pos + 1] !== '=') {
          this.pos++
          obj ??= {}
          obj[name] = this.value()
        } else {
          this.pos = save
          arr.push(this.value())
        }
      } else {
        arr.push(this.value())
      }
      this.skip()
      const sep = s[this.pos]
      if (sep === ',' || sep === ';') this.pos++
      else if (sep !== '}') this.fail('expected , or }')
    }
    if (!obj) return arr
    arr.forEach((v, i) => (obj[String(i + 1)] = v))
    return obj
  }
}

/** Parse one Lua literal (`{…}`, string, number …) from `src`. */
export function parseLua(src: string): LuaValue {
  const r = new Reader(src)
  const v = r.value()
  r.skip()
  if (r.pos < src.length) r.fail('trailing text after the value')
  return v
}

/**
 * Every `A.B.C = { … }` assignment of a table literal, by its dotted name. Statements that are not a table literal
 * (`X = X or {}`, `local _, GQ = ...`, functions) are ignored.
 */
export function luaAssignments(src: string, only?: (name: string) => boolean): Map<string, LuaValue> {
  const out = new Map<string, LuaValue>()
  const re = /^[ \t]*([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)[ \t]*=[ \t]*(?=\{)/gm
  let m: RegExpExecArray | null
  while ((m = re.exec(src))) {
    const name = m[1]
    if (only && !only(name)) continue
    const r = new Reader(src, re.lastIndex)
    out.set(name, r.value())
    re.lastIndex = r.pos
  }
  return out
}

/** Lua positional entry `i` (1-based) of a parsed table, whichever shape it came back in. */
export function luaAt(t: LuaValue, i: number): LuaValue | undefined {
  if (Array.isArray(t)) return t[i - 1]
  if (t && typeof t === 'object') return t[String(i)]
  return undefined
}
