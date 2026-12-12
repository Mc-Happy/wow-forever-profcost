// Lua table-literal reader: the shapes generated addon data uses (hand-written look-alikes, not copied data).
import { describe, expect, it } from 'vitest'
import { luaAssignments, luaAt, LuaParseError, parseLua } from './luaTable'

describe('parseLua', () => {
  it('reads scalars', () => {
    expect(parseLua('12')).toBe(12)
    expect(parseLua('-3.5')).toBe(-3.5)
    expect(parseLua('1e3')).toBe(1000)
    expect(parseLua('0x1F')).toBe(31)
    expect(parseLua('true')).toBe(true)
    expect(parseLua('nil')).toBe(null)
    expect(parseLua('"a\\"b\\n\\65"')).toBe('a"b\nA')
    expect(parseLua("'it\\'s'")).toBe("it's")
  })

  it('reads arrays, keyed and mixed tables', () => {
    expect(parseLua('{1, 2, "x",}')).toEqual([1, 2, 'x'])
    expect(parseLua('{a=1; b={c=true}}')).toEqual({ a: 1, b: { c: true } })
    expect(parseLua('{[10]={x=1},[25]={y=2}}')).toEqual({ '10': { x: 1 }, '25': { y: 2 } })
    const row = parseLua('{3511,"Back",10,12,1,"spec_a","Alliance",2.07,suffix="of Things",suffixChance=9.3}')
    expect(luaAt(row, 1)).toBe(3511)
    expect(luaAt(row, 8)).toBe(2.07)
    expect(row).toMatchObject({ suffix: 'of Things', suffixChance: 9.3 })
  })

  it('skips comments and long strings', () => {
    expect(parseLua('{ -- one\n a = 1, --[[ block\n ]] b = [[long\ntext]] }')).toEqual({ a: 1, b: 'long\ntext' })
  })

  it('reports where it failed', () => {
    expect(() => parseLua('{a=1 b=2}')).toThrow(LuaParseError)
    expect(() => parseLua('{a="x}')).toThrow(/unterminated string/)
    expect(() => parseLua("'it''")).toThrow(/trailing/)
  })
})

describe('luaAssignments', () => {
  const src = `local _, NS = ...
NS.Data = NS.Data or {}
-- header comment with = { braces }
NS.Data.fooFacts = {
    [200]={name="Thing, \\"quoted\\"",ilvl=22},
}

NS.Data.fooPicks = {
    {200,"Chest",10,10,1,"spec_a","Horde",1.5},
}
function NS:Ignored() return { 1 } end
`
  it('finds every table assignment by dotted name', () => {
    const a = luaAssignments(src)
    expect([...a.keys()]).toEqual(['NS.Data.fooFacts', 'NS.Data.fooPicks'])
    expect(a.get('NS.Data.fooFacts')).toEqual({ '200': { name: 'Thing, "quoted"', ilvl: 22 } })
    expect(a.get('NS.Data.fooPicks')).toEqual([[200, 'Chest', 10, 10, 1, 'spec_a', 'Horde', 1.5]])
  })

  it('can skip tables it does not need', () => {
    const a = luaAssignments(src, (n) => n.endsWith('Picks'))
    expect([...a.keys()]).toEqual(['NS.Data.fooPicks'])
  })
})
