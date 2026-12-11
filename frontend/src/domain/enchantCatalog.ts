// Enchant candidates: Enchanting recipes ("Enchant Bracer - …") and enchant items made by other professions (armor
// kits, scopes, stones, oils, counterweights), each with the gear it fits and its parsed effect.
import type { Catalog, Recipe, TooltipText } from '../api/types'
import type { Gear } from './character'
import { parseEffect, type Effect } from './enchantEffect'

export const ENCHANTING = 333
export const LEATHERWORKING = 165
export const ENGINEERING = 202
export const BLACKSMITHING = 164
export const ENCHANT_PROFS = [ENCHANTING, LEATHERWORKING, ENGINEERING, BLACKSMITHING] as const

/** Which equipped items an enchant fits. */
export interface SlotRule {
  label: string
  slots: string[]
  /** allowed inventory types (any when absent) */
  inv?: string[]
  /** allowed item subclasses, matched as lower-case substrings (any when absent) */
  sub?: string[]
  /** excluded subclasses */
  notSub?: string[]
}

const MELEE_INV = ['WEAPON', 'TWOHWEAPON', 'WEAPONMAINHAND', 'WEAPONOFFHAND']
const HANDS = ['MAIN_HAND', 'OFF_HAND']
const SHARP = ['sword', 'axe', 'dagger', 'polearm']
const BLUNT = ['mace', 'staff', 'fist']

const SPELL_RULES: [RegExp, SlotRule][] = [
  [/^Enchant Bracers? - /, { label: 'Wrist', slots: ['WRIST'] }],
  [/^Enchant Gloves - /, { label: 'Hands', slots: ['HANDS'] }],
  [/^Enchant Boots - /, { label: 'Feet', slots: ['FEET'] }],
  [/^Enchant Chest - /, { label: 'Chest', slots: ['CHEST'] }],
  [/^Enchant Cloak - /, { label: 'Back', slots: ['BACK'] }],
  [/^Enchant Shield - /, { label: 'Shield', slots: ['OFF_HAND'], inv: ['SHIELD'] }],
  [/^Enchant Off-Hand - /, { label: 'Off-hand', slots: ['OFF_HAND'], inv: ['HOLDABLE', 'SHIELD'] }],
  [/^Enchant Necklace - /, { label: 'Neck', slots: ['NECK'] }],
  [/^Enchant 2H Weapon - /, { label: 'Two-hand weapon', slots: HANDS, inv: ['TWOHWEAPON'] }],
  [/^Enchant Weapon - /, { label: 'Melee weapon', slots: HANDS, inv: MELEE_INV }],
]

export function spellRule(name: string): SlotRule | null {
  return SPELL_RULES.find(([re]) => re.test(name))?.[1] ?? null
}

/** Slot rule of an enchant item from its Use text; null = not an item enchant (a trinket, a belt …). */
export function itemRule(useText: string): SlotRule | null {
  const t = useText.toLowerCase()
  if (/item worn on the chest, legs, hands,? or feet/.test(t))
    return { label: 'Chest, legs, hands, feet', slots: ['CHEST', 'LEGS', 'HANDS', 'FEET'] }
  if (/attaches a permanent scope/.test(t))
    return {
      label: t.includes('crossbow') ? 'Bow, gun, crossbow' : 'Bow or gun',
      slots: ['RANGED'],
      sub: t.includes('crossbow') ? ['bow', 'gun', 'crossbow'] : ['bow', 'gun'],
      notSub: t.includes('crossbow') ? [] : ['crossbow'],
    }
  if (/attaches a counterweight/.test(t))
    return {
      label: 'Two-hand sword, mace, axe, polearm',
      slots: HANDS,
      inv: ['TWOHWEAPON'],
      sub: ['sword', 'mace', 'axe', 'polearm'],
    }
  if (/attaches a chain to your weapon/.test(t)) return { label: 'Melee weapon', slots: HANDS, inv: MELEE_INV }
  if (/attaches an? [^.]*spike to your shield/.test(t)) return { label: 'Shield', slots: ['OFF_HAND'], inv: ['SHIELD'] }
  if (/sharp weapon damage/.test(t)) return { label: 'Sharp weapon', slots: HANDS, inv: MELEE_INV, sub: SHARP }
  if (/damage of a blunt weapon/.test(t)) return { label: 'Blunt weapon', slots: HANDS, inv: MELEE_INV, sub: BLUNT }
  if (/on a melee weapon by \d+% for 30 minutes/.test(t)) return { label: 'Melee weapon', slots: HANDS, inv: MELEE_INV }
  if (/while applied to target weapon/.test(t)) return { label: 'Weapon', slots: HANDS, inv: MELEE_INV }
  return null
}

