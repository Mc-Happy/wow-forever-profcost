// Model constants (ported from index.html - values unchanged).

export const PROFESSIONS = [
  { id: 171, name: 'Alchemy' },
  { id: 164, name: 'Blacksmithing' },
  { id: 333, name: 'Enchanting' },
  { id: 202, name: 'Engineering' },
  { id: 165, name: 'Leatherworking' },
  { id: 197, name: 'Tailoring' },
  { id: 185, name: 'Cooking' },
  { id: 129, name: 'First Aid' },
] as const
export const ALCHEMY = 171
export const FIRST_AID = 129
export const RELEVEL_TO = 225

/** Classic rank table: rank i covers skill (prev cap, cap]. fee in copper (approximate Classic values). */
export const RANKS = [
  { name: 'Apprentice', cap: 75, level: 5, fee: 10 },
  { name: 'Journeyman', cap: 150, level: 10, fee: 500 },
  { name: 'Expert', cap: 225, level: 20, fee: 10000 },
  { name: 'Artisan', cap: 300, level: 35, fee: 50000 },
] as const

export const AH_CUT = 0.05
export const SAFE_Z = 1.645 // ~95th percentile
export const CRAFT_TIME_COPPER = 1 // tiny per-craft penalty so the optimizer prefers fewer crafts on ties
// Optimizer guards: materials are priced at the lowest listing while big quantities walk deeper into the order book,
// so expected resale is only partly credited and a craft never counts as cheaper than this share of its materials.
export const OPT_NET_FLOOR = 0.2
export const OPT_RESALE_WEIGHT = 0.5
export const UNKNOWN_SALES_WEIGHT = 0.25 // optimizer: AH value of an output without any sales data counts at a quarter
export const EXPIRY_LAGS_H = [2, 8, 24] as const // Classic auction durations
export const DEFAULT_EXPIRY_ALPHA: Record<number, number> = { 2: 0.15, 8: 0.45, 24: 0.08 }
export const MIN_POST_EVENTS = 15
export const TRACK_MIN_HOURS = 12 // listing tracker: observed hours needed before its numbers replace the estimate
export const TRACK_HIGH_HOURS = 48
export const WH_URL = 'https://www.wowhead.com/forever'

export type SellMode = 'vendor' | 'ahFirst' | 'ahOnly'
export const SELL_MODES: Record<SellMode, string> = {
  vendor: 'Vendor only',
  ahFirst: 'AH first, unsold to vendor',
  ahOnly: 'AH only (relist until sold)',
}

// price anomalies
export const ANOMALY_HIGH = 2.5 // listed now >= 2.5x the usual median -> unusual (high)
export const ANOMALY_LOW = 0.4 // <= 0.4x -> unusual (low)
export const BUY_TAIL_CAP = 2 // buying: listings above 2x the usual P75 are not walked into
export const EMPTIED_MAX_QTY = 3
export const EMPTIED_USUAL_QTY = 15

// realistic selling
export const DEFAULT_SALE_RATE = 0.15 // share of listings that sell without tracker numbers (cautious)
export const MAX_POST_PER_ITEM = 5 // units of one item you'd post per 24 h
export const NEAR_FLOOR = 1.05 // competitors = units listed within 5 % of the cheapest price
export const COMPETE_LISTED_SHARE = 0.25 // without an order book: a quarter of the usual listed amount
export const FLOOD_SPAN = 3

export const OVERTIME_PER_RANK = 0.04 // Working Overtime legacy perk, per rank
export const LEARN_GUESS_GAP = 25 // missing learn skill: assume 25 below yellow
export const DEFAULT_CAST_SEC = 3
export const OPT_START_QTY = 20 // optimizer: default quantity a material is priced at (one stack)

export const HOUR = 3600e3
