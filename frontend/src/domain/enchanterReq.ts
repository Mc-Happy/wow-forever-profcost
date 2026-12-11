// What a crafter needs before they can make an enchant: profession skill, tools (runed rods, chained: a Silver rod is
// made from a Copper rod), and where the recipe comes from (trainer, vendor, Merchant's Favor, drop, quest, reputation).
import type { Catalog, Npc, Recipe } from '../api/types'
import { learnSkill } from './recipes'

export const MERCHANTS_FAVOR = 3402

export type RecipeSource =
  | { kind: 'trainer'; cost: number }
  | { kind: 'starter' }
  | {
      kind: 'vendor'
      npcs: {
        npc: number
        name: string
        zone: string
        side: string
        price: number
        currency: [number, number] | null
        limited: boolean
      }[]
    }
  | { kind: 'reputation'; faction: string; standing: string }
  | { kind: 'drop' }
  | { kind: 'quest' }
  | { kind: 'event' }
  | { kind: 'unknown' }

export interface ToolNeed {
  name: string
  /** item ids that satisfy the tool */
  items: number[]
  /** recipe crafting the tool in this profession (rods), else null (bought: spanner, hammer) */
  recipe: Recipe | null
  /** skill needed to craft it */
  skill: number | null
  /** tools needed first to craft this one (rod chain) */
  chain: ToolNeed[]
}

export interface Prereq {
  prof: number
  skill: number
  /** Wowhead had no learn level: estimated from the skill-up colors */
  guessed: boolean
  tools: ToolNeed[]
  sources: RecipeSource[]
  /** tradeable recipe item (scroll, formula, plans) – may be on the AH */
  recipeItem: number | null
}

function toolNeed(cat: Catalog, toolKey: string, seen: Set<string>): ToolNeed | null {
  const t = cat.tools?.[toolKey]
  if (!t) return null
  const recipe = t.items.map((id) => cat.creators.get(id)?.[0]).find(Boolean) ?? null
  const chain: ToolNeed[] = []
  if (recipe && !seen.has(toolKey)) {
    const s2 = new Set(seen).add(toolKey)
    // a rod made from the previous rod: that rod (and its own chain) comes first
    for (const [rid] of recipe.reagents) {
      const prev = Object.entries(cat.tools ?? {}).find(([, x]) => x.items.includes(rid))
      if (prev) {
        const need = toolNeed(cat, prev[0], s2)
        if (need) chain.push(need)
      }
    }
    for (const k of recipe.tools ?? []) {
      if (k === toolKey || chain.some((c) => c.name === cat.tools?.[k]?.name)) continue
      const need = toolNeed(cat, k, s2)
      if (need) chain.push(need)
    }
  }
  return { name: t.name ?? toolKey, items: t.items, recipe, skill: recipe ? learnSkill(recipe).skill : null, chain }
}

export function recipeSources(cat: Catalog, r: Recipe): RecipeSource[] {
  const out: RecipeSource[] = []
  if (r.starter) out.push({ kind: 'starter' })
  if (r.trainer) out.push({ kind: 'trainer', cost: r.cost ?? 0 })
  if (r.vendor?.length) {
    const vendors = cat.vendors ?? {}
    out.push({
      kind: 'vendor',
      npcs: r.vendor.map((v) => {
        const npc: Npc = vendors[String(v.npc)] ?? {}
        const cur = Array.isArray(v.currency) && v.currency.length >= 2 ? (v.currency as [number, number]) : null
        return {
          npc: v.npc,
          name: npc.name ?? `NPC ${v.npc}`,
          zone: npc.zone ?? '',
          side: npc.side ?? 'N',
          price: v.price ?? 0,
          currency: cur,
          limited: !!v.limited,
        }
      }),
    })
  }
  const rep = r.reputation as { faction?: string; standing?: string } | null
  if (rep?.faction) out.push({ kind: 'reputation', faction: rep.faction, standing: rep.standing ?? '' })
  if (r.drop) out.push({ kind: 'drop' })
  if (r.quest) out.push({ kind: 'quest' })
  if (r.event) out.push({ kind: 'event' })
  if (!out.length) out.push({ kind: 'unknown' })
  return out
}

export function prereq(cat: Catalog, prof: number, r: Recipe): Prereq {
  const { skill, guessed } = learnSkill(r)
  return {
    prof,
    skill,
    guessed,
    tools: (r.tools ?? []).map((k) => toolNeed(cat, k, new Set())).filter((t): t is ToolNeed => !!t),
    sources: recipeSources(cat, r),
    recipeItem: r.recipeItem ?? null,
  }
}

/** Vendors usable by a faction (A/H) – neutral ones count for both. */
export function vendorsFor<T extends { side: string }>(npcs: T[], faction: string): T[] {
  return npcs.filter((n) => n.side === 'N' || n.side === faction || !n.side)
}
