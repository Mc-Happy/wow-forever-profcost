// Cross-house comparisons: what an item fetches / costs at each auction house the faction can use, the house where
// it sells better, and buy-here-sell-there opportunities (the Sell-through tab's Cross-house view).
import type { Catalog } from '../api/types'
import { allHouses, inHouse, pickedHouse, storeOfHouse, usableHouses, type House } from './houses'
import { bulk, sellValue, usualPrice, type SellValue } from './pricing'
import { ahPriceFor, sellThrough, type SellThrough } from './turnover'

/** Units a quote assumes you post at once (same as the Sell-through tab). */
export const QUOTE_UNITS = 5

export interface HouseQuote {
  house: House
  /** the faction can use this house */
  usable: boolean
  /** summary data loaded for this house */
  loaded: boolean
  /** lowest listing now (null = nothing listed / no data) */
  price: number | null
  listed: number
  /** usual (14-day median) price */
  usual: number | null
  sv: SellValue
  /** realistic net per unit after this house's cut */
  net: number
  t: SellThrough
  /** units/day you can expect to sell here */
  perDay: number
  /** net × units/day */
  revenuePerDay: number
}

/** One quote per house (usable houses first, then the others for reference). */
export function houseQuotes(cat: Catalog, id: number, windowH = 24): HouseQuote[] {
  const usable = new Set(usableHouses().map((h) => h.key))
  return [...allHouses()]
    .sort((a, b) => Number(usable.has(b.key)) - Number(usable.has(a.key)))
    .map((h) =>
      inHouse(h.key, () => {
        const loaded = storeOfHouse(h.key).prices != null
        const b = bulk(id)
        const sv = sellValue(cat, id)
        const t = sellThrough(id, QUOTE_UNITS, windowH)
        const net = sv.hasAh ? ahPriceFor(id, sv, t) : 0
        const perDay = t.noData ? 0 : Math.max(0, t.ourPerDay ?? 0)
        return {
          house: h,
          usable: usable.has(h.key),
          loaded,
          price: b && !b.stale ? b.price : null,
          listed: b?.qty ?? 0,
          usual: usualPrice(id)?.med ?? null,
          sv,
          net,
          t,
          perDay,
          revenuePerDay: net * perDay,
        }
      }),
    )
}

/**
 * A usable house where the item sells clearly better than at the picked one: a higher net per unit with sales there
 * (or, with equal nets, more units per day). Null when the picked house is best or nothing else is known.
 */
export function betterAt(quotes: HouseQuote[], picked = pickedHouse().key): HouseQuote | null {
  const mine = quotes.find((q) => q.house.key === picked)
  let best: HouseQuote | null = null
  for (const q of quotes) {
    if (q.house.key === picked || !q.usable || !q.loaded || q.t.noData || !(q.net > 0) || !(q.perDay > 0)) continue
    const beats = !mine || !(mine.net > 0) || q.net > mine.net * 1.02
    if (beats && (!best || q.net > best.net)) best = q
  }
  return best
}

export interface CrossRow {
  id: number
  buy: House
  sell: House
  /** average price per unit bought (listings below the break-even only) */
  buyUnit: number
  /** units listed at the buy house below the sell house's net */
  buyable: number
  /** net per unit at the sell house (after its cut) */
  sellNet: number
  margin: number
  /** units per day: what you can buy cheaply and sell at the other house */
  perDay: number
  profitPerDay: number
  /** the sell house's sales numbers are an estimate (< 12 h observed, or hourly totals only) */
  estimated: boolean
  t: SellThrough
}

/**
 * Buy at one house, sell at another: for every ordered pair of usable houses, the listings at the buy house cheaper
 * than the sell house's realistic net (after ITS cut) – a margin per unit times what the sell house absorbs per day.
 */
export function crossRows(cat: Catalog, ids: number[], windowH = 24, minMargin = 1): CrossRow[] {
  const houses = usableHouses()
  if (houses.length < 2) return []
  const rows: CrossRow[] = []
  for (const id of ids) {
    const q = new Map(houseQuotes(cat, id, windowH).map((x) => [x.house.key, x]))
    for (const sell of houses) {
      const s = q.get(sell.key)
      if (!s || !s.loaded || s.t.noData || !(s.net > 0) || !(s.perDay > 0) || s.sv.bop) continue
      for (const buy of houses) {
        if (buy.key === sell.key) continue
        const lv = listings(buy.key, id)
        let units = 0
        let cost = 0
        for (const [p, n] of lv) {
          if (p + minMargin > s.net) break
          units += n
          cost += p * n
        }
        if (!units) continue
        const perDay = Math.min(units, s.perDay)
        const buyUnit = cost / units
        const margin = s.net - buyUnit
        rows.push({
          id,
          buy,
          sell,
          buyUnit,
          buyable: units,
          sellNet: s.net,
          margin,
          perDay,
          profitPerDay: margin * perDay,
          estimated: s.t.source !== 'tracked',
          t: s.t,
        })
      }
    }
  }
  rows.sort((a, b) => b.profitPerDay - a.profitPerDay)
  return rows
}

/**
 * (price, quantity) at a house, cheapest first: its order book, else the summary's lowest listing (the summary's
 * quantity counts every price level, so only a few units are assumed at the lowest price).
 */
function listings(key: string, id: number): [number, number][] {
  const st = storeOfHouse(key)
  const book = st.books.get(id)
  if (book?.auctions?.length)
    return [...book.auctions].sort((a, b) => a.price - b.price).map((a) => [a.price, a.quantity ?? 1])
  const e = st.prices?.items?.[id]
  return e && e.quantity > 0 ? [[e.price, Math.min(e.quantity, QUOTE_UNITS)]] : []
}
