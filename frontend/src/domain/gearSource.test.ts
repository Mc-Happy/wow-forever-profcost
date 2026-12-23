// Gear tab source kinds and blockers on made-up item facts.
import { describe, expect, it } from 'vitest'
import type { GqData, GqFact } from './gearquest'
import { blockersOf, reachOf, readFilter, sourceKind, type Reach } from './gearSource'

const fact = (over: Partial<GqFact>): GqFact => ({
  name: 'X',
  quality: 2,
  ilvl: 30,
  reqLevel: 25,
  sourceType: 'world_drop',
  instructions: '',
  ...over,
})
const d = { instanceRewards: new Set([900, 901]) } as unknown as GqData

describe('sourceKind', () => {
  it('tells sources apart', () => {
    expect(sourceKind(fact({ sourceType: 'quest_reward', questName: 'Q' }), 1, d)).toBe('quest')
    expect(sourceKind(fact({ sourceType: 'quest_reward', questName: 'Into the Scarlet Monastery' }), 900, d)).toBe(
      'dungeonQuest',
    )
    expect(
      sourceKind(fact({ sourceType: 'quest_reward', instructions: 'Kill Ragnaros in Molten Core.' }), 901, d),
    ).toBe('raid')
    expect(sourceKind(fact({ sourceType: 'boss_drop', zone: 'The Stockade', npc: 'Bazil' }), 2, d)).toBe('dungeonDrop')
    expect(sourceKind(fact({ sourceType: 'boss_drop', zone: 'Molten Core' }), 3, d)).toBe('raid')
    // a boss in the open world
    expect(sourceKind(fact({ sourceType: 'boss_drop', zone: 'Feralas', zoneOpen: true }), 4, d)).toBe('rare')
    expect(
      sourceKind(fact({ sourceType: 'vendor', instructions: 'Costs Honor Points and tokens (Marks of Honor).' }), 5, d),
    ).toBe('vendorHonor')
    expect(sourceKind(fact({ sourceType: 'vendor', pvpRank: 'Sergeant (Rank 3)' }), 6, d)).toBe('vendorHonor')
    expect(sourceKind(fact({ sourceType: 'vendor', reqRep: ['The Defilers', 'Honored'] }), 7, d)).toBe('vendorRep')
    expect(sourceKind(fact({ sourceType: 'vendor', instructions: 'Bought from Lara.' }), 8, d)).toBe('vendorGold')
    const favor = fact({
      sourceType: 'vendor',
      profession: 'Blacksmithing',
      instructions:
        'You can buy the recipe from Gor’mak at the Durotar Supply and Logistics camp northwest of the Crossroads in The Barrens, or from Stondry Darkhammer at the Azeroth Commerce Authority camp at Three Corners in Redridge Mountains.',
    })
    expect(sourceKind(favor, 13, d)).toBe('vendorFavor')
    expect(
      blockersOf(
        favor,
        50,
        'vendorFavor',
        reachOf(
          { professions: [] },
          () => true,
          () => null,
        ),
      ),
    ).toEqual([{ kind: 'bop', why: 'BoP · needs Blacksmithing' }])
    expect(sourceKind(fact({ sourceType: 'profession' }), 9, d)).toBe('crafted')
    expect(sourceKind(fact({ sourceType: 'fishing' }), 10, d)).toBe('other')
    // not on the addon's instance-reward list, but filed in a dungeon
    const maraudon = fact({ sourceType: 'quest_reward', zone: 'Maraudon', questName: 'Corruption of Earth and Seed' })
    expect(sourceKind(maraudon, 12, d, new Set(['Maraudon']))).toBe('dungeonQuest')
    expect(sourceKind(maraudon, 12, d)).toBe('quest')
    expect(sourceKind(null, 11, d)).toBe('other')
  })
})

describe('blockersOf', () => {
  const reach = (over: Partial<Reach> = {}): Reach => ({
    ...reachOf(
      {
        reps: [
          ['The Defilers', 4, 'Friendly'],
          ['Timbermaw Hold', 6, 'Revered'],
        ],
        professions: [{ name: 'Alchemy' }],
        completedQuests: [100, 101],
      },
      (id) => (id === 50 ? true : id === 51 ? false : undefined),
      (name) => ({ Done: [100, 101], Half: [100, 102] })[name] ?? null,
    ),
    ...over,
  })
  const kinds = (f: GqFact, id: number) => blockersOf(f, id, sourceKind(f, id, d), reach()).map((b) => b.kind)

  it('compares the reputation standing with the character', () => {
    const r = blockersOf(fact({ sourceType: 'vendor', reqRep: ['The Defilers', 'Honored'] }), 1, 'vendorRep', reach())
    expect(r).toEqual([{ kind: 'rep', why: 'needs Honored · The Defilers (you: Friendly)' }])
    expect(kinds(fact({ sourceType: 'vendor', reqRep: ['Timbermaw Hold', 'Honored'] }), 1)).toEqual([])
    // a faction never met counts as Neutral
    expect(kinds(fact({ sourceType: 'vendor', reqRep: ['Cenarion Circle', 'Neutral'] }), 1)).toEqual([])
    expect(kinds(fact({ sourceType: 'vendor', reqRep: ['Cenarion Circle', 'Friendly'] }), 1)).toEqual(['rep'])
  })

  it('honor, raid', () => {
    expect(
      kinds(fact({ sourceType: 'vendor', pvpRank: 'Knight (Rank 6)', reqRep: ['The Defilers', 'Exalted'] }), 1),
    ).toEqual(['honor', 'rep'])
    expect(kinds(fact({ sourceType: 'boss_drop', zone: 'Molten Core' }), 1)).toEqual(['raid'])
  })

  it('BoP crafts only without the profession and only when known to bind on pickup', () => {
    expect(kinds(fact({ sourceType: 'profession', profession: 'Blacksmithing' }), 50)).toEqual(['bop'])
    expect(kinds(fact({ sourceType: 'profession', profession: 'Blacksmithing' }), 51)).toEqual([])
    expect(kinds(fact({ sourceType: 'profession', profession: 'Blacksmithing' }), 52)).toEqual([])
    expect(kinds(fact({ sourceType: 'profession', profession: 'Alchemy' }), 50)).toEqual([])
  })

  it('a quest counts as done only when every quest of that name is', () => {
    expect(kinds(fact({ sourceType: 'quest_reward', questName: 'Done' }), 1)).toEqual(['done'])
    expect(kinds(fact({ sourceType: 'quest_reward', questName: 'Half' }), 1)).toEqual([])
    expect(kinds(fact({ sourceType: 'quest_reward', questName: 'Unknown' }), 1)).toEqual([])
  })
})

describe('readFilter', () => {
  it('defaults to everything listed and every blocker hidden; ignores junk', () => {
    expect(readFilter(null)).toEqual({ hide: ['honor', 'rep', 'raid', 'bop', 'done'] })
    // an older filter with source chips: those are dropped
    expect(readFilter('{"off":["quest","nope"],"hide":["rep","x"]}')).toEqual({ hide: ['rep'] })
  })
})
