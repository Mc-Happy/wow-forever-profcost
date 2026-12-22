// JSON contracts served by the backend (`profcost serve`) and by the static snapshot (same shapes).
// Field names mirror the upstream data (Wowhead planner catalog, Undermine/Blizzard order books, tracker stats).

/** Copper. 1 g = 100 s = 10 000 c. */
export type Copper = number

// ---------------------------------------------------------------- Wowhead catalog / guides (/wh/*)
export interface VendorRef {
  npc: number
  price: number
  limited?: boolean | number
  currency?: unknown
  item?: unknown
}

export interface Recipe {
  id: number
  name: string
  learn: number
  /** skill thresholds: orange, yellow, green, grey */
  colors: [number, number, number, number]
  skillUps: number
  /** [itemId, quantity] */
  reagents: [number, number][]
  /** [itemId, min yield, max yield] */
  creates: [number, number?, number?] | null
  trainer: boolean
  cost: number
  cooldown: number
  starter: boolean
  drop: boolean
  quest: boolean
  event: boolean
  vendor: VendorRef[]
  recipeItem: number | null
  reputation: unknown
  specialization: unknown
  forever: boolean
  tools: string[]
  focus: unknown
}

export interface CatalogItem {
  name: string
  quality: number
  type: 'vendor' | 'craft' | 'other' | string
  price: Copper | null
  gathered: boolean
}

export interface Npc {
  name?: string
  zone?: string
  side?: 'A' | 'H' | 'N' | string
}

export interface CatalogJson {
  version: number
  skill: number
  recipes: Recipe[]
  items: Record<string, CatalogItem>
  vendors?: Record<string, Npc>
  tools?: Record<string, { items: number[]; name?: string }>
  specializations?: unknown
}

/** A catalog after loading: indexes added by `loadProfession`. */
export interface Catalog extends CatalogJson {
  byId: Map<number, Recipe>
  /** item id -> recipes creating it (intermediates) */
  creators: Map<number, Recipe[]>
  toolItems: Set<number>
  /** memo: median cast time of the profession's known recipes */
  _castMedian?: number | null
}

export interface GuideStep {
  from: number
  to: number
  recipe: number
  text?: string
  note?: string
}

export interface Guide {
  id: number
  name: string
  official?: boolean
  owner?: string
  steps?: GuideStep[]
}

// ---------------------------------------------------------------- items / spells (/wh/item, /wh/spell)
export interface ItemInfo {
  id: number
  name: string | null
  reqLevel: number | null
  icon: string | null
  subclass: number | null
  subclassName: string | null
  use: string | null
  quality: number | null
  sell: Copper
  bop: boolean
  found: boolean
}

export interface SpellInfo {
  id: number
  castSec: number | null
  instant: boolean
  found: boolean
}

// ---------------------------------------------------------------- auction house (/ah/*)
export interface SummaryItem {
  price: Copper
  quantity: number
  recentMedian?: Copper | null
  seen?: string
}

export interface PriceSummary {
  items: Record<string, SummaryItem>
  snapshot: string
  lastUpdated: string
}

export interface ItemsJson {
  result: PriceSummary
}

export interface BookLevel {
  price: Copper
  quantity: number
}

export interface Book {
  lastUpdated: string
  lastSeen: string | null
  price: Copper
  quantity: number
  auctions: BookLevel[]
  source?: string
}

export interface HourlyPoint {
  snapshot: string
  price: Copper
  quantity: number
}

export interface DailyPoint {
  day: string
  min: Copper
  median: Copper
  max: Copper
  avgQuantity: number
}

export interface History {
  hourly: HourlyPoint[]
  daily: DailyPoint[]
}

/** Compact market series: h = [ts, price, qty], d = [dayTs, min, median, max, avgQty]. */
export interface CompactSeries {
  h: [number, number, number][]
  d: [number, number, number, number, number][]
}

// ---------------------------------------------------------------- tracker stats (/tracker/stats)
export interface TrackerStats {
  observedHours: number
  soldPerDay: number | null
  definiteSoldPerDay: number | null
  expiredPerDay: number | null
  ambiguousPerDay: number | null
  postedPerDay?: number | null
  avgListed: number
  sold: number
  expired: number
  ambiguous: number
  reposted: number
  since: string | null
  lastTs: number | null
  source?: 'blizzard'
}

export interface MarketIds {
  crafted: number[]
  materials: number[]
  byProfession: Record<string, { crafted: number[]; materials: number[] }>
}

// ---------------------------------------------------------------- status payloads
export interface RateStatus {
  remaining: number | null
  limit: number | null
  reset: string | null
  updatedAt: string | null
}

export interface TrackerStatus {
  lastPoll: number | null
  nextPoll: number | null
  lastPolled: number
  lastNew: number
  lastSkipped: string | null
  enabled: boolean
  tracked: number
  source: 'blizzard' | 'undermine'
  maxItems: number
  market: number
  medianObservedHours: number
}

export interface MarketStatus {
  crafted: number
  materials: number
  collected: number
  backfilled: number
  dailyDays: number
  lastSnapshot: string | null
  enabled: boolean
  pending: number | null
  trackedSellers: number
  backfillPointsLastHour: number
  backfillPerHour: number
  error: string | null
}

export interface BnetStatus {
  enabled: boolean
  healthy?: boolean
  region?: string
  namespace?: string
  ruleset?: number
  auctionHouse?: number
  auctionHouseName?: string | null
  tokenValidUntil?: number | null
  snapshot?: string | null
  auctions?: number
  items?: number
  observedHours?: number
  trackedItems?: number
  lastDiff?: Record<string, unknown> | null
  error?: string | null
  nextCheck?: number
  [k: string]: unknown
}

