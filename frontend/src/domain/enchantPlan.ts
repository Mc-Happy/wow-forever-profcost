// Enchant planner: for every equipped item, the enchants that fit, valued with the build's stat weights against the
// enchant already on it, and priced from the AH (reagents for an enchanter, or the finished item / its materials).
import type { Catalog, Copper } from '../api/types'
import { ahMode, pickedHouse } from './houses'
import { statValue, type Weights } from './buildWeights'
import type { Character, Gear } from './character'
import { ENCHANTING, fits, type Candidate } from './enchantCatalog'
import { avgYield, makeUnitCost, vendorPrice, walkBook, type UnitCostFn, type Walk } from './pricing'
import { MERCHANTS_FAVOR, recipeSources, vendorsFor } from './enchanterReq'
import { learnSkill } from './recipes'

/** "Best value" must give at least this share of the best upgrade's gain. */
export const VALUE_MIN_SHARE = 0.5

export interface MatLine {
  id: number
  qty: number
  source: 'vendor' | 'ah' | 'craft' | 'none'
  total: Copper | null
  unit: Copper | null
  walk: Walk | null
}

export interface EnchantCost {
  /** cheapest total, null = no price for something */
  total: Copper | null
  how: 'enchanter' | 'buy' | 'craft' | 'none'
  /** reagents for the enchant spell, or for crafting the item */
  mats: MatLine[]
  matsTotal: Copper | null
  /** finished item on the AH (item enchants only) */
  buy: Walk | null
  /** tip for the enchanter (spell enchants only) */
  tip: Copper
  /** a party member can cast / craft it ("First Surname"): no tip, and crafting is a real option */
  byParty?: string | null
}

export interface Option {
  cand: Candidate
  value: number
  /** value minus the current enchant's value */
  gain: number
  cost: EnchantCost
  /** gain per gold (null without a price or gain) */
  perGold: number | null
  /** why it can't be used now ("needs level 40", "item level 45+") */
  blocked: string | null
  /** the same, structured: what is missing and by how much */
  block: Block | null
  /** manual value used instead of the parsed stats */
  manual: boolean
}

export interface SlotPlan {
  gear: Gear
  current: number
  /** permanent options, best gain first */
  options: Option[]
  /** temporary ones (oils, stones), best gain first */
  temporary: Option[]
  /** highest gain that is usable now */
  best: Option | null
  /** best gain per gold among the usable upgrades */
  value: Option | null
}

export interface Block {
  kind: 'level' | 'itemLevel' | 'skill'
  /** levels / item levels / skill points still missing */
  gap: number
}

export interface PlanOpts {
  weights: Weights
  /** copper paid to the enchanter on top of the reagents */
  tip: Copper
  /** item ids → item level (from the equipped items' tooltips) */
  itemLevels: Map<number, number | null>
  /** candidate key → manual value (points) for procs and effects that can't be parsed */
  manual: Record<string, number>
  faction: string
  /** Enchanting skill of the enchanter you use; null = any enchanter (no limit) */
  enchanterSkill?: number | null
  /** party crafters (best member per profession): they cast without a tip and craft kits / stones */
  party?: PartyCrafterRef[]
}

export interface PartyCrafterRef {
  prof: number
  skill: number
  who: string
}

/** The party member who can make this candidate (casts the spell / crafts the item), if any. */
export function partyMaker(c: Candidate, party: PartyCrafterRef[] | undefined): PartyCrafterRef | null {
  if (!party?.length || c.prof == null || !c.recipe) return null
  const need = learnSkill(c.recipe).skill
  return party.find((p) => p.prof === c.prof && p.skill >= need) ?? null
}

function matLine(cat: Catalog | undefined, id: number, qty: number, unitCost: UnitCostFn | null): MatLine {
  const vp = cat ? vendorPrice(cat, id) : null
  if (vp != null) return { id, qty, source: 'vendor', total: vp * qty, unit: vp, walk: null }
  const w = walkBook(id, qty)
  const craft = unitCost?.(id)
  const craftTotal = craft?.source === 'craft' ? craft.price * qty : null
  const ahTotal = w.noPrice ? null : w.cost
  if (craftTotal != null && (ahTotal == null || craftTotal < ahTotal))
    return { id, qty, source: 'craft', total: craftTotal, unit: craftTotal / qty, walk: w }
  if (ahTotal != null) return { id, qty, source: 'ah', total: ahTotal, unit: ahTotal / qty, walk: w }
  return { id, qty, source: 'none', total: null, unit: null, walk: w }
}

