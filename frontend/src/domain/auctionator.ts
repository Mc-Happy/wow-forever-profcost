// Auctionator export: "List Name^search1^search2", search = 14 ';'-separated fields
// query;category;minIlvl;maxIlvl;minLvl;maxLvl;minCrafted;maxCrafted;minPrice;maxPrice;quality;tier;expansion;quantity
import { PROFESSIONS } from './constants'
import { houseOf, pickedHouse } from './houses'
import { itemName } from './names'
import { recipeBuys, type PricedRun } from './run'
import type { Mode } from './types'

export function auctionatorListName(rn: PricedRun, m: Mode): string {
  const name = PROFESSIONS.find((p) => p.id === rn.profId)?.name ?? 'Profession'
  return `${name} ${rn.plan.from}-${rn.plan.to}${rn.relevel ? ' re-level' : ''} (${m})`
}

export const aucClean = (s: unknown): string =>
  String(s)
    .replace(/[\^;"\n\r]/g, '')
    .trim()

export interface AucRow {
  name: string
  qty: number
  /** copper per unit, 0 = no cap */
  max: number
}

export function auctionatorEntries(
  listName: string,
  rows: AucRow[],
  { maxPrice = true }: { maxPrice?: boolean } = {},
): string {
  const gold = (c: number) => (c / 10000).toFixed(4).replace(/\.?0+$/, '')
  const entries = rows.map((x) =>
    [
      `"${aucClean(x.name)}"`,
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      maxPrice && x.max ? gold(x.max) : '',
      '',
      '#',
      '',
      String(x.qty),
    ].join(';'),
  )
  return [aucClean(listName), ...entries].join('^')
}

/**
 * The run's shopping list. Bought at several auction houses ("buy at all my houses"): one list per house, named
 * "… – Blackwater", each with the units to buy there (recipe items go to the picked house's list).
 */
export function auctionatorList(rn: PricedRun, m: Mode, opts: { maxPrice?: boolean } = {}): string {
  const picked = pickedHouse().key
  const byHouse = new Map<string, AucRow[]>([[picked, []]])
  const add = (h: string, r: AucRow) => byHouse.set(h, [...(byHouse.get(h) ?? []), r])
  for (const x of rn.cost[m].ah.filter((x) => !x.noPrice && x.n > 0)) {
    const split = Object.entries(x.byHouse ?? {}).filter(([, n]) => n > 0)
    const bought = split.reduce((a, [, n]) => a + n, 0)
    if (!split.length) add(picked, { name: itemName(rn.cat, x.id), qty: x.n, max: x.maxUnit })
    else {
      // units the books couldn't cover (priced at the median) stay on the picked house's list
      for (const [h, n] of split) add(h, { name: itemName(rn.cat, x.id), qty: Math.round(n), max: x.maxUnit })
      if (x.n - bought > 0) add(picked, { name: itemName(rn.cat, x.id), qty: Math.ceil(x.n - bought), max: x.maxUnit })
    }
  }
  // recipe items: exact name, quantity 1; price cap only when a current listing gives a reliable price
  for (const x of recipeBuys(rn, m)) add(picked, { name: itemName(rn.cat, x.id), qty: 1, max: x.listed ? x.cost : 0 })
  const name = auctionatorListName(rn, m)
  if (byHouse.size === 1) return auctionatorEntries(name, byHouse.get(picked) ?? [], opts)
  return [...byHouse]
    .filter(([, rows]) => rows.length)
    .map(([h, rows]) => auctionatorEntries(`${name} – ${houseOf(h).name}`, rows, opts))
    .join('\n')
}
