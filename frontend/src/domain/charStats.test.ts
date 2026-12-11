import { describe, expect, it } from 'vitest'
import { fullWeights } from './buildWeights'
import type { CharacterJson } from '../api/types'
import { parseCharacter } from './character'
import charJson from './__fixtures__/character.json'
import { enchantDelta, powerLabel, statSheet } from './charStats'

describe('character sheet', () => {
  const ch = parseCharacter(charJson as unknown as CharacterJson)

  it('keeps base values from the armory', () => {
    expect(ch.statsBase?.agility).toBeTypeOf('number')
    expect(ch.statsBase!.agility).toBeLessThanOrEqual(ch.stats.agility)
  })

  it('planned enchants minus what they replace', () => {
    expect(
      enchantDelta([
        { stats: { agi: 7 }, replaced: { ap: 6, armor: 24 } },
        { stats: { agi: 3, sta: 3 }, replaced: null },
      ]),
    ).toEqual({ agi: 10, ap: -6, armor: -24, sta: 3 })
  })

  it('groups, weights, deltas; hides empty rows and groups', () => {
    const sheet = statSheet(ch, fullWeights({ agi: 2, rap: 1 }), [
      { slot: 'Hands', name: 'Gloves - Agility', stats: { agi: 7 }, replaced: { ap: 6 }, replacedName: 'Armor Kit' },
      { slot: 'Back', name: 'Cloak - Resistance', stats: { resistAll: 5 }, replaced: null, replacedName: null },
    ])
    const groups = sheet.map((g) => g.group)
    expect(groups[0]).toBe('Attributes')
    expect(groups).toContain('Resistances')
    const agi = sheet[0].rows.find((r) => r.def.key === 'agility')!
    expect(agi).toMatchObject({ delta: 7, weight: 2, worth: 14, value: ch.stats.agility })
    expect(agi.sources).toEqual([{ slot: 'Hands', text: 'Gloves - Agility', amount: 7 }])
    const ap = sheet.find((g) => g.group === 'Melee')!.rows.find((r) => r.def.key === 'attack_power')!
    expect(ap.sources).toEqual([{ slot: 'Hands', text: 'replaces Armor Kit', amount: -6 }])
    expect(sheet[0].rows.find((r) => r.def.key === 'strength')!.weight).toBe(0)
    const fire = sheet.find((g) => g.group === 'Resistances')!.rows.find((r) => r.def.key === 'fire_resistance')!
    expect(fire.delta).toBe(5)
    // no delta: resistances (0 for this character) disappear
    expect(statSheet(ch, fullWeights({}), []).every((g) => g.rows.every((r) => r.def.keep || r.value !== 0))).toBe(true)
    expect(powerLabel(1)).toBe('Rage')
    expect(powerLabel(3)).toBe('Mana')
  })
})