function sumMats(lines: MatLine[]): Copper | null {
  let s = 0
  for (const l of lines) {
    if (l.total == null) return null
    s += l.total
  }
  return s
}

// memoized per catalog AND per auction-house setting (picked house / "buy at all my houses")
const unitCosts = new WeakMap<Catalog, { key: string; f: UnitCostFn }>()
function unitCostFor(cat: Catalog | undefined, faction: string): UnitCostFn | null {
  if (!cat) return null
  const key = `${pickedHouse().key}|${ahMode()}|${faction}`
  let m = unitCosts.get(cat)
  if (!m || m.key !== key) {
    m = { key, f: makeUnitCost(cat, { faction }) }
    unitCosts.set(cat, m)
  }
  return m.f
}

/** Prices are read from the store: call again (or `resetCostMemo`) after loading new books. */
export function resetCostMemo(cat: Catalog) {
  unitCosts.delete(cat)
}

export function enchantCost(
  c: Candidate,
  cats: Map<number, Catalog>,
  opts: Pick<PlanOpts, 'tip' | 'faction' | 'party'>,
): EnchantCost {
  const maker = partyMaker(c, opts.party)
  const byParty = maker?.who ?? null
  const cat = c.prof != null ? cats.get(c.prof) : undefined
  const uc = unitCostFor(cat, opts.faction)
  const recipeMats = (c.recipe?.reagents ?? []).map(([id, q]) =>
    matLine(cat, id, c.kind === 'item' && c.recipe ? q / avgYield(c.recipe) : q, uc),
  )
  const matsTotal = c.recipe ? sumMats(recipeMats) : null
  if (c.kind === 'spell') {
    const tip = maker ? 0 : opts.tip
    const total = matsTotal == null ? null : matsTotal + tip
    return { total, how: total == null ? 'none' : 'enchanter', mats: recipeMats, matsTotal, buy: null, tip, byParty }
  }
  const buy = walkBook(c.id, 1)
  const buyTotal = buy.noPrice ? null : buy.cost
  let how: EnchantCost['how'] = 'none'
  let total: Copper | null = null
  if (buyTotal != null && (matsTotal == null || buyTotal <= matsTotal)) {
    how = 'buy'
    total = buyTotal
  } else if (matsTotal != null) {
    how = 'craft'
    total = matsTotal
  }
  return { total, how, mats: recipeMats, matsTotal, buy, tip: 0, byParty }
}

function blockedReason(
  c: Candidate,
  ch: Character,
  g: Gear,
  itemLevels: Map<number, number | null>,
  enchanterSkill: number | null,
  byParty: string | null = null,
): { text: string; block: Block } | null {
  const e = c.effect
  if (e.reqLevel != null && e.reqLevel > ch.level)
    return { text: `needs level ${e.reqLevel}`, block: { kind: 'level', gap: e.reqLevel - ch.level } }
  if (e.minItemLevel != null) {
    const il = itemLevels.get(g.id)
    if (il != null && il < e.minItemLevel)
      return {
        text: `needs item level ${e.minItemLevel}+ (this is ${il})`,
        block: { kind: 'itemLevel', gap: e.minItemLevel - il },
      }
  }
  // only Enchanting spells: kits, scopes, stones and oils can be bought on the AH (a party enchanter who can cast it
  // counts too)
  if (enchanterSkill != null && c.kind === 'spell' && c.prof === ENCHANTING && c.recipe && !byParty) {
    const need = learnSkill(c.recipe).skill
    if (need > enchanterSkill)
      return { text: `needs Enchanting ${need}`, block: { kind: 'skill', gap: need - enchanterSkill } }
  }
  return null
}

const isUsable = (o: Option) => !o.blocked && o.gain > 1e-9 && o.cost.total != null

