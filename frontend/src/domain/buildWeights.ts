// Stat weights per class and spec ("how much is one point of X worth"), used to value enchants for a build.
// Units: physical specs count in attack power, casters/healers in spell power, tanks in a mix. They are starting points
// (rules of thumb for Classic-era scaling), editable in the UI and saved per character.
import type { Character } from './character'
import { STAT_KEYS, type StatKey, type Stats } from './enchantEffect'

export type Weights = Record<StatKey, number>

export interface Preset {
  className: string
  spec: string
  /** what one point of value means */
  unit: string
  note: string
  weights: Stats
}

/** Shared by everyone: utility stats are worth a little so leveling-friendly enchants show up but never dominate. */
const COMMON: Stats = { speed: 1, mountSpeed: 2, gathering: 0, resistAll: 0, threat: 0, threatDown: 0 }

const HUNTER: Stats = {
  agi: 2.4,
  rap: 1,
  ap: 1,
  str: 0.1,
  sta: 0.4,
  int: 0.4,
  spi: 0.05,
  rangedDmg: 4.5,
  meleeDmg: 0.2,
  hit: 25,
  crit: 30,
  haste: 15,
  mp5: 1.5,
  armor: 0.02,
  defense: 0.1,
  dodge: 3,
}
const ROGUE: Stats = {
  agi: 2.2,
  str: 1,
  ap: 1,
  sta: 0.4,
  meleeDmg: 6,
  hit: 25,
  crit: 30,
  haste: 20,
  meleeHaste: 0,
  armor: 0.02,
  defense: 0.2,
  dodge: 4,
}
const WARRIOR_DPS: Stats = {
  str: 2,
  agi: 1.4,
  ap: 1,
  sta: 0.5,
  meleeDmg: 6,
  meleeHaste: 12,
  hit: 25,
  crit: 30,
  haste: 20,
  armor: 0.03,
  defense: 0.3,
  dodge: 3,
}
const TANK: Stats = {
  sta: 2,
  armor: 0.15,
  defense: 1.5,
  dodge: 15,
  block: 10,
  agi: 1,
  str: 0.8,
  ap: 0.3,
  hit: 10,
  meleeDmg: 2,
  threat: 6,
  resistAll: 1,
}
const CASTER = (school: StatKey[]): Stats => ({
  spellPower: 1,
  ...Object.fromEntries(school.map((s) => [s, 1])),
  int: 0.5,
  spi: 0.1,
  sta: 0.3,
  spellCrit: 10,
  crit: 0,
  haste: 12,
  mp5: 1.2,
  armor: 0.01,
})
const HEALER: Stats = { healing: 1, spellPower: 1.4, int: 0.6, spi: 0.4, mp5: 2, sta: 0.3, spellCrit: 6, haste: 8 }

const P = (className: string, spec: string, unit: string, weights: Stats, note = ''): Preset => ({
  className,
  spec,
  unit,
  note,
  weights: { ...COMMON, ...weights },
})

export const PRESETS: Preset[] = [
  P(
    'Hunter',
    'Beast Mastery',
    'ranged attack power',
    HUNTER,
    'Agility ≈ 2 RAP + crit. The melee weapon is a stat stick.',
  ),
  P('Hunter', 'Marksmanship', 'ranged attack power', { ...HUNTER, crit: 32 }, 'Agility ≈ 2 RAP + crit.'),
  P(
    'Hunter',
    'Survival',
    'ranged attack power',
    { ...HUNTER, agi: 2.7 },
    'Lightning Reflexes makes Agility worth more.',
  ),
  P('Warrior', 'Arms', 'attack power', WARRIOR_DPS),
  P('Warrior', 'Fury', 'attack power', { ...WARRIOR_DPS, meleeDmg: 8 }),
  P('Warrior', 'Protection', 'tank points', TANK),
  P('Rogue', 'Assassination', 'attack power', ROGUE),
  P('Rogue', 'Combat', 'attack power', { ...ROGUE, meleeDmg: 8 }),
  P('Rogue', 'Subtlety', 'attack power', ROGUE),
  P('Paladin', 'Holy', 'healing power', HEALER),
  P('Paladin', 'Protection', 'tank points', { ...TANK, spellPower: 0.4, holyPower: 0.4 }),
  P('Paladin', 'Retribution', 'attack power', { ...WARRIOR_DPS, int: 0.4, mp5: 1, spellPower: 0.3, holyPower: 0.3 }),
  P('Priest', 'Discipline', 'healing power', HEALER),
  P('Priest', 'Holy', 'healing power', HEALER),
  P('Priest', 'Shadow', 'spell power', CASTER(['shadowPower'])),
  P('Shaman', 'Elemental', 'spell power', CASTER(['naturePower', 'firePower', 'frostPower'])),
  P('Shaman', 'Enhancement', 'attack power', { ...WARRIOR_DPS, int: 0.4, mp5: 1, meleeDmg: 7 }),
  P('Shaman', 'Restoration', 'healing power', HEALER),
  P('Mage', 'Arcane', 'spell power', CASTER(['arcanePower', 'frostPower', 'firePower'])),
  P('Mage', 'Fire', 'spell power', CASTER(['firePower'])),
  P('Mage', 'Frost', 'spell power', CASTER(['frostPower'])),
  P('Warlock', 'Affliction', 'spell power', CASTER(['shadowPower'])),
  P('Warlock', 'Demonology', 'spell power', { ...CASTER(['shadowPower', 'firePower']), sta: 0.5 }),
  P('Warlock', 'Destruction', 'spell power', CASTER(['shadowPower', 'firePower'])),
  P('Druid', 'Balance', 'spell power', CASTER(['arcanePower', 'naturePower'])),
  P('Druid', 'Feral Combat', 'attack power', { ...ROGUE, str: 2, agi: 2, meleeDmg: 0, sta: 0.8, armor: 0.05 }),
  P('Druid', 'Restoration', 'healing power', HEALER),
]

export const presetKey = (p: Pick<Preset, 'className' | 'spec'>) => `${p.className}/${p.spec}`

/** Preset for a class + spec name (spec names differ slightly between clients: "Feral" vs "Feral Combat"). */
export function findPreset(className: string, spec: string | null): Preset | null {
  const cls = PRESETS.filter((p) => p.className.toLowerCase() === className.toLowerCase())
  if (!cls.length) return null
  const s = (spec ?? '').toLowerCase()
  return (
    cls.find((p) => p.spec.toLowerCase() === s) ??
    cls.find((p) => s && p.spec.toLowerCase().startsWith(s.split(' ')[0])) ??
    cls[0]
  )
}

export function presetForCharacter(c: Character): Preset | null {
  return findPreset(c.className, c.spec)
}

/** Every stat key filled in (missing = 0). */
export function fullWeights(w: Stats): Weights {
  return Object.fromEntries(STAT_KEYS.map((k) => [k, Number(w[k]) || 0])) as Weights
}

/** Value of some stats under the weights. */
export function statValue(stats: Stats, w: Weights): number {
  let v = 0
  for (const [k, x] of Object.entries(stats)) v += (x ?? 0) * (w[k as StatKey] ?? 0)
  return v
}
