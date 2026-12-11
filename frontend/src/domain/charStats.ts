// Character sheet for the enchant planner: the armory statistics grouped like the in-game sheet, each with an icon,
// what the build's weights think of it, and how much the planned enchants add (directly – derived AP / crit from
// Agility etc. is not recomputed).
import type { Weights } from './buildWeights'
import type { Character } from './character'
import type { StatKey, Stats } from './enchantEffect'

export type StatGroup = 'Attributes' | 'Melee' | 'Ranged' | 'Spell' | 'Defense' | 'Resistances'

export interface StatDef {
  /** key in the armory statistics */
  key: string
  label: string
  icon: string
  group: StatGroup
  pct?: boolean
  /** enchant stats that add to it */
  from?: StatKey[]
  /** always shown, even at 0 */
  keep?: boolean
}

export const STAT_DEFS: StatDef[] = [
  { key: 'health', label: 'Health', icon: 'spell_holy_sealofsacrifice', group: 'Attributes', keep: true },
  { key: 'power', label: 'Mana', icon: 'inv_potion_76', group: 'Attributes' },
  { key: 'strength', label: 'Strength', icon: 'spell_nature_strength', group: 'Attributes', from: ['str'], keep: true },
  {
    key: 'agility',
    label: 'Agility',
    icon: 'spell_holy_blessingofagility',
    group: 'Attributes',
    from: ['agi'],
    keep: true,
  },
  {
    key: 'stamina',
    label: 'Stamina',
    icon: 'spell_holy_wordfortitude',
    group: 'Attributes',
    from: ['sta'],
    keep: true,
  },
  {
    key: 'intellect',
    label: 'Intellect',
    icon: 'spell_holy_magicalsentry',
    group: 'Attributes',
    from: ['int'],
    keep: true,
  },
  { key: 'spirit', label: 'Spirit', icon: 'spell_holy_divinespirit', group: 'Attributes', from: ['spi'], keep: true },
  { key: 'attack_power', label: 'Attack power', icon: 'ability_warrior_battleshout', group: 'Melee', from: ['ap'] },
  { key: 'melee_crit', label: 'Crit', icon: 'ability_criticalstrike', group: 'Melee', pct: true, from: ['crit'] },
  { key: 'melee_hit', label: 'Hit', icon: 'ability_marksmanship', group: 'Melee', pct: true, from: ['hit'] },
  {
    key: 'melee_haste',
    label: 'Haste',
    icon: 'spell_nature_bloodlust',
    group: 'Melee',
    pct: true,
    from: ['haste', 'meleeHaste'],
  },
  { key: 'main_hand_dps', label: 'Main hand DPS', icon: 'inv_sword_04', group: 'Melee' },
  { key: 'ranged_attack_power', label: 'Ranged AP', icon: 'ability_trueshot', group: 'Ranged', from: ['rap'] },
  { key: 'ranged_crit', label: 'Crit', icon: 'ability_hunter_snipershot', group: 'Ranged', pct: true, from: ['crit'] },
  { key: 'ranged_hit', label: 'Hit', icon: 'ability_hunter_aimedshot', group: 'Ranged', pct: true, from: ['hit'] },
  { key: 'ranged_haste', label: 'Haste', icon: 'ability_rogue_sprint', group: 'Ranged', pct: true, from: ['haste'] },
  { key: 'ranged_dmg', label: 'Damage (avg)', icon: 'inv_weapon_bow_07', group: 'Ranged', from: ['rangedDmg'] },
  { key: 'spell_power', label: 'Spell power', icon: 'spell_fire_firebolt02', group: 'Spell', from: ['spellPower'] },
  {
    key: 'spell_healing',
    label: 'Healing',
    icon: 'spell_holy_flashheal',
    group: 'Spell',
    from: ['healing', 'spellPower'],
  },
  { key: 'spell_crit', label: 'Crit', icon: 'spell_fire_soulburn', group: 'Spell', pct: true, from: ['spellCrit'] },
  { key: 'spell_hit', label: 'Hit', icon: 'spell_holy_searinglight', group: 'Spell', pct: true },
  { key: 'mana_regen', label: 'Mana regen', icon: 'spell_magic_managain', group: 'Spell', from: ['mp5'] },
  { key: 'armor', label: 'Armor', icon: 'spell_holy_devotionaura', group: 'Defense', from: ['armor'], keep: true },
  { key: 'defense', label: 'Defense', icon: 'ability_defend', group: 'Defense', from: ['defense'] },
  { key: 'dodge', label: 'Dodge', icon: 'spell_nature_invisibilty', group: 'Defense', pct: true, from: ['dodge'] },
  { key: 'parry', label: 'Parry', icon: 'ability_parry', group: 'Defense', pct: true },
  { key: 'block', label: 'Block', icon: 'inv_shield_05', group: 'Defense', pct: true, from: ['block'] },
  {
    key: 'fire_resistance',
    label: 'Fire',
    icon: 'spell_fire_firearmor',
    group: 'Resistances',
    from: ['resistFire', 'resistAll'],
  },
  {
    key: 'frost_resistance',
    label: 'Frost',
    icon: 'spell_frost_frostward',
    group: 'Resistances',
    from: ['resistFrost', 'resistAll'],
  },
  {
    key: 'nature_resistance',
    label: 'Nature',
    icon: 'spell_nature_resistnature',
    group: 'Resistances',
    from: ['resistNature', 'resistAll'],
  },
  {
    key: 'shadow_resistance',
    label: 'Shadow',
    icon: 'spell_shadow_antishadow',
    group: 'Resistances',
    from: ['resistShadow', 'resistAll'],
  },
  {
    key: 'arcane_resistance',
    label: 'Arcane',
    icon: 'spell_nature_starfall',
    group: 'Resistances',
    from: ['resistArcane', 'resistAll'],
  },
]

