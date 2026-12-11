// Costing: price a resolved plan - AH purchases (walked books), vendor goods, recipes, rank training, leftover income.
import type { Catalog, Copper, Recipe } from '../api/types'
import { RANKS } from './constants'
import type { Resolved } from './materials'
import { sellValue, vendorPrice, walkBook, type SellValue, type Walk } from './pricing'
import { learnInfo, learnSkill, type LearnInfo } from './recipes'
import { runTime } from './time'
import { ahPriceFor, sellThrough, type SellThrough } from './turnover'
import type { Ctx, Plan } from './types'

export interface RankFee {
  name: string
  cost: Copper
  detail: string
}

export function rankFees(from: number, to: number): RankFee[] {
  const fees: RankFee[] = []
  RANKS.forEach((rk, i) => {
    const lb = i === 0 ? 0 : RANKS[i - 1].cap
    const needed = i === 0 ? from <= 1 : from <= lb && lb < to
    if (needed) fees.push({ name: `${rk.name} training`, cost: rk.fee, detail: `level ${rk.level}+` })
  })
  return fees
}

export type AhLine = Walk & { id: number }
export interface VendorLine {
  id: number
  n: number
  unit: Copper
  cost: Copper
}
export type RecipeLine = LearnInfo & { r: Recipe }

export interface LeftLine {
  id: number
  qty: number
  kept?: boolean
  sv: SellValue | null
  turn?: SellThrough | null
  price?: Copper
  ahSold?: number
  unit: Copper
  total: Copper
  certain: Copper
  optimistic?: Copper
  days?: number | null
}

export interface Totals {
  ah: Copper
  vendor: Copper
  recipes: Copper
  ranks: Copper
  income: Copper
  optimisticIncome: Copper
  certainIncome: Copper
  noPrice: number
  thin: number
  tail: number
  unknownRecipes: number
  fixed: Copper
  spend: Copper
  net: Copper
  timeSec: number
  timeKnown: number
  incomeCertainty: number
}

export interface Cost {
  ah: AhLine[]
  vendor: VendorLine[]
  recipes: RecipeLine[]
  ranks: RankFee[]
  left: LeftLine[]
  totals: Totals
  _cat: Catalog
}

export function costRun(cat: Catalog, plan: Plan, res: Resolved, ctx: Ctx): Cost {
  const ah: AhLine[] = [...res.ahBuy].map(([id, q]) => ({ id, ...walkBook(id, q) })).sort((a, b) => b.cost - a.cost)
  const vendor: VendorLine[] = [...res.vendorBuy]
    .map(([id, q]) => {
      const n = Math.ceil(q - 1e-6)
      const p = vendorPrice(cat, id) as number
      return { id, n, unit: p, cost: n * p }
    })
    .sort((a, b) => b.cost - a.cost)
  const recipes: RecipeLine[] = [...res.usedRecipes.values()]
    .map((r) => ({ r, ...learnInfo(cat, r, ctx.faction, ctx.travel === true) }))
    .sort((a, b) => learnSkill(a.r).skill - learnSkill(b.r).skill)
  const ranks = rankFees(plan.from, plan.to)
  const mode = ctx.sellMode ?? 'ahFirst'
  const left: LeftLine[] = res.leftovers
    .map((l): LeftLine => {
      if (l.kept) return { ...l, unit: 0, total: 0, certain: 0, sv: null }
      const sv = sellValue(cat, l.id)
      const optimistic = l.qty * Math.max(sv.ah, sv.vendor)
      const toVendor = {
        ...l,
        sv,
        turn: null,
        ahSold: 0,
        unit: sv.vendor,
        total: l.qty * sv.vendor,
        certain: l.qty * sv.vendor,
      }
      if (mode === 'vendor') return { ...toVendor, optimistic: toVendor.total }
      if (!(sv.ah > sv.vendor)) return { ...toVendor, optimistic }
      const turn = sellThrough(l.id, l.qty, ctx.window ?? 24)
      // realistic price (flooding pushes it towards the usual low end), never below what the vendor pays
      const price = turn.noData ? sv.ah : Math.max(sv.vendor, ahPriceFor(l.id, sv, turn))
      // value of what is expected to sell within the window, rest at vendor: the "certain" part of the income
      const expected = turn.sold * price + (l.qty - turn.sold) * sv.vendor
      if (mode === 'ahOnly') {
        // everything listed on the AH until it sells; days to clear at the rate you can realistically move it
        const days = turn.noData || !((turn.ourPerDay ?? 0) > 0) ? null : l.qty / (turn.ourPerDay as number)
        return {
          ...l,
          sv,
          turn,
          price,
          ahSold: l.qty,
          unit: price,
          total: l.qty * price,
          certain: expected,
          optimistic,
          days,
        }
      }
      // AH income only for units expected to sell within the window; the rest goes to the vendor
      return {
        ...l,
        sv,
        turn,
        price,
        ahSold: turn.sold,
        unit: l.qty ? expected / l.qty : 0,
        total: expected,
        certain: expected,
        optimistic,
      }
    })
    .sort((a, b) => b.total - a.total)
  const sum = <T>(arr: T[], f: (x: T) => number) => arr.reduce((s, x) => s + f(x), 0)
  const base = {
    ah: sum(ah, (x) => x.cost),
    vendor: sum(vendor, (x) => x.cost),
    recipes: sum(recipes, (x) => x.cost),
    ranks: sum(ranks, (x) => x.cost),
    income: sum(left, (x) => x.total),
    optimisticIncome: sum(left, (x) => x.optimistic ?? 0),
    certainIncome: sum(left, (x) => x.certain ?? 0),
    noPrice: ah.filter((x) => x.noPrice).length,
    thin: ah.filter((x) => x.thin).length,
    tail: ah.filter((x) => x.tail).length,
    unknownRecipes: recipes.filter((x) => x.unknown).length,
  }
  const fixed = base.recipes + base.ranks
  const spend = base.ah + base.vendor + fixed
  const tm = runTime(cat, res)
  // vendor: 100 %; AH first: expected ÷ all-sold value; AH only: share of the income expected within the sell window
  const incomeCertainty =
    mode === 'vendor'
      ? 1
      : mode === 'ahOnly'
        ? base.income > 0
          ? base.certainIncome / base.income
          : 1
        : base.optimisticIncome > 0
          ? base.income / base.optimisticIncome
          : 1
  const totals: Totals = {
    ...base,
    fixed,
    spend,
    net: spend - base.income,
    timeSec: tm.sec,
    timeKnown: tm.known,
    incomeCertainty,
  }
  return { ah, vendor, recipes, ranks, left, totals, _cat: cat }
}
