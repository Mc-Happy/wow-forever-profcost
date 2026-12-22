// Party: roles, composition, profession coverage, enchant audit. Synthetic characters shaped like the party's armory data.
import { describe, expect, it } from 'vitest'
import type { Character, Gear } from './character'
import { parseDisplay } from './enchantEffect'
import {
  composition,
  enchantAudit,
  memberWeights,
  partyCrafters,
  partyProfessions,
  partyRecords,
  roleOf,
  sharedQuests,
} from './party'

const gear = (slot: string, enchant: string | null, over: Partial<Gear> = {}): Gear => ({
  slot,
  slotName: slot,
  id: slot.length,
  name: slot,
  quality: 'RARE',
  inv: '',
  sub: 'Cloth',
  itemClass: 'Armor',
  stats: [],
  enchant: enchant ? { id: 1, display: enchant, sourceItem: null, effect: parseDisplay(enchant, false) } : null,
  temp: null,
  ...over,
})

const char = (over: Partial<Character>): Character => ({
  slug: 'a-b',
  name: 'A',
  surname: 'B',
  level: 38,
  classId: 8,
  className: 'Mage',
  race: 'Human',
  faction: 'A',
  guild: null,
  specs: [],
  spec: null,
  stats: {},
  gear: [],
  professions: [],
  avatarUrl: null,
  renderUrl: null,
  fetchedAt: 0,
  ...over,
})

const mage = char({
  slug: 'selene-brightoak',
  name: 'Selene',
  surname: 'Brightoak',
  spec: 'Frost',
  professions: [
    { name: 'Enchanting', skill: 175, max: 225 },
    { name: 'Tailoring', skill: 143, max: 150 },
  ],
  gear: [
    gear('BACK', 'Enchanted: Agility +3'),
    gear('CHEST', 'Enchanted: Intellect +4'),
    gear('WRIST', null),
    gear('HEAD', null),
    gear('MAIN_HAND', 'Enchanted: Intellect +5', { inv: 'TWOHWEAPON', sub: 'Staff' }),
    gear('RANGED', null, { inv: 'RANGEDRIGHT', sub: 'Wand' }),
  ],
})
const paladin = char({ className: 'Paladin', classId: 2, spec: 'Protection' })
const druid = char({
  className: 'Druid',
  classId: 11,
  spec: 'Restoration',
  slug: 'garrick-rook',
  name: 'Garrick',
  surname: 'Rook',
  professions: [{ name: 'Leatherworking', skill: 235, max: 300 }],
})
const hunter = char({ className: 'Hunter', classId: 3, spec: 'Marksmanship' })

describe('party roles', () => {
  it('reads the role from the main spec', () => {
    expect(roleOf(paladin)).toBe('tank')
    expect(roleOf(druid)).toBe('healer')
    expect(roleOf(mage)).toBe('dps')
    expect(roleOf(hunter)).toBe('dps')
    expect(roleOf(char({ className: 'Paladin', spec: 'Holy' }))).toBe('healer')
  })
  it('counts the composition and names gaps', () => {
    const c = composition([mage, paladin, druid, hunter])
    expect(c.counts).toEqual({ tank: 1, healer: 1, dps: 2 })
    expect(c.gaps).toEqual([])
    expect(composition([mage, hunter]).gaps).toEqual(['No tank', 'No healer'])
    expect(composition([]).gaps).toEqual([])
  })
})

describe('party professions', () => {
  it('lists the best member per profession', () => {
    const p = partyProfessions([mage, druid])
    expect(p.get('Enchanting')?.[0]).toMatchObject({ who: 'Selene Brightoak', skill: 175, prof: 333 })
    const cr = partyCrafters([mage, druid])
    expect(cr.map((c) => c.name).sort()).toEqual(['Enchanting', 'Leatherworking', 'Tailoring'])
  })
})

describe('enchant audit', () => {
  it('flags empty slots and stats the build does not use', () => {
    const a = enchantAudit(mage, memberWeights(mage))
    // back, chest, wrist, staff — not the head or the wand
    expect(a.slots).toBe(4)
    expect(a.enchanted).toBe(3)
    expect(a.lines.map((l) => `${l.gear.slot}:${l.kind}`).sort()).toEqual(['BACK:wrongStat', 'WRIST:empty'])
  })
  it('saved weights override the preset', () => {
    const a = enchantAudit(mage, memberWeights(mage, { weights: { agi: 0.5 } }))
    expect(a.lines.map((l) => l.kind)).toEqual(['empty'])
  })
})

describe('sharedQuests', () => {
  it('keeps quests two or more members hold, most shared first', () => {
    const q = sharedQuests([
      {
        slug: 'a',
        activeQuests: [
          [1, 'Saltwater Savages'],
          [2, 'Alone'],
          [3, 'Bandits'],
        ],
      },
      {
        slug: 'b',
        activeQuests: [
          [1, 'Saltwater Savages'],
          [3, 'Bandits'],
        ],
      },
      { slug: 'c', activeQuests: [[1, 'Saltwater Savages']] },
      { slug: 'd' },
    ])
    expect(q).toEqual([
      { id: 1, name: 'Saltwater Savages', slugs: ['a', 'b', 'c'] },
      { id: 3, name: 'Bandits', slugs: ['a', 'b'] },
    ])
  })
})

describe('partyRecords', () => {
  it('sums grouped stats, crowns a single leader and drops empty rows', () => {
    const rows = partyRecords([
      { slug: 'a', records: { kills: 10, hpots: 3, mpots: 4, fish: 5 } },
      { slug: 'b', records: { kills: 20, hpots: 1, fish: 5 } },
      { slug: 'c' },
    ])
    expect(rows.find((r) => r.label === 'Kills')).toMatchObject({ values: [10, 20, null], leader: 'b' })
    expect(rows.find((r) => r.label === 'Potions')).toMatchObject({ values: [7, 1, null], leader: 'a' })
    expect(rows.find((r) => r.label === 'Fish caught')?.leader).toBeNull()
    expect(rows.some((r) => r.label === 'Deaths')).toBe(false)
  })
})
