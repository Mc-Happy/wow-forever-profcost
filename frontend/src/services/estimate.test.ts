// Golden test: the TypeScript port must reproduce the old page's results exactly on the frozen fixture data.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { auctionatorList } from '../domain/auctionator'
import { resetStore } from '../domain/store'
import { ctxFor, frozenMs, golden, goldenSource, hasFixtures, runSummary, viaJson } from '../test/golden'
import type { Ctx } from '../domain/types'
import { planLegacy, runEstimate } from './estimate'

const SCENARIOS: Record<string, Partial<Ctx>> = {
  ...Object.fromEntries([171, 164, 333, 202, 165, 197, 185, 129].map((p) => [`estimator-${p}`, { prof: p }])),
  'estimator-202-official': { prof: 202, guide: 'official' },
  'estimator-164-official': { prof: 164, guide: 'official' },
  'estimator-202-vendor': { prof: 202, sellMode: 'vendor' },
  'estimator-202-ahonly': { prof: 202, sellMode: 'ahOnly', window: 48 },
  'estimator-197-time': { prof: 197, timeValue: 50000 },
  'estimator-165-relevel': { prof: 165, relevel: true },
  'estimator-333-lvl28': { prof: 333, level: 28, from: 50, to: 225 },
}

describe.skipIf(!hasFixtures)('golden: estimator and legacy planner match the old page', () => {
  beforeAll(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(frozenMs())
  })
  afterAll(() => vi.useRealTimers())
  beforeEach(() => {
    resetStore()
  })

  for (const [name, over] of Object.entries(SCENARIOS)) {
    it(name, async () => {
      const runs = await runEstimate(goldenSource(), ctxFor(over))
      const want = golden<{ runs: unknown[]; auctionator: string[] }>(name)
      expect(viaJson(runs.map(runSummary))).toEqual(want.runs)
      expect(runs.map((rn) => auctionatorList(rn, 'typical'))).toEqual(want.auctionator)
    })
  }

  it('legacy', async () => {
    const res = await planLegacy(goldenSource(), ctxFor({ level: 28 }), { 171: [150, 225] })
    const totals = (t: {
      ah: number
      vendor: number
      fixed: number
      income: number
      net: number
      noPrice: number
      thin: number
      unknownRecipes: number
    }) => ({
      ah: t.ah,
      vendor: t.vendor,
      fixed: t.fixed,
      income: t.income,
      net: t.net,
      noPrice: t.noPrice,
      thin: t.thin,
      unknownRecipes: t.unknownRecipes,
    })
    const entry = (e: (typeof res.entries)[number]) => ({
      profId: e.profId,
      from: e.from,
      to: e.to,
      pts: e.pts,
      net: e.net,
      crafts: e.crafts,
      rankCost: e.rankCost,
    })
    const got = {
      relevel: res.relevel ? totals(res.relevel.cost.typical.totals) : null,
      entries: res.entries.map(entry),
      locked: res.locked.map((e) => ({ ...entry(e), extraPts: e.extraPts, extraNet: e.extraNet })),
    }
    expect(viaJson(got)).toEqual(golden('legacy'))
  })
})
