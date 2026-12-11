// Unit tests that need no fixtures (run in CI). The full behaviour is covered by the golden tests (local fixtures).
import { beforeEach, describe, expect, it } from 'vitest'
import type { Catalog, Recipe } from '../api/types'
import { fmtMoneyPlain, parseMoney, potionTier } from './alchemy'
import { auctionatorEntries } from './auctionator'
import { curveCost, curveNext, favorCurve, favorIds, favorOf, FAVOR_CRATES, favorValues } from './favor'
import { legacySegments, toggleLegacySkip, type Segment } from './legacy'
import { walkBook } from './pricing'
import { chance, learnSkill, levelCap, stepStats } from './recipes'
import { medianOf, quantile } from './stats'
import { resetStore, store } from './store'
import { sellThroughFromRate } from './turnover'

const recipe = (over: Partial<Recipe> = {}): Recipe => ({
  id: 1,
  name: 'Test',
  learn: 1,
  colors: [1, 50, 75, 100],
  skillUps: 1,
  reagents: [[10, 2]],
  creates: [20, 1, 1],
  trainer: true,
  cost: 0,
  cooldown: 0,
  starter: false,
  drop: false,
  quest: false,
  event: false,
  vendor: [],
  recipeItem: null,
  reputation: null,
  specialization: null,
  forever: false,
  tools: [],
  focus: null,
  ...over,
})

beforeEach(() => {
  resetStore()
})

describe('money', () => {
  it('parses what players type', () => {
    expect(parseMoney('2s 50c')).toBe(250)
    expect(parseMoney('1.25g')).toBe(12500)
    expect(parseMoney('1g 5c')).toBe(10005)
    expect(parseMoney('45')).toBe(45)
    expect(parseMoney('')).toBe('')
    expect(parseMoney('abc')).toBeNull()
  })
  it('formats plain coins', () => {
    expect(fmtMoneyPlain(10005)).toBe('1g 5c')
    expect(fmtMoneyPlain(0)).toBe('0c')
    expect(fmtMoneyPlain(null)).toBe('')
  })
})

describe('stats', () => {
  it('quantile / median use the nearest rank', () => {
    expect(quantile([1, 2, 3, 4, 5], 0.5)).toBe(3)
    expect(medianOf([5, 1, 4, 2, 3])).toBe(3)
    expect(quantile([], 0.5)).toBeNaN()
  })
})

describe('skill-ups', () => {
  it('orange always, grey never, linear in between', () => {
    const r = recipe()
    expect(chance(r, 10)).toBe(1)
    expect(chance(r, 100)).toBe(0)
    expect(chance(r, 75)).toBeCloseTo(0.5)
  })
  it('Working Overtime adds 4 points per rank', () => {
    store.overtime = 5
    expect(chance(recipe(), 75)).toBeCloseTo(0.7)
  })
  it('expected crafts grow as the recipe turns green', () => {
    const r = recipe()
    const a = stepStats(r, 1, 50)
    const b = stepStats(r, 50, 99)
    expect(a.typical).toBe(49)
    expect(b.typical).toBeGreaterThan(a.typical)
    expect(b.safe).toBeGreaterThanOrEqual(b.typical)
  })
  it('guesses a missing learn skill 25 below yellow', () => {
    expect(learnSkill(recipe({ learn: 0, colors: [0, 60, 70, 80] }))).toEqual({ skill: 35, guessed: true })
    expect(levelCap(28)).toBe(225)
    expect(levelCap(35)).toBe(300)
  })
})

describe('order book walk', () => {
  it('buys cheapest first and prices the rest at the median when supply runs out', () => {
    store.prices = { items: { '10': { price: 100, quantity: 5, recentMedian: 150 } }, snapshot: 's', lastUpdated: 'u' }
    store.books.set(10, {
      lastUpdated: 'u',
      lastSeen: 'u',
      price: 100,
      quantity: 5,
      auctions: [
        { price: 120, quantity: 2 },
        { price: 100, quantity: 3 },
      ],
    })
    const w = walkBook(10, 8)
    expect(w.cost).toBe(3 * 100 + 2 * 120 + 3 * 150)
    expect(w.thin).toBe(true)
    expect(w.available).toBe(5)
  })
})

describe('selling', () => {
  it('Poisson sell-through: certain with huge demand, zero without', () => {
    expect(sellThroughFromRate(1000, 5, 24).pct).toBeCloseTo(1)
    expect(sellThroughFromRate(0, 5, 24).sold).toBe(0)
  })
})

describe('merchant favor', () => {
  it('order-book curve: cost of the n cheapest listed units, NaN beyond supply', () => {
    store.books.set(1, {
      lastUpdated: 'u',
      lastSeen: 'u',
      price: 5,
      quantity: 3,
      auctions: [
        { price: 10, quantity: 1 },
        { price: 5, quantity: 2 },
      ],
    })
    const cv = favorCurve(1)
    expect(curveCost(cv, 2)).toBe(10)
    expect(curveCost(cv, 3)).toBe(20)
    expect(curveCost(cv, 4)).toBeNaN()
    expect(curveNext(cv, 2, 1)).toEqual({ cost: 10, maxUnit: 10, noPrice: false })
  })
  it('favor values: defaults, Performance Bonus as an average, silver on the base value', () => {
    const v = favorValues({ Expert: [99, 'x'] })
    expect(v.Expert).toEqual([99, 30])
    const c = FAVOR_CRATES.find((x) => x.tier === 'Apprentice' && x.quality === 2) as (typeof FAVOR_CRATES)[number]
    expect(favorOf(c, v, 3)).toEqual({ base: 10, eff: 11.5, silver: 500 })
    expect(favorIds()).toContain(248682)
  })
})

describe('legacy planner', () => {
  it('segments end at milestones not earned yet; Alchemy keeps its skill', () => {
    expect(legacySegments(164, [150]).map((s) => [s.from, s.to])).toEqual([
      [1, 225],
      [225, 300],
    ])
    expect(legacySegments(171, [150, 225]).map((s) => [s.from, s.to])).toEqual([[225, 300]])
  })
  it('skipping a step skips the rest of that profession; un-skipping restores the earlier ones', () => {
    const seg = (to: number) => ({ profId: 164, to }) as Segment
    const entries = [{ profId: 164, parts: [seg(150), seg(225), seg(300)] } as unknown as Segment]
    const s1 = toggleLegacySkip(entries, new Set(), '164:225', true)
    expect([...s1].sort()).toEqual(['164:225', '164:300'])
    expect([...toggleLegacySkip(entries, s1, '164:300', false)]).toEqual([])
  })
})

describe('misc', () => {
  it('potion tiers group families', () => {
    expect(potionTier('Greater Healing Potion')).toEqual({ family: 'healing potion', rank: 4 })
    expect(potionTier('Elixir of the Mongoose')).toEqual({ family: 'mongoose', rank: 3 })
  })
  it('Auctionator export format', () => {
    expect(auctionatorEntries('List', [{ name: 'Copper Bar', qty: 20, max: 1234 }])).toBe(
      'List^"Copper Bar";;;;;;;;;0.1234;;#;;20',
    )
  })
  it('catalog type is structurally usable', () => {
    const c = {
      items: {},
      recipes: [],
      byId: new Map(),
      creators: new Map(),
      toolItems: new Set(),
      version: 1,
      skill: 0,
    } as Catalog
    expect(c.byId.size).toBe(0)
  })
})
