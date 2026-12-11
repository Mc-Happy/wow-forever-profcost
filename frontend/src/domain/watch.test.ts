// Watchlist rules: the cases shared with the backend (watch-cases.json), plus resolveRule / parseItemRef.
import { describe, expect, it } from 'vitest'
import cases from './watch-cases.json'
import {
  advance,
  alertText,
  basisPrice,
  coinText,
  evaluate,
  inQuiet,
  parseItemRef,
  resolveRule,
  type Alert,
  type Guards,
  type Rule,
  type WatchState,
} from './watch'

const OFF: Rule = { target: null, dropPct: null, belowUsualPct: null, rise: false, restock: false, anyChange: false }

describe('evaluate (shared cases)', () => {
  for (const c of cases.evaluate) {
    it(c.name, () => {
      const rule = { ...OFF, ...c.rule } as Rule
      const guards: Guards = { cooldownH: 6, minQty: 1, ...('guards' in c ? c.guards : {}) }
      const last = c.last as WatchState | null
      const now = 'now' in c ? (c.now as number) : 1000
      const usual = 'usual' in c ? (c.usual as number | null) : null
      const a = evaluate(rule, last, c.cur, usual, now, guards)
      expect(a?.kind ?? null).toBe(c.expect)
      if ('from' in c) expect(a?.from).toBe(c.from)
      if ('pct' in c) expect(a?.pct).toBeCloseTo(c.pct as number, 9)
      if ('state' in c) expect(advance(last, c.cur, a, now, guards)).toEqual(c.state)
    })
  }
})

describe('helpers (shared cases)', () => {
  it('inQuiet', () => {
    for (const c of cases.quiet) expect(inQuiet(c.minute, c.start, c.end), JSON.stringify(c)).toBe(c.expect)
  })
  it('coinText', () => {
    for (const [c, t] of cases.coins) expect(coinText(c as number)).toBe(t)
  })
  it('alertText', () => {
    for (const c of cases.text) expect(alertText(c.name, c.alert as Alert)).toEqual({ title: c.title, body: c.body })
  })
  it('basisPrice', () => {
    for (const c of cases.basis) expect(basisPrice(c.levels, c.n), JSON.stringify(c)).toBe(c.expect)
  })
})

describe('resolveRule / parseItemRef', () => {
  it('item parts override defaults, undefined keeps them', () => {
    const d = { ...OFF, dropPct: 10, restock: true }
    expect(resolveRule({ target: 500, dropPct: undefined, restock: false }, d)).toEqual({
      ...d,
      target: 500,
      restock: false,
    })
    expect(resolveRule({ dropPct: null }, d).dropPct).toBeNull()
  })
  it('parses ids and links', () => {
    expect(parseItemRef('14152')).toBe(14152)
    expect(parseItemRef(' #2589 ')).toBe(2589)
    expect(parseItemRef('https://www.wowhead.com/forever/item=14152/robe-of-the-archmage')).toBe(14152)
    expect(parseItemRef('https://www.wowhead.com/classic/item=4333?x=1')).toBe(4333)
    expect(parseItemRef('|cffa335ee|Hitem:19019::::::::60:::::|h[Thunderfury]|h|r')).toBe(19019)
    expect(parseItemRef('robe')).toBeNull()
    expect(parseItemRef('0')).toBeNull()
  })
})

describe('searchItems', () => {
  it('matches every word, listed items first', async () => {
    const { resetStore } = await import('./store')
    const { searchItems } = await import('./watchSearch')
    const store = resetStore()
    store.infos.set(1, {
      id: 1,
      name: 'Robe of Power',
      quality: 3,
      icon: 'inv_robe',
      reqLevel: null,
      subclass: null,
      subclassName: null,
      use: null,
      sell: 0,
      bop: false,
      found: true,
    })
    store.infos.set(2, {
      id: 2,
      name: 'Robe of the Archmage',
      quality: 4,
      icon: null,
      reqLevel: null,
      subclass: null,
      subclassName: null,
      use: null,
      sell: 0,
      bop: false,
      found: true,
    })
    const sum = { items: { 2: { price: 10, quantity: 1 } }, snapshot: '', lastUpdated: '' }
    expect(searchItems('robe', sum).map((h) => h.id)).toEqual([2, 1])
    expect(searchItems('power robe', sum).map((h) => h.id)).toEqual([1])
    expect(searchItems('r', sum)).toEqual([])
    const extra = [{ id: 3, name: 'Robe of Évocation', quality: 2, icon: 'x' }]
    expect(searchItems('evocation', null, extra)[0]).toMatchObject({ id: 3, listed: false, icon: 'x' })
  })
})
