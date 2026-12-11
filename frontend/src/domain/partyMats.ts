// Party supplies: a consumables kit per member by role (healing / mana potions, role elixirs from the Alchemy catalog),
// the reagents everything needs, and which of them a party gatherer can collect instead of buying. Pure functions.
import type { Character } from './character'
import type { AlchEntry } from './alchemy'
import type { PartyCrafter, Role } from './party'
import { learnSkill } from './recipes'

export interface KitRule {
  key: string
  label: string
  /** matched against the product name */
  re: RegExp
  qty: number
}

const NO_MANA = new Set([1, 4]) // Warrior, Rogue
const AGI_CLASSES = new Set([3, 4]) // Hunter, Rogue
const PHYSICAL = new Set([1, 2, 3, 4]) // Warrior, (Retribution) Paladin, Hunter, Rogue
const SCHOOL: Record<string, [string, RegExp]> = {
  frost: ['Frost power', /^Elixir of Frost Power$/i],
  fire: ['Fire power', /^Elixir of Firepower$|^Elixir of Greater Firepower$/i],
  shadow: ['Shadow power', /^Elixir of Shadow Power$/i],
}

/** What each member carries: healing for all, mana for mana users, two role elixirs. */
export function kitRules(c: Pick<Character, 'classId' | 'spec'>, role: Role): KitRule[] {
  const feral = (c.spec ?? '').toLowerCase().startsWith('feral')
  const r: KitRule[] = [{ key: 'heal', label: 'Healing potion', re: /(Mender's Potion|Healing Potion)$/i, qty: 5 }]
  if (!NO_MANA.has(c.classId)) r.push({ key: 'mana', label: 'Mana potion', re: /Mana Potion$/i, qty: 5 })
  if (role === 'tank') {
    r.push({
      key: 'defense',
      label: 'Armor elixir',
      re: /^Elixir of (Minor |Lesser |Greater |Superior )?Defense$/i,
      qty: 5,
    })
    r.push({ key: 'stamina', label: 'Health elixir', re: /^Elixir of (Minor |Lesser |Greater )?Fortitude$/i, qty: 5 })
  } else if (role === 'healer') {
    r.push({ key: 'regen', label: 'Mana regen elixir', re: /Mageblood Elixir$/i, qty: 5 })
    r.push({
      key: 'int',
      label: 'Intellect elixir',
      re: /^Elixir of (Lesser |Greater )?Intellect$|^Elixir of Wisdom$/i,
      qty: 5,
    })
  } else if (PHYSICAL.has(c.classId) || feral) {
    if (AGI_CLASSES.has(c.classId) || feral)
      r.push({ key: 'agi', label: 'Agility elixir', re: /^Elixir of (Minor |Lesser |Greater )?Agility$/i, qty: 5 })
    else
      r.push({
        key: 'str',
        label: 'Strength elixir',
        re: /^Elixir of (Minor |Lesser |Greater )?Strength$|^Elixir of Ogre'?s? Strength$|^Elixir of the Giants$/i,
        qty: 5,
      })
  } else {
    r.push({ key: 'spell', label: 'Spell power elixir', re: /Arcane Elixir$/i, qty: 5 })
    const school = SCHOOL[(c.spec ?? '').toLowerCase()]
    if (school) r.push({ key: 'school', label: school[0], re: school[1], qty: 5 })
  }
  return r
}

/**
 * The best product for a rule: usable at the member's level, craftable by the party's alchemist when there is one
 * (else anything, bought on the AH); highest required level first, then highest recipe skill.
 */
export function pickEntry(list: AlchEntry[], rule: KitRule, level: number, alchSkill: number | null): AlchEntry | null {
  const fit = list.filter((x) => rule.re.test(x.info.name ?? '') && (x.info.reqLevel ?? 1) <= level)
  const can = alchSkill == null ? fit : fit.filter((x) => learnSkill(x.r).skill <= alchSkill)
  const pool = can.length ? can : fit
  return (
    [...pool].sort(
      (a, b) =>
        (b.info.reqLevel ?? 1) - (a.info.reqLevel ?? 1) ||
        learnSkill(b.r).skill - learnSkill(a.r).skill ||
        (a.info.name ?? '').localeCompare(b.info.name ?? ''),
    )[0] ?? null
  )
}

export interface KitLine {
  c: Character
  rule: KitRule
  x: AlchEntry
  qty: number
}

/** Gathering profession for an item subclass (Trade Goods): herbs, metal & stone (ore, bars), leather. */
export function gatherProf(subclass: number | null | undefined): 'Herbalism' | 'Mining' | 'Skinning' | null {
  if (subclass === 9) return 'Herbalism'
  if (subclass === 7) return 'Mining'
  if (subclass === 6) return 'Skinning'
  return null
}

export interface MatNeed {
  id: number
  qty: number
  /** what needs it: "potions" (the kit) and/or "enchants" */
  uses: Set<'potions' | 'enchants'>
}

/** Reagents of the kit (crafted lines only; qty per craft / yield) plus the party enchant shopping list. */
export function matNeeds(kit: { x: AlchEntry; qty: number; craft: boolean }[], enchant: { id: number; qty: number }[]) {
  const m = new Map<number, MatNeed>()
  const add = (id: number, q: number, use: 'potions' | 'enchants') => {
    const e = m.get(id) ?? { id, qty: 0, uses: new Set() }
    e.qty += q
    e.uses.add(use)
    m.set(id, e)
  }
  for (const k of kit) {
    if (!k.craft || k.qty <= 0) continue
    const crafts = Math.ceil(k.qty / (k.x.yld || 1))
    for (const [id, q] of k.x.r.reagents) add(id, q * crafts, 'potions')
  }
  for (const e of enchant) add(e.id, e.qty, 'enchants')
  return [...m.values()]
}

export interface Flow {
  need: MatNeed
  prof: 'Herbalism' | 'Mining' | 'Skinning'
  /** the party member with that gathering profession (best skill), if any */
  gatherer: PartyCrafter | null
}

/** Needed mats a gatherer could collect: by subclass, with the party member who has that profession. */
export function flows(
  needs: MatNeed[],
  subclassOf: (id: number) => number | null | undefined,
  professions: Map<string, PartyCrafter[]>,
): Flow[] {
  const out: Flow[] = []
  for (const n of needs) {
    const prof = gatherProf(subclassOf(n.id))
    if (!prof) continue
    out.push({ need: n, prof, gatherer: professions.get(prof)?.[0] ?? null })
  }
  return out
}