/** Static snapshot manifest (build-static). */
export interface Manifest {
  builtAt: string
  nowTs: string | null
  now: number[]
  series: number[]
  item: number[]
  spell: number[]
  guide: string[]
  /** tooltip texts: "spell:ID" / "item:ID" */
  tip?: string[]
  /** auction houses (only with 2+ houses): the primary one uses the top-level files, others live under h/<key>/ */
  houses?: ManifestHouses
}

export interface HouseInfo {
  key: string
  name: string
  side: 'A' | 'H' | 'N'
  cut: number
  bnetAuctionHouse?: number
  realm?: string
  healthy?: boolean
  snapshot?: number | null
}

export interface ManifestHouses {
  primary: string
  list: HouseInfo[]
  byKey: Record<string, { nowTs: string | null; now: number[]; series: number[] }>
}

/** `/ah/houses` (live backend). */
export interface HousesJson {
  primary: string
  houses: HouseInfo[]
}

/** Anything with item names / qualities / vendor prices by id (a catalog, or a pseudo catalog like FAVOR_CAT). */
export interface ItemsLike {
  items: Record<string, Partial<CatalogItem> | undefined>
}

// ---------------------------------------------------------------- tooltip text (/wh/tip/{spell|item}/{id})
export interface TooltipText {
  id: number
  kind: 'spell' | 'item'
  name: string | null
  /** tooltip as plain text, one line per row */
  text: string
  found: boolean
}

// ---------------------------------------------------------------- Blizzard character profile (/bnet/character/{slug})
interface Named {
  id: number
  name: string
}
interface TypeName {
  type: string
  name?: string
}

export interface BnetEquippedItem {
  slot?: TypeName
  item?: { id: number }
  name?: string
  quality?: TypeName
  inventory_type?: TypeName
  item_class?: Named
  item_subclass?: Named
  stats?: { display?: { display_string?: string } }[]
  enchantments?: {
    enchantment_id?: number
    display_string?: string
    source_item?: Named
    enchantment_slot?: { id?: number; type?: string }
  }[]
}

/** The backend's bundle: profile + equipment + statistics + specializations + professions. */
export interface CharacterJson {
  slug: string
  fetchedAt: number
  profile: {
    name: string
    surname?: string
    level?: number
    faction?: TypeName
    race?: Named
    character_class?: Named
    guild?: Named
  }
  equipment: { equipped_items?: BnetEquippedItem[] } | null
  statistics: Record<string, unknown> | null
  specializations: {
    specialization_groups?: {
      is_active?: boolean
      specializations?: {
        specialization?: Named
        spent_points?: number
        talents?: { talent_rank?: number }[]
      }[]
    }[]
  } | null
  professions: {
    primaries?: ProfessionEntry[]
    secondaries?: ProfessionEntry[]
  } | null
  /** `/character-media` renders (absent in older snapshots, null when Blizzard has none) */
  media?: { assets?: { key?: string; value?: string }[] } | null
  /** history extras (backend `extra_of`); only the dungeon statistics are read here */
  extra?: {
    dungeon?: { entered?: number | null; raids?: number; deaths?: number | null; bosses?: [string, string, number][] }
    /** hunter pets: [name, level, creature, active] */
    pets?: [string, number, string, boolean][]
    /** quests in progress: [id, name] */
    active?: [number, string][]
    guild?: { name: string; members?: number | null }
    /** party-record statistics (see RECORDS in bnet.rs) */
    records?: Record<string, number>
    /** completed quest ids */
    done?: number[]
    /** reputations: [faction, tier, standing name] */
    rep?: [string, number, string][]
  }
  /** QuestieDB details of the quests in progress and their chains (backend routes.rs `quest_info`) */
  questInfo?: QuestInfoBundle
}

interface ProfessionEntry {
  profession?: Named
  skill_points?: number
  max_skill_points?: number
  tiers?: { skill_points?: number; max_skill_points?: number }[]
}

/** A quest giver / ender: NPC, object or item, with up to three spawn points [zone, x, y] (map %). */
export interface QuestActor {
  k: 'npc' | 'obj' | 'item'
  id: number
  name: string
  at: [number, number, number][]
}

/** One quest from QuestieDB (keys absent when unknown); see backend questie.rs `quest`. */
export interface QuestInfo {
  n: string
  /** required level */
  rl?: number
  /** quest (recommended) level */
  ql?: number
  z?: number
  obj?: string
  start?: QuestActor[]
  end?: QuestActor[]
  /** prerequisites: any one of */
  pre?: number[]
  /** prerequisites: all of */
  preAll?: number[]
  next?: number
  /** exclusive with (taking one closes the others) */
  excl?: number[]
  /** this quest is a breadcrumb leading to */
  bcFor?: number
  /** breadcrumbs leading to this quest */
  bc?: number[]
  /** race / class bitmasks (bit = id - 1); absent = everyone */
  races?: number
  classes?: number
  /** objectives: creatures to kill, objects to use, items to collect */
  goals?: QuestGoal[]
  /** the item the quest gives you to use (or starts from) */
  srcItem?: QuestItem
  /** items you need to carry */
  reqItems?: QuestItem[]
  /** reputation rewards: [faction id, amount] */
  rep?: [number, number][]
}

export interface QuestGoal {
  k: 'kill' | 'obj' | 'item'
  id: number
  name: string
}

export interface QuestItem {
  id: number
  name: string
}

export interface QuestInfoBundle {
  quests: Record<string, QuestInfo>
  zones: Record<string, string>
  /** faction id → name, for reputation rewards */
  factions?: Record<string, string>
  source?: string
}
