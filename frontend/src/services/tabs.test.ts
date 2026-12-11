// Golden tests for the Merchant favor, Alchemy and Market data loads (old page results on the frozen fixtures).
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { alchPlan, alchShopping, alchVisible, craftVsBuy, DEFAULT_ALCH_OPTS } from '../domain/alchemy'
import { favorPlan, favorRanking } from '../domain/favor'
import { makeUnitCost } from '../domain/pricing'
import { resetStore, store } from '../domain/store'
import { ctxFor, frozenMs, golden, goldenSource, hasFixtures } from '../test/golden'
import { loadAlchemy, loadFavor, loadMarketData } from './tabs'

/** The old harness serialized with Map/Set -> arrays (and dropped `r` / `cat` for Alchemy). */
const ser = (v: unknown, drop: string[] = []) =>
  JSON.parse(
    JSON.stringify(v, (k, x) =>
      x instanceof Map ? [...x] : x instanceof Set ? [...x] : drop.includes(k) ? undefined : x,
    ),
  )

describe.skipIf(!hasFixtures)('golden: tabs match the old page', () => {
  beforeAll(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(frozenMs())
  })
  afterAll(() => vi.useRealTimers())
  beforeEach(() => {
    resetStore()
  })

  it('favor', async () => {
    await loadFavor(goldenSource())
    const out: Record<string, unknown> = {}
    for (const locked of [false, true]) {
      const o = { level: 28, bonus: 3, locked }
      out[`ranking-locked-${locked}`] = favorRanking(o).map((r) => ({
        id: r.c.id,
        ok: r.ok,
        per: r.s?.per ?? null,
        fill: r.s?.fill ?? null,
        depth: r.depth ?? null,
      }))
      for (const t of [1000, 1800, 6000]) out[`plan-${t}-locked-${locked}`] = ser(favorPlan(t, o))
    }
    expect(ser(out)).toEqual(golden('favor'))
  })

  it('alchemy', async () => {
    const ctx = ctxFor({ prof: 171, level: 60 })
    const A = await loadAlchemy(goldenSource(), ctx)
    const o = DEFAULT_ALCH_OPTS
    const unitCost = makeUnitCost(A.cat, ctx)
    const vis = alchVisible(A.list, ctx, o)
    const sel = new Map(vis.map((x) => [x.r.id, 20]))
    const drop = ['r', 'cat']
    const got = {
      visible: vis.map((x) => [x.r.id, x.out, x.tier ?? null]),
      craftVsBuy: vis.map((x) => [x.r.id, ser(craftVsBuy(A.cat, x.r, unitCost), drop)]),
      plan: ser(alchPlan(A.cat, ctx, sel, o), drop),
      shopping: ser(alchShopping(A.cat, ctx, sel, o), drop),
    }
    expect(ser(got)).toEqual(golden('alchemy'))
  })

  it('market', async () => {
    const out: Record<string, unknown> = {}
    for (const prof of [202, 197]) {
      resetStore()
      await loadMarketData(goldenSource(), ctxFor(), prof)
      out[prof] = {
        coverage: store.marketCoverage,
        rawHist: store.rawHist.size,
        tracked: store.tracked.size,
        history: [...store.history].sort(([a], [b]) => a - b).slice(0, 400),
      }
    }
    expect(ser(out)).toEqual(golden('market'))
  })
})