export function slotPlan(
  g: Gear,
  ch: Character,
  cands: Candidate[],
  cats: Map<number, Catalog>,
  opts: PlanOpts,
): SlotPlan {
  const cur = g.enchant
  const curManual = cur?.sourceItem ? opts.manual[`item:${cur.sourceItem.id}`] : undefined
  const current = cur ? (curManual ?? statValue(cur.effect.stats, opts.weights)) : 0
  const options: Option[] = []
  const temporary: Option[] = []
  for (const c of cands) {
    if (!fits(c.rule, g)) continue
    const manualV = opts.manual[c.key]
    const manual = manualV != null && isFinite(manualV)
    const value = manual ? manualV : statValue(c.effect.stats, opts.weights)
    const gain = c.effect.temporary ? value : value - current
    const cost = enchantCost(c, cats, opts)
    const perGold = cost.total != null && cost.total > 0 && gain > 0 ? gain / (cost.total / 10000) : null
    const br = blockedReason(c, ch, g, opts.itemLevels, opts.enchanterSkill ?? null, cost.byParty ?? null)
    const o: Option = {
      cand: c,
      value,
      gain,
      cost,
      perGold,
      blocked: br?.text ?? null,
      block: br?.block ?? null,
      manual,
    }
    ;(c.effect.temporary ? temporary : options).push(o)
  }
  const byGain = (a: Option, b: Option) =>
    b.gain - a.gain || (a.cost.total ?? Infinity) - (b.cost.total ?? Infinity) || a.cand.name.localeCompare(b.cand.name)
  options.sort(byGain)
  temporary.sort(byGain)
  const usable = options.filter(isUsable)
  const best = usable[0] ?? null
  // best value: the most gain per gold among options worth at least half the best gain (a 7-copper +0.8 isn't "value")
  const value =
    usable
      .filter((o) => o.perGold != null && best && o.gain >= VALUE_MIN_SHARE * best.gain)
      .sort((a, b) => (b.perGold ?? 0) - (a.perGold ?? 0))[0] ?? null
  return { gear: g, current, options, temporary, best, value }
}

/** Slots that take enchants in this game version (shirt, tabard, rings, trinkets, ammo don't). */
const ENCHANTABLE = new Set([
  'HEAD',
  'NECK',
  'SHOULDER',
  'CHEST',
  'WAIST',
  'LEGS',
  'FEET',
  'WRIST',
  'HANDS',
  'BACK',
  'MAIN_HAND',
  'OFF_HAND',
  'RANGED',
])

export function planAll(ch: Character, cands: Candidate[], cats: Map<number, Catalog>, opts: PlanOpts): SlotPlan[] {
  return ch.gear.filter((g) => ENCHANTABLE.has(g.slot)).map((g) => slotPlan(g, ch, cands, cats, opts))
}

export interface PlanPick {
  slot: SlotPlan
  option: Option
}

export interface Budgeted {
  picks: PlanPick[]
  cost: Copper
  gain: number
  /** slots with a usable upgrade but no pick: the cheapest upgrade there (nothing fit what was left) */
  skipped: PlanPick[]
}

/** Frontier cap: above this many (cost, gain) points, costs are bucketed (only matters for huge catalogs). */
const FRONTIER_MAX = 4000

interface PlanState {
  cost: Copper
  /** optimiser score (net gain) */
  gain: number
  prev: PlanState | null
  pick: PlanPick | null
}

/** Keeps the states no other state beats on both cost and gain (cheapest first, gain rising). */
function pareto(states: PlanState[], budget: Copper): PlanState[] {
  states.sort((a, b) => a.cost - b.cost || b.gain - a.gain)
  let out: PlanState[] = []
  let top = -Infinity
  for (const st of states)
    if (st.gain > top + 1e-9) {
      out.push(st)
      top = st.gain
    }
  if (out.length > FRONTIER_MAX) {
    const step = budget / FRONTIER_MAX
    const thin: PlanState[] = []
    for (const st of out) {
      const last = thin[thin.length - 1]
      if (last && Math.floor(last.cost / step) === Math.floor(st.cost / step)) thin[thin.length - 1] = st
      else thin.push(st)
    }
    out = thin
  }
  return out
}

/** An option's score for the optimiser: gain minus what its gold is worth at `minPerGold` points per gold. */
export const netGain = (o: Option, minPerGold: number) => o.gain - (minPerGold * (o.cost.total ?? 0)) / 10000

