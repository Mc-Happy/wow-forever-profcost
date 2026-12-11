// Where to list an item: 1c under the floor, unless the floor is a dump (then the usual median); never below what
// the vendor pays. Used by the Transmutes and Sell-through tabs.
import type { Copper } from '../api/types'
import { cutOf } from './houses'
import { bulk, usualPrice } from './pricing'
import { store } from './store'
import { competitorsOf } from './turnover'

export interface PostPrice {
  /** lowest listing now (null = nothing listed) */
  floor: Copper | null
  /** suggested listing price */
  suggest: Copper | null
  /** what you get per unit after the cut */
  net: Copper
  usualMed: Copper | null
  netAtMed: Copper | null
  /** units listed within 5 % of the floor */
  nearFloor: number
  /** floor below the usual P25 with only a few units there: someone dumped, don't follow */
  dumped: boolean
  /** floor below the usual P25 with plenty listed there: the market itself moved down */
  low: boolean
  /** floor above the usual P75: you may wait for it to come down */
  high: boolean
  /** the AH pays less than the vendor even at the suggestion */
  vendorBetter: boolean
  vendor: Copper
}

/** At most this many units at an unusually low floor still count as one seller dumping (not the market moving). */
export const DUMP_MAX_UNITS = 5
export const DUMP_MAX_SHARE = 0.25 // ... or this share of the usual listed amount

/**
 * Where to list the result: 1c under the floor. If the floor is below the usual P25 and only a few units sit there
 * (someone dumped), the usual median instead; if plenty sit there, the market has moved: still undercut, with a
 * warning. Never below what the vendor pays (after the cut).
 */
export function postPrice(out: number): PostPrice {
  const book = store.books.get(out)
  const b = bulk(out)
  const levels = book?.auctions?.length ? book.auctions : null
  const floor = levels ? Math.min(...levels.map((a) => a.price)) : b && !b.stale ? b.price : null
  const u = usualPrice(out)
  const vendor = store.infos.get(out)?.sell ?? 0
  const nearFloor = floor != null ? competitorsOf(out, null).c : 0
  const belowUsual = !!(floor != null && u && floor < u.p25)
  const fewThere = nearFloor <= Math.max(DUMP_MAX_UNITS, DUMP_MAX_SHARE * (u?.qty ?? 0))
  const dumped = belowUsual && fewThere
  const low = belowUsual && !fewThere
  const high = !!(floor != null && u && floor > u.p75)
  let suggest = floor == null ? (u?.med ?? null) : dumped && u ? u.med : Math.max(1, floor - 1)
  const minList = Math.ceil(vendor / (1 - cutOf())) // below this the vendor pays more
  if (suggest != null && suggest < minList) suggest = minList
  const net = suggest != null ? Math.floor(suggest * (1 - cutOf())) : 0
  return {
    floor,
    suggest,
    net,
    usualMed: u?.med ?? null,
    netAtMed: u ? Math.floor(u.med * (1 - cutOf())) : null,
    nearFloor,
    dumped,
    low,
    high,
    vendorBetter: suggest != null && suggest <= minList && vendor > 0,
    vendor,
  }
}
