// Recipe helpers: faction, how a recipe is learned, availability, skill-up chance and expected crafts per step.
import type { Catalog, Copper, Recipe } from '../api/types'
import { LEARN_GUESS_GAP, OVERTIME_PER_RANK, RANKS, SAFE_Z } from './constants'
import { buyBulk } from './pricing'
import { store } from './store'
import type { Ctx } from './types'

const sideOf = (cat: Pick<Catalog, 'vendors'>, npc: number) => cat.vendors?.[String(npc)]?.side ?? 'N'

export function sideOk(cat: Pick<Catalog, 'vendors'>, r: Recipe, faction: string): boolean {
  if (r.starter || r.trainer || !r.vendor?.length) return true
  return r.vendor.some((v) => {
    const s = sideOf(cat, v.npc)
    return s === 'N' || s === faction
  })
}

export interface LearnInfo {
  cost: Copper
  how: 'Known' | 'Trainer' | 'AH (recipe item)' | 'Vendor' | 'Drop' | 'Quest' | 'Recipe item' | 'Other'
  recipeItem?: number | null
  stale?: boolean
  npc?: number
  npcName?: string
  zone?: string
  limited?: boolean | number
  unknown?: boolean
}

/**
 * How a recipe is learned and what it costs. travel = false (vendor-recipe trips not allowed): a recipe item on the AH
 * beats a trip to its vendor; recipes only sold by a vendor are still reported as 'Vendor' (see needsTrip).
 */
export function learnInfo(cat: Pick<Catalog, 'vendors'>, r: Recipe, faction: string, travel = false): LearnInfo {
  if (r.starter) return { cost: 0, how: 'Known' }
  if (r.trainer) return { cost: r.cost || 0, how: 'Trainer' }
  const vend = (r.vendor ?? [])
    .filter((v) => !v.currency && !v.item)
    .filter((v) => {
      const s = sideOf(cat, v.npc)
      return s === 'N' || s === faction
    })
  const ahItem = !travel && r.recipeItem ? buyBulk(r.recipeItem) : null
  if (ahItem) return { cost: ahItem.price, how: 'AH (recipe item)', recipeItem: r.recipeItem, stale: ahItem.stale }
  if (vend.length) {
    const v = vend.reduce((a, b) => (b.price < a.price ? b : a))
    const npc = cat.vendors?.[String(v.npc)]
    return {
      cost: v.price,
      how: 'Vendor',
      npc: v.npc,
      npcName: npc?.name,
      zone: npc?.zone,
      limited: v.limited,
      recipeItem: r.recipeItem,
    }
  }
  if (r.recipeItem) {
    const b = buyBulk(r.recipeItem)
    if (b) return { cost: b.price, how: 'AH (recipe item)', recipeItem: r.recipeItem, stale: b.stale }
    return {
      cost: 0,
      how: r.drop ? 'Drop' : r.quest ? 'Quest' : 'Recipe item',
      recipeItem: r.recipeItem,
      unknown: true,
    }
  }
  if (r.quest) return { cost: 0, how: 'Quest', unknown: true }
  if (r.drop) return { cost: 0, how: 'Drop', unknown: true }
  return { cost: 0, how: 'Other', unknown: true }
}

/** Learning this recipe means a trip to a recipe vendor (not allowed unless the travel toggle is on). */
export const needsTrip = (li: LearnInfo, ctx: Pick<Ctx, 'travel'>): boolean => !ctx.travel && li.how === 'Vendor'

export function recipeAvailable(cat: Pick<Catalog, 'vendors'>, r: Recipe, ctx: Pick<Ctx, 'faction'>): boolean {
  if (!r.colors || !r.reagents?.length) return false
  if (r.specialization || r.reputation) return false
  if (!sideOk(cat, r, ctx.faction)) return false
  return true
}

/**
 * Skill-up chance: orange 100 %, yellow → grey falling linearly, grey 0 %; Working Overtime adds 4 percentage points
 * per rank to anything between (orange stays 100 %, grey stays 0 %).
 */
export function chance(r: Recipe, skill: number): number {
  const [, yellow, , grey] = r.colors
  if (skill < yellow) return 1
  if (skill >= grey) return 0
  const p = (grey - skill) / (grey - yellow)
  return Math.min(1, p + OVERTIME_PER_RANK * (store.overtime ?? 0))
}

/** Some Forever recipes have learn=0 and orange=0 in Wowhead's data (missing): assume 25 below yellow. */
export function learnSkill(r: Recipe): { skill: number; guessed: boolean } {
  const known = Math.max(r.learn || 0, r.colors?.[0] || 0)
  if (known > 0 || r.starter) return { skill: Math.max(1, known), guessed: false }
  return { skill: Math.max(1, (r.colors?.[1] ?? 1) - LEARN_GUESS_GAP), guessed: true }
}

export const levelCap = (lvl: number): number => {
  let cap = 0
  for (const rk of RANKS) if (lvl >= rk.level) cap = rk.cap
  return cap
}

/** Expected crafts to go from lo to hi with recipe r (typical = mean, safe = ~95th percentile). */
export function stepStats(r: Recipe, lo: number, hi: number) {
  let mean = 0
  let varSum = 0
  const issues = new Set<string>()
  const su = Math.max(1, r.skillUps || 1)
  const ls = learnSkill(r)
  if (ls.guessed) issues.add(`learn skill unknown – assumed ${ls.skill}`)
  for (let k = lo; k < hi; k += 1) {
    if (k < ls.skill) issues.add(`needs skill ${ls.skill}`)
    const p = chance(r, k)
    if (p <= 0) {
      issues.add(`grey at ${k} – no skill-ups`)
      continue
    }
    mean += 1 / (p * su)
    varSum += (1 - p) / (p * p) / (su * su)
  }
  return {
    mean,
    typical: mean > 0 ? Math.max(1, Math.round(mean)) : 0,
    safe: mean > 0 ? Math.max(1, Math.ceil(mean + SAFE_Z * Math.sqrt(varSum))) : 0,
    issues: [...issues],
  }
}