/**
 * One enchant per slot, maximising the total of gain − cost × `minPerGold` (points per gold): an enchant, or a step to a
 * higher tier, is only taken when its extra gain pays at least `minPerGold` per extra gold (0 = any gain counts).
 * Without a budget: the best such tier in every slot. With one: the best combination that fits (exact; every usable
 * tier of every slot is considered), cheaper on ties.
 */
export function budgetPlan(slots: SlotPlan[], budget: Copper | null, minPerGold = 0): Budgeted {
  const total = (picks: PlanPick[]) => ({
    cost: picks.reduce((a, p) => a + (p.option.cost.total ?? 0), 0),
    gain: picks.reduce((a, p) => a + p.option.gain, 0),
  })
  const worth = (o: Option) => isUsable(o) && netGain(o, minPerGold) > 1e-9
  if (budget == null) {
    const picks = slots.flatMap((slot) => {
      const best = slot.options
        .filter(worth)
        .sort(
          (a, b) =>
            netGain(b, minPerGold) - netGain(a, minPerGold) ||
            b.gain - a.gain ||
            (a.cost.total ?? 0) - (b.cost.total ?? 0),
        )[0]
      return best ? [{ slot, option: best }] : []
    })
    return { picks, ...total(picks), skipped: [] }
  }
  let front: PlanState[] = [{ cost: 0, gain: 0, prev: null, pick: null }]
  for (const slot of slots) {
    const opts = slot.options.filter((o) => worth(o) && (o.cost.total ?? Infinity) <= budget)
    if (!opts.length) continue
    const next = [...front]
    for (const st of front)
      for (const o of opts) {
        const cost = st.cost + (o.cost.total ?? 0)
        if (cost <= budget)
          next.push({ cost, gain: st.gain + netGain(o, minPerGold), prev: st, pick: { slot, option: o } })
      }
    front = pareto(next, budget)
  }
  const picks: PlanPick[] = []
  for (let st: PlanState | null = front[front.length - 1]; st; st = st.prev) if (st.pick) picks.unshift(st.pick)
  const picked = new Set(picks.map((p) => p.slot))
  const skipped = slots
    .filter((s) => !picked.has(s))
    .flatMap((s) => {
      const cheapest = s.options
        .filter(isUsable)
        .sort((a, b) => (a.cost.total ?? 0) - (b.cost.total ?? 0) || b.gain - a.gain)[0]
      return cheapest ? [{ slot: s, option: cheapest }] : []
    })
  return { picks, ...total(picks), skipped }
}

/** How far past a limit a near miss may be: budget share, character levels, enchanter skill points. */
export const NEAR = { budgetShare: 0.25, budgetMin: 5000, levels: 3, skill: 25 }

export interface NearMiss {
  slot: SlotPlan
  option: Option
  /** the plan's pick in that slot (null = nothing picked there) */
  from: Option | null
  extraGain: number
  /** extra copper over the pick */
  extraCost: Copper
  /** what it overshoots: the budget (by `over` copper), the efficiency limit, or a level / skill requirement */
  kind: 'budget' | 'efficiency' | 'level' | 'skill'
  /** copper over the budget for 'budget'; the step's gain per gold for 'efficiency'; missing levels / skill otherwise */
  over: number
  /** for level / skill misses: also over the budget by this much (0 = would fit) */
  overBudget: Copper
}

/**
 * Enchants just past the plan's limits that would add gain over its picks: upgrades a little over the budget, and
 * enchants a few character levels or enchanter skill points away. At most `perSlot` per slot, smallest overshoot first.
 */
