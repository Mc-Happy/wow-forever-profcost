// Price risk & timing: cost of a shopping list over time = Σ qty × smoothed price (forward-filled), scaled to today's
// walked order-book cost.
import type { ItemsLike } from '../api/types'
import type { PricedRun } from './run'
import {
  cheapHours,
  priceSeries,
  priceStats,
  recentRisk,
  recentSeries,
  type PriceStats,
  type SeriesPoint,
} from './stats'
import { store } from './store'
import type { Mode } from './types'

export interface BasketItem {
  n: number
  cost: number
  cat: ItemsLike
}
export type BasketLine = BasketItem & { id: number; series: SeriesPoint[]; stats: PriceStats | null }
export interface BasketRisk {
  per: BasketLine[]
  total: number
  noHistory?: boolean
  series?: SeriesPoint[]
  stats?: PriceStats | null
  covered?: number
  verdict?: 'good' | 'normal' | 'wait' | null
  cheap?: ReturnType<typeof cheapHours>
  riskPct?: number
}

export function basketRisk(runs: PricedRun[], m: Mode = 'typical'): BasketRisk | null {
  const items = new Map<number, BasketItem>()
  for (const rn of runs)
    for (const x of rn.cost?.[m]?.ah ?? []) {
      const it = items.get(x.id) ?? { n: 0, cost: 0, cat: rn.cat }
      it.n += x.n
      it.cost += x.cost
      items.set(x.id, it)
    }
  return basketRiskItems(items)
}

/** Same for any shopping list: items = Map(id -> { n, cost (today's walked cost), cat }). */
export function basketRiskItems(
  items: Map<number, BasketItem>,
  { days = null }: { days?: number | null } = {},
): BasketRisk | null {
  if (!items.size) return null
  const per: BasketLine[] = [...items].map(([id, it]) => {
    const all = priceSeries(store.rawHist.get(id)?.hourly)
    const series = days ? recentSeries(all, days) : all
    return { id, ...it, series, stats: priceStats(series) }
  })
  const grid = [...new Set(per.flatMap((x) => x.series.map((y) => y.t)))].sort((a, b) => a - b)
  if (grid.length < 24) return { per, total: per.reduce((a, x) => a + x.cost, 0), noHistory: true }
  const idx = per.map(() => 0)
  const lastP: (number | null)[] = per.map((x) => (x.series.length ? null : x.cost / Math.max(1, x.n)))
  const raw = grid.map((t) => {
    let sum = 0
    per.forEach((x, i) => {
      while (idx[i] < x.series.length && x.series[idx[i]].t <= t) {
        lastP[i] = x.series[idx[i]].p
        idx[i] += 1
      }
      sum += x.n * (lastP[i] ?? x.series[0]?.p ?? x.cost / Math.max(1, x.n))
    })
    return { t, p: sum }
  })
  const total = per.reduce((a, x) => a + x.cost, 0)
  const scale = raw[raw.length - 1].p > 0 ? total / raw[raw.length - 1].p : 1
  const series = raw.map((x) => ({ t: x.t, p: x.p * scale }))
  const stats = priceStats(series)
  const covered = per.filter((x) => x.series.length).reduce((a, x) => a + x.cost, 0) / Math.max(1, total)
  const verdict = !stats ? null : stats.pct <= 0.25 ? 'good' : stats.pct >= 0.75 ? 'wait' : 'normal'
  return {
    per,
    series,
    stats,
    total,
    covered,
    verdict,
    cheap: cheapHours(series),
    riskPct: stats ? recentRisk(series) : 0,
  }
}
