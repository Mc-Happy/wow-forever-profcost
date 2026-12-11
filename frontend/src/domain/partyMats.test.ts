// Party supplies: kit rules by role, product pick by level and alchemist skill, reagent needs, gatherer flows.
import { describe, expect, it } from 'vitest'
import type { AlchEntry } from './alchemy'
import { flows, gatherProf, kitRules, matNeeds, pickEntry } from './partyMats'
import type { PartyCrafter } from './party'

const entry = (
  id: number,
  name: string,
  reqLevel: number,
  learn: number,
  reagents: [number, number][] = [],
): AlchEntry =>
  ({
    r: { id, name, learn, colors: [learn, 0, 0, 0], reagents, creates: [id + 1000] },
    out: id + 1000,
    info: { id: id + 1000, name, reqLevel, subclass: 1 },
    yld: 1,
    prof: 171,
    tier: { family: name, rank: 3 },
  }) as unknown as AlchEntry

describe('kit rules', () => {
  it('heal for all, mana for casters, role elixirs', () => {
    const keys = (classId: number, spec: string, role: 'tank' | 'healer' | 'dps') =>
      kitRules({ classId, spec }, role).map((r) => r.key)
    expect(keys(2, 'Protection', 'tank')).toEqual(['heal', 'mana', 'defense', 'stamina'])
    expect(keys(11, 'Restoration', 'healer')).toEqual(['heal', 'mana', 'regen', 'int'])
    expect(keys(8, 'Frost', 'dps')).toEqual(['heal', 'mana', 'spell', 'school'])
    expect(keys(3, 'Marksmanship', 'dps')).toEqual(['heal', 'mana', 'agi'])
    expect(keys(1, 'Arms', 'dps')).toEqual(['heal', 'str'])
    expect(keys(11, 'Feral Combat', 'dps')).toEqual(['heal', 'mana', 'agi'])
  })
})

describe('product pick', () => {
  const list = [
    entry(1, 'Minor Mana Potion', 5, 25),
    entry(2, 'Lesser Mana Potion', 14, 120),
    entry(3, 'Mana Potion', 22, 160),
    entry(4, 'Greater Mana Potion', 41, 215),
  ]
  const mana = kitRules({ classId: 8, spec: 'Frost' }, 'dps').find((r) => r.key === 'mana')!
  it('highest usable level the alchemist can make', () => {
    expect(pickEntry(list, mana, 38, 300)?.info.name).toBe('Mana Potion')
    expect(pickEntry(list, mana, 45, 300)?.info.name).toBe('Greater Mana Potion')
    expect(pickEntry(list, mana, 38, 130)?.info.name).toBe('Lesser Mana Potion')
    // no alchemist: anything usable (bought)
    expect(pickEntry(list, mana, 38, null)?.info.name).toBe('Mana Potion')
    // alchemist too low for all of them: still the best usable
    expect(pickEntry(list, mana, 38, 1)?.info.name).toBe('Mana Potion')
  })
})

describe('mats and flows', () => {
  it('reagents per craft, enchant mats, gatherers by subclass', () => {
    const x = entry(3, 'Mana Potion', 22, 160, [
      [10, 1],
      [11, 1],
      [12, 1],
    ])
    const needs = matNeeds(
      [
        { x, qty: 5, craft: true },
        { x, qty: 5, craft: false },
      ],
      [{ id: 20, qty: 4 }],
    )
    expect(needs.map((n) => [n.id, n.qty])).toEqual([
      [10, 5],
      [11, 5],
      [12, 5],
      [20, 4],
    ])
    const sub: Record<number, number> = { 10: 9, 11: 9, 12: 0, 20: 6 }
    const garrick = { name: 'Skinning', who: 'Garrick Rook', skill: 225 } as PartyCrafter
    const f = flows(needs, (id) => sub[id], new Map([['Skinning', [garrick]]]))
    expect(f.map((x) => [x.need.id, x.prof, x.gatherer?.who ?? null])).toEqual([
      [10, 'Herbalism', null],
      [11, 'Herbalism', null],
      [20, 'Skinning', 'Garrick Rook'],
    ])
    expect(gatherProf(7)).toBe('Mining')
  })
})