export function nearMisses(
  slots: SlotPlan[],
  plan: Budgeted,
  budget: Copper | null,
  perSlot = 2,
  minPerGold = 0,
): NearMiss[] {
  const left = budget == null ? Infinity : Math.max(0, budget - plan.cost)
  const slack = budget == null ? 0 : Math.max(NEAR.budgetMin, budget * NEAR.budgetShare)
  const pickOf = new Map(plan.picks.map((p) => [p.slot, p.option]))
  const out: NearMiss[] = []
  for (const slot of slots) {
    const from = pickOf.get(slot) ?? null
    const base = from?.gain ?? 0
    const baseCost = from?.cost.total ?? 0
    const found: NearMiss[] = []
    for (const o of slot.options) {
      if (o.cost.total == null || o.gain <= base + 1e-9) continue
      const extraCost = o.cost.total - baseCost
      const overBudget = Math.max(0, extraCost - left)
      const m = { slot, option: o, from, extraGain: o.gain - base, extraCost, overBudget }
      if (!o.block) {
        if (overBudget > 0 && overBudget <= slack) found.push({ ...m, kind: 'budget', over: overBudget })
        else if (overBudget === 0 && minPerGold > 0 && extraCost > 0) {
          const perGold = (o.gain - base) / (extraCost / 10000)
          if (perGold < minPerGold) found.push({ ...m, kind: 'efficiency', over: perGold })
        }
      } else if (overBudget <= slack) {
        const b = o.block
        if (b.kind === 'level' && b.gap <= NEAR.levels) found.push({ ...m, kind: 'level', over: b.gap })
        if (b.kind === 'skill' && b.gap <= NEAR.skill) found.push({ ...m, kind: 'skill', over: b.gap })
      }
    }
    // per kind: the cheapest step up first, then the biggest gain
    const pickSome = (xs: NearMiss[]) => {
      const byCost = [...xs].sort((a, b) => a.extraCost - b.extraCost || b.extraGain - a.extraGain)
      const byGain = [...xs].sort((a, b) => b.extraGain - a.extraGain || a.extraCost - b.extraCost)
      const res: NearMiss[] = []
      for (const x of [byCost[0], byGain[0], ...byCost]) if (x && !res.includes(x) && res.length < perSlot) res.push(x)
      return res
    }
    out.push(
      ...pickSome(found.filter((x) => x.kind === 'budget')),
      // efficiency: the step closest to paying off first
      ...found
        .filter((x) => x.kind === 'efficiency')
        .sort((a, b) => b.over - a.over || b.extraGain - a.extraGain)
        .slice(0, perSlot),
      ...pickSome(found.filter((x) => x.kind === 'level' || x.kind === 'skill')),
    )
  }
  const rank = (m: NearMiss) =>
    m.kind === 'budget'
      ? m.over / Math.max(1, slack)
      : m.kind === 'efficiency'
        ? 1 - m.over / minPerGold
        : m.kind === 'level'
          ? m.over / NEAR.levels
          : m.over / NEAR.skill
  return out.sort((a, b) => rank(a) - rank(b) || b.extraGain - a.extraGain)
}

/** A slot's usable enchants, lowest tier (least gain) first: what the ◀ ▶ stepper walks through. */
export function tiers(slot: SlotPlan): Option[] {
  return slot.options
    .filter(isUsable)
    .sort(
      (a, b) => a.gain - b.gain || (a.cost.total ?? 0) - (b.cost.total ?? 0) || a.cand.name.localeCompare(b.cand.name),
    )
}

export interface Choices {
  /** gear.slot of unticked slots: out of the plan, the budget goes to the others */
  excluded: Set<string>
  /** gear.slot → candidate key the user stepped to (null = no enchant); only that slot changes */
  chosen: Map<string, string | null>
}

export interface ChosenPlan extends Budgeted {
  /** the optimiser's picks before the user's choices */
  base: Budgeted
  /** copper over the budget after the user's choices (0 = fits or no budget) */
  overBudget: Copper
}

/**
 * The optimiser's plan over the ticked slots, then the user's tier choices on top (other slots untouched, the total may
 * go over the budget). A choice whose enchant is no longer a usable tier (weights or prices changed) is ignored.
 */