export const STAT_GROUPS: StatGroup[] = ['Attributes', 'Melee', 'Ranged', 'Spell', 'Defense', 'Resistances']

/** Rage / Energy / Mana by class (warrior 1, rogue 4). */
export const powerLabel = (classId: number) => (classId === 1 ? 'Rage' : classId === 4 ? 'Energy' : 'Mana')

export interface StatRow {
  def: StatDef
  value: number
  /** base value (without gear and buffs), when the armory gives one */
  base: number | null
  /** added by the planned enchants (minus the enchants they replace) */
  delta: number
  /** the build's weight for one point of it (largest of its enchant stats), 0 = not valued */
  weight: number
  /** the delta in weight points (each enchant stat × its weight) */
  worth: number
  /** planned enchants behind the delta: what each adds, and what the enchants they replace took away */
  sources: { slot: string; text: string; amount: number }[]
}

/** A planned enchant on a slot and the enchant it replaces. */
export interface StatChange {
  slot: string
  name: string
  stats: Stats
  replaced: Stats | null
  replacedName: string | null
}

/** What the planned enchants change: their stats minus the stats of the enchants now on those slots. */
export function enchantDelta(changes: { stats: Stats; replaced: Stats | null }[]): Stats {
  const out: Stats = {}
  const add = (s: Stats, sign: number) => {
    for (const [k, v] of Object.entries(s)) out[k as StatKey] = (out[k as StatKey] ?? 0) + sign * (v ?? 0)
  }
  for (const c of changes) {
    add(c.stats, 1)
    if (c.replaced) add(c.replaced, -1)
  }
  return out
}

/** The sheet rows that have a value (or are always shown), grouped in display order. */
export function statSheet(
  ch: Character,
  weights: Weights,
  changes: StatChange[],
): { group: StatGroup; rows: StatRow[] }[] {
  const delta = enchantDelta(changes)
  const st: Record<string, number> = { ...ch.stats }
  if (st.ranged_damage_min != null && st.ranged_damage_max != null)
    st.ranged_dmg = (st.ranged_damage_min + st.ranged_damage_max) / 2
  const sum = (s: Stats | null, from: StatKey[]) => (s ? from.reduce((a, k) => a + (s[k] ?? 0), 0) : 0)
  return STAT_GROUPS.map((group) => ({
    group,
    rows: STAT_DEFS.filter((d) => d.group === group)
      .map((def): StatRow => {
        const from = def.from ?? []
        const sources: StatRow['sources'] = []
        for (const c of changes) {
          const add = sum(c.stats, from)
          const rem = sum(c.replaced, from)
          if (add) sources.push({ slot: c.slot, text: c.name, amount: add })
          if (rem)
            sources.push({ slot: c.slot, text: `replaces ${c.replacedName ?? 'the current enchant'}`, amount: -rem })
        }
        return {
          def: def.key === 'power' ? { ...def, label: powerLabel(ch.classId) } : def,
          value: st[def.key] ?? 0,
          base: ch.statsBase?.[def.key] ?? null,
          delta: from.reduce((a, k) => a + (delta[k] ?? 0), 0),
          weight: Math.max(0, ...from.map((k) => weights[k] ?? 0)),
          worth: from.reduce((a, k) => a + (delta[k] ?? 0) * (weights[k] ?? 0), 0),
          sources,
        }
      })
      .filter((r) => r.def.keep || Math.abs(r.value) > 1e-9 || Math.abs(r.delta) > 1e-9),
  })).filter((g) => g.rows.length)
}