export function fits(rule: SlotRule, g: Gear): boolean {
  if (!rule.slots.includes(g.slot)) return false
  if (rule.inv && !rule.inv.includes(g.inv)) return false
  const sub = g.sub.toLowerCase()
  if (rule.sub && !rule.sub.some((s) => sub.includes(s))) return false
  if (rule.notSub?.some((s) => sub.includes(s))) return false
  return true
}

/** Names of items worth a tooltip lookup (a cheap pre-filter: kits, scopes, stones, oils, weapon add-ons). */
export const ENCHANT_ITEM_NAME =
  /armor kit|scope|accurascope|sharpening stone|weightstone|counterweight|weapon chain|shield spike|wizard oil|mana oil|spurs/i

export interface Candidate {
  /** "spell:ID" / "item:ID" (also the tooltip key) */
  key: string
  kind: 'spell' | 'item'
  /** enchant spell id or item id */
  id: number
  name: string
  /** profession that casts or crafts it (null: only from other sources, e.g. a Forever kit not in any catalog) */
  prof: number | null
  /** the enchant spell, or the cheapest-to-learn recipe crafting the item */
  recipe: Recipe | null
  rule: SlotRule
  effect: Effect
}

/** Tooltip keys the planner needs for the given catalogs (spell enchants + likely enchant items). */
export function candidateTipKeys(cats: Map<number, Catalog>, extraItems: number[] = []): string[] {
  const keys = new Set<string>()
  const ench = cats.get(ENCHANTING)
  for (const r of ench?.recipes ?? []) if (!r.creates && spellRule(r.name)) keys.add(`spell:${r.id}`)
  for (const [, cat] of cats)
    for (const r of cat.recipes) {
      const out = r.creates?.[0]
      if (out && ENCHANT_ITEM_NAME.test(cat.items?.[out]?.name ?? r.name)) keys.add(`item:${out}`)
    }
  for (const id of extraItems) keys.add(`item:${id}`)
  return [...keys]
}

export function buildCandidates(
  cats: Map<number, Catalog>,
  tips: Map<string, TooltipText | null>,
  extraItems: number[] = [],
): Candidate[] {
  const out = new Map<string, Candidate>()
  const ench = cats.get(ENCHANTING)
  for (const r of ench?.recipes ?? []) {
    if (r.creates) continue
    const rule = spellRule(r.name)
    const tip = tips.get(`spell:${r.id}`)
    if (!rule || !tip?.found) continue
    out.set(`spell:${r.id}`, {
      key: `spell:${r.id}`,
      kind: 'spell',
      id: r.id,
      name: r.name,
      prof: ENCHANTING,
      recipe: r,
      rule,
      effect: parseEffect(tip.text),
    })
  }
  const addItem = (id: number, prof: number | null, recipe: Recipe | null) => {
    const key = `item:${id}`
    const tip = tips.get(key)
    if (!tip?.found) return
    const effect = parseEffect(tip.text)
    const rule = itemRule(effect.text)
    if (!rule) return
    const prev = out.get(key)
    if (prev && prev.recipe && (!recipe || prev.recipe.learn <= recipe.learn)) return
    out.set(key, { key, kind: 'item', id, name: tip.name ?? `#${id}`, prof, recipe, rule, effect })
  }
  for (const [profId, cat] of cats)
    for (const r of cat.recipes) {
      const id = r.creates?.[0]
      if (id && tips.has(`item:${id}`)) addItem(id, profId, r)
    }
  for (const id of extraItems) if (!out.has(`item:${id}`)) addItem(id, null, null)
  return [...out.values()]
}