export function applyChoices(slots: SlotPlan[], budget: Copper | null, ch: Choices, minPerGold = 0): ChosenPlan {
  const included = slots.filter((s) => !ch.excluded.has(s.gear.slot))
  const base = budgetPlan(included, budget, minPerGold)
  const pickOf = new Map(base.picks.map((p) => [p.slot, p.option]))
  const picks: PlanPick[] = []
  for (const slot of included) {
    let option = pickOf.get(slot) ?? null
    if (ch.chosen.has(slot.gear.slot)) {
      const key = ch.chosen.get(slot.gear.slot)
      if (key === null) option = null
      else {
        const t = tiers(slot).find((o) => o.cand.key === key)
        if (t) option = t
      }
    }
    if (option) picks.push({ slot, option })
  }
  const cost = picks.reduce((a, p) => a + (p.option.cost.total ?? 0), 0)
  const picked = new Set(picks.map((p) => p.slot))
  return {
    picks,
    cost,
    gain: picks.reduce((a, p) => a + p.option.gain, 0),
    skipped: base.skipped.filter((p) => !picked.has(p.slot)),
    base,
    overBudget: budget == null ? 0 : Math.max(0, cost - budget),
  }
}

/** Everything to buy for the picks (reagents for enchants, finished items), merged by item. */
export function shoppingList(picks: PlanPick[]): { id: number; qty: number; total: Copper; max: Copper }[] {
  const m = new Map<number, { id: number; qty: number; total: Copper; max: Copper }>()
  const add = (id: number, qty: number, total: Copper, max: Copper) => {
    const e = m.get(id) ?? { id, qty: 0, total: 0, max: 0 }
    e.qty += qty
    e.total += total
    e.max = Math.max(e.max, max)
    m.set(id, e)
  }
  for (const { option } of picks) {
    const c = option.cost
    if (c.how === 'buy' && c.buy) add(option.cand.id, 1, c.buy.cost, c.buy.maxUnit)
    else
      for (const l of c.mats)
        if (l.source === 'ah' && l.total != null)
          add(l.id, Math.ceil(l.qty - 1e-6), l.total, l.walk?.maxUnit ?? l.unit ?? 0)
  }
  return [...m.values()].sort((a, b) => b.total - a.total)
}

export interface RecipeLine {
  /** recipe item (formula, pattern, schematic, plans) */
  id: number
  /** names of the picked enchants that need it */
  forNames: string[]
  source: 'ah' | 'vendor' | 'favor' | 'none'
  /** gold price (null: favor only or no price) */
  total: Copper | null
  /** highest unit price walked (Auctionator max price) */
  max: Copper
  /** vendor NPC name (source = vendor) */
  vendor?: string
  /** Merchant's Favor price (source = favor) */
  favor?: number
}

/**
 * Recipe items the picks need: one per recipe (shared by several picks = listed once). Only picks someone makes need one
 * (an enchant, or an item whose cheapest way is crafting); ready-made items bought on the AH don't. Price = the cheaper of
 * the AH and a vendor selling it for gold to `faction`; Merchant's Favor vendors are reported without gold.
 */
export function recipeLines(picks: PlanPick[], cats: Map<number, Catalog>, faction: string): RecipeLine[] {
  const out = new Map<number, RecipeLine>()
  for (const { option } of picks) {
    const c = option.cand
    const r = c.recipe
    if (!r?.recipeItem || c.prof == null) continue
    if (c.kind === 'item' && option.cost.how !== 'craft') continue
    const prev = out.get(r.recipeItem)
    if (prev) {
      prev.forNames.push(c.name)
      continue
    }
    const cat = cats.get(c.prof)
    const npcs = cat
      ? recipeSources(cat, r).flatMap((s) => (s.kind === 'vendor' ? vendorsFor(s.npcs, faction) : []))
      : []
    const goldVendor = npcs.filter((n) => !n.currency && n.price > 0).sort((a, b) => a.price - b.price)[0]
    const favorVendor = npcs.find((n) => n.currency?.[0] === MERCHANTS_FAVOR)
    const w = walkBook(r.recipeItem, 1)
    const ah = w.noPrice ? null : w.cost
    let line: RecipeLine
    if (goldVendor && (ah == null || goldVendor.price <= ah))
      line = {
        id: r.recipeItem,
        forNames: [c.name],
        source: 'vendor',
        total: goldVendor.price,
        max: 0,
        vendor: goldVendor.name,
      }
    else if (ah != null) line = { id: r.recipeItem, forNames: [c.name], source: 'ah', total: ah, max: w.maxUnit }
    else if (favorVendor)
      line = {
        id: r.recipeItem,
        forNames: [c.name],
        source: 'favor',
        total: null,
        max: 0,
        favor: favorVendor.currency![1],
      }
    else line = { id: r.recipeItem, forNames: [c.name], source: 'none', total: null, max: 0 }
    out.set(r.recipeItem, line)
  }
  return [...out.values()].sort((a, b) => (b.total ?? -1) - (a.total ?? -1))
}

/** WoW chat lines are cut at 255 characters. */
export const CHAT_MAX = 255

/** Chat money: 1g 50s, 75s, 20c. */
export function chatMoney(c: Copper): string {
  const g = Math.floor(c / 10000)
  const s = Math.floor((c % 10000) / 100)
  const cu = Math.round(c % 100)
  return [g ? `${g}g` : '', s ? `${s}s` : '', cu && !g ? `${cu}c` : ''].filter(Boolean).join(' ') || '0c'
}

/** A pick the enchanter casts: what to look for in their profession window. */
export interface EnchanterAsk {
  pick: PlanPick
  /** recipe name as their profession window lists it */
  recipe: string
  /** Enchanting skill to learn it (guessed = from the recipe colours, not a trainer/recipe source) */
  skill: number
  guessed: boolean
}

/** The picks only an enchanter can do (spells; items you apply yourself are left out), lowest skill first. */
export function enchanterAsks(picks: PlanPick[]): EnchanterAsk[] {
  return picks
    .filter((p) => p.option.cost.how === 'enchanter')
    .map((p) => {
      const r = p.option.cand.recipe
      const ls = r ? learnSkill(r) : { skill: 0, guessed: true }
      return { pick: p, recipe: p.option.cand.name, skill: ls.skill, guessed: ls.guessed }
    })
    .sort((a, b) => a.skill - b.skill || a.recipe.localeCompare(b.recipe))
}

/**
 * Whisper answering an enchanter's chat offer, for the enchants they can do, with your mats ("Hi! Saw your enchanting
 * offer - could you do Gloves - Agility and Bracer - Strength? I have the mats, 1g tip for both."). Split into several
 * whispers past the chat limit. Empty without enchants.
 */
export function enchanterWhisper(asks: EnchanterAsk[], tipEach: Copper): string[] {
  if (!asks.length) return []
  const names = asks.map((a) => a.recipe.replace(/^Enchant /, ''))
  const n = names.length
  const tip = tipEach > 0 ? ` ${chatMoney(tipEach * n)} tip${n > 1 ? ' for all' : ''}.` : ' Will tip.'
  const tail = `? I have the mats.${tip} Where can we meet?`
  const head = 'Hi! Saw your enchanting offer - could you do '
  const list = (xs: string[], last: boolean) =>
    last && xs.length > 1 ? `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}` : xs.join(', ')
  const lines: string[] = []
  let cur: string[] = []
  const line = (xs: string[], last: boolean) =>
    (lines.length ? '...and ' : head) + list(xs, last) + (last ? tail : ' (cont.)')
  for (const nm of names) {
    if (cur.length && line([...cur, nm], true).length > CHAT_MAX) {
      lines.push(line(cur, false))
      cur = []
    }
    cur.push(nm)
  }
  lines.push(line(cur, true))
  return lines
}

export interface HaveLine {
  id: number
  need: number
  have: number
  /** still to buy */
  buy: number
  /** cost of `buy` from the order book (the planner's total when nothing is owned) */
  total: Copper
  max: Copper
}

/** Shopping lines after what you already own: buy the rest, priced by walking the book for that many. */
export function afterHave(
  items: { id: number; qty: number; total: Copper; max: Copper }[],
  have: Record<number, number>,
): HaveLine[] {
  return items.map((x) => {
    const h = Math.max(0, Math.floor(have[x.id] ?? 0))
    const buy = Math.max(0, x.qty - h)
    if (buy === x.qty) return { id: x.id, need: x.qty, have: h, buy, total: x.total, max: x.max }
    if (buy === 0) return { id: x.id, need: x.qty, have: h, buy, total: 0, max: 0 }
    const w = walkBook(x.id, buy)
    return {
      id: x.id,
      need: x.qty,
      have: h,
      buy,
      total: w.noPrice ? (x.total / x.qty) * buy : w.cost,
      max: w.noPrice ? x.max : w.maxUnit,
    }
  })
}
