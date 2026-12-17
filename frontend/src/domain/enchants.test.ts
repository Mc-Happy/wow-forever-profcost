// Enchant planner: effect parsing, character parsing (scrubbed real API response), slot rules, valuation, budget plan,
// enchanter prerequisites. No network, no golden fixtures.
import { beforeEach, describe, expect, it } from 'vitest'
import type { Catalog, CharacterJson, Recipe, TooltipText } from '../api/types'
import charJson from './__fixtures__/character.json'
import { findPreset, fullWeights, statValue } from './buildWeights'
import { characterSlug, parseCharacter } from './character'
import { buildCandidates, candidateTipKeys, fits, itemRule, spellRule } from './enchantCatalog'
import { parseDisplay, parseEffect, parseStats } from './enchantEffect'
import {
  afterHave,
  applyChoices,
  tiers,
  budgetPlan,
  chatMoney,
  CHAT_MAX,
  enchanterAsks,
  enchanterWhisper,
  nearMisses,
  planAll,
  recipeLines,
  shoppingList,
  type Option,
  type PlanPick,
} from './enchantPlan'
import { prereq, vendorsFor } from './enchanterReq'
import { resetStore, store } from './store'

const recipe = (over: Partial<Recipe> = {}): Recipe => ({
  id: 1,
  name: 'Test',
  learn: 1,
  colors: [1, 50, 75, 100],
  skillUps: 1,
  reagents: [[10, 2]],
  creates: null,
  trainer: true,
  cost: 0,
  cooldown: 0,
  starter: false,
  drop: false,
  quest: false,
  event: false,
  vendor: [],
  recipeItem: null,
  reputation: null,
  specialization: null,
  forever: false,
  tools: [],
  focus: null,
  ...over,
})

const catalog = (
  skill: number,
  recipes: Recipe[],
  items: Catalog['items'] = {},
  tools: Catalog['tools'] = {},
): Catalog => {
  const c: Catalog = {
    version: 1,
    skill,
    recipes,
    items,
    vendors: {
      '1318': { name: 'Jessara Cordell', side: 'A', zone: 'Stormwind City' },
      '989': { name: 'Banalash', side: 'H', zone: 'Swamp' },
    },
    tools,
    byId: new Map(recipes.map((r) => [r.id, r])),
    creators: new Map(),
    toolItems: new Set(Object.values(tools ?? {}).flatMap((t) => t.items)),
  }
  for (const r of recipes) if (r.creates) c.creators.set(r.creates[0], [...(c.creators.get(r.creates[0]) ?? []), r])
  return c
}

const tip = (kind: 'spell' | 'item', id: number, name: string, text: string): [string, TooltipText] => [
  `${kind}:${id}`,
  { id, kind, name, text: `${name}\n${text}`, found: true },
]

beforeEach(() => {
  resetStore()
})

describe('enchant effects', () => {
  it('reads the many phrasings of a stat', () => {
    expect(parseStats('Permanently enchant bracers to increase the Stamina of the wearer by 2.')).toEqual({ sta: 2 })
    expect(parseStats("Permanently enchant bracers so they increase the wearer's Agility by 3.")).toEqual({ agi: 3 })
    expect(parseStats('Permanently enchant gloves to grant +7 Agility.')).toEqual({ agi: 7 })
    expect(parseStats('Permanently enchant an Off-Hand to add 6 to intellect and 5 to spirit.')).toEqual({
      int: 6,
      spi: 5,
    })
    expect(parseStats('Permanently enchant a piece of chest armor to grant +3 to all stats.')).toEqual({
      agi: 3,
      str: 3,
      sta: 3,
      int: 3,
      spi: 3,
    })
    expect(parseStats('Permanently enchant a cloak to give 3 to all resistances.')).toEqual({ resistAll: 3 })
    expect(parseStats('Permanently enchant a cloak so that it increases resistance to fire by 10.')).toEqual({
      resistFire: 10,
    })
  })

  it('splits healing+damage into spell power and extra healing', () => {
    expect(parseStats('Permanently enchant bracers to increase healing by up to 16 and damage by up to 6.')).toEqual({
      spellPower: 6,
      healing: 10,
    })
    expect(
      parseStats(
        'Permanently enchant a Melee Weapon to add up to 55 points of healing to healing spells and up to 19 points of damage to damage spells.',
      ),
    ).toEqual({ spellPower: 19, healing: 36 })
    expect(parseStats('Permanently enchant gloves to increase fire damage by up to 20.')).toEqual({ firePower: 20 })
  })

  it('weapon add-ons, kits and temporary buffs', () => {
    const scope = parseEffect(
      'Deadly Scope\nItem Level 42\nRequires Level 30\nUse: Attaches a permanent scope to a bow or gun that increases its damage by 5.\nSell Price: 1',
    )
    expect(scope.stats).toEqual({ rangedDmg: 5 })
    expect(scope.reqLevel).toBe(30)
    expect(scope.temporary).toBe(false)
    const kit = parseEffect(
      'Forceful Heavy Armor Kit\nItem Level 30\nRequires Level 30\nUse: Permanently increase the Attack Power value by 6 and armor value by 24 of an item worn on the chest, legs, hands, or feet. Only usable on items level 15 and above.',
    )
    expect(kit.stats).toEqual({ ap: 6, armor: 24 })
    expect(kit.minItemLevel).toBe(15)
    const stone = parseEffect('Solid Sharpening Stone\nUse: Increase sharp weapon damage by 6 for 30 minutes.')
    expect(stone.stats).toEqual({ meleeDmg: 6 })
    expect(stone.temporary).toBe(true)
    expect(parseStats('Permanently enchant a Two-handed Melee Weapon to do 5 additional points of damage.')).toEqual({
      meleeDmg: 5,
    })
  })

  it('procs and slayers are not stats', () => {
    const crusader = parseEffect(
      'Enchant Weapon - Crusader\nPermanently enchant a melee weapon so that often when attacking in melee it heals for 75 to 125 and increases Strength by 100 for 15 sec.',
    )
    expect(crusader.stats).toEqual({})
    expect(crusader.unparsed).toBe(true)
    expect(crusader.situational).toBe(true)
    const beast = parseEffect('X\nPermanently enchant a Melee Weapon to do 6 additional points of damage to Beasts.')
    expect(beast.stats).toEqual({})
    expect(beast.situational).toBe(true)
    expect(parseEffect('X\nPermanently enchant a cloak to give a 1% chance to dodge.').stats).toEqual({ dodge: 1 })
  })

  it('reads Blizzard display strings of current enchants', () => {
    expect(parseDisplay('Enchanted: Attack Power +6 and Armor +24').stats).toEqual({ ap: 6, armor: 24 })
    expect(parseDisplay('Enchanted: Scope (+5 Damage)', true).stats).toEqual({ rangedDmg: 5 })
    expect(parseDisplay('Enchanted: +3 Weapon Damage').stats).toEqual({ meleeDmg: 3 })
    expect(parseDisplay('Enchanted: +2 All Stats').stats.agi).toBe(2)
    // Forever's own wording ("Enchant Chest - Stats")
    expect(parseDisplay('Enchanted: All Stats +3').stats).toEqual({ agi: 3, str: 3, sta: 3, int: 3, spi: 3 })
  })
})

describe('character', () => {
  const ch = parseCharacter(charJson as unknown as CharacterJson)

  it('parses class, spec by spent points, stats and gear', () => {
    expect(ch.name).toBe('Testy')
    expect(ch.className).toBe('Hunter')
    expect(ch.level).toBe(34)
    expect(ch.faction).toBe('A')
    expect(ch.specs.map((s) => s.name)).toEqual(['Marksmanship', 'Beast Mastery'])
    expect(ch.spec).toBe('Marksmanship')
    expect(ch.stats.agility).toBe(188)
    const chest = ch.gear.find((g) => g.slot === 'CHEST')
    expect(chest?.enchant?.sourceItem?.name).toBe('Forceful Heavy Armor Kit')
    expect(chest?.enchant?.effect.stats).toEqual({ ap: 6, armor: 24 })
    const gun = ch.gear.find((g) => g.slot === 'RANGED')
    expect(gun?.enchant?.effect.stats).toEqual({ rangedDmg: 5 })
    expect(ch.professions.find((p) => p.name === 'Alchemy')?.skill).toBe(225)
  })

  it('slugs', () => {
    expect(characterSlug('Mirelle Hartwood')).toBe('mirelle-hartwood')
    expect(characterSlug(' ädä-BRÏGHTWOOD ')).toBe('ädä-brïghtwood')
    expect(characterSlug('Mirelle')).toBeNull()
    expect(characterSlug('a b c')).toBeNull()
  })

  it('slot rules', () => {
    const mh = ch.gear.find((g) => g.slot === 'MAIN_HAND')! // polearm, two-hander
    const gun = ch.gear.find((g) => g.slot === 'RANGED')!
    expect(fits(spellRule('Enchant 2H Weapon - Agility')!, mh)).toBe(true)
    expect(fits(spellRule('Enchant Weapon - Agility')!, mh)).toBe(true)
    expect(fits(spellRule('Enchant Shield - Stamina')!, mh)).toBe(false)
    expect(fits(itemRule('Attaches a permanent scope to a bow or gun that increases its damage by 3.')!, gun)).toBe(
      true,
    )
    expect(fits(itemRule('Increase sharp weapon damage by 6 for 30 minutes.')!, mh)).toBe(true) // polearm = sharp
    expect(fits(itemRule('Increase the damage of a blunt weapon by 6 for 30 minutes.')!, mh)).toBe(false)
    expect(itemRule('Increase Rage by 30. (5 Min Cooldown)')).toBeNull()
  })

  it('presets', () => {
    expect(findPreset('Hunter', 'Marksmanship')?.spec).toBe('Marksmanship')
    expect(findPreset('Druid', 'Feral')?.spec).toBe('Feral Combat')
    expect(findPreset('Mage', null)?.className).toBe('Mage')
    expect(findPreset('Monk', 'Brewmaster')).toBeNull()
  })
})

describe('plan', () => {
  const ch = parseCharacter(charJson as unknown as CharacterJson)
  const DUST = 10940
  const ESSENCE = 10938
  const KIT = 252453
  const LEATHER = 4234
  const ench = catalog(
    333,
    [
      recipe({ id: 7779, name: 'Enchant Bracer - Minor Agility', reagents: [[DUST, 2]], tools: ['c373'] }),
      recipe({ id: 13661, name: 'Enchant Bracer - Strength', reagents: [[DUST, 1]] }),
      recipe({
        id: 7867,
        name: 'Enchant Boots - Minor Agility',
        reagents: [[ESSENCE, 2]],
        vendor: [{ npc: 1318, price: 500 }],
      }),
      recipe({ id: 9999, name: 'Enchant Bracer - Unpriced', reagents: [[77777, 1]] }),
      recipe({ id: 6218, name: 'Runed Copper Rod', creates: [6218, 1, 1], reagents: [[6217, 1]], learn: 1 }),
      recipe({
        id: 6339,
        name: 'Runed Silver Rod',
        creates: [6339, 1, 1],
        reagents: [
          [6338, 1],
          [6218, 1],
        ],
        learn: 100,
      }),
    ],
    {
      [DUST]: { name: 'Strange Dust', quality: 1, type: 'other', price: null, gathered: false },
      [ESSENCE]: { name: 'Lesser Magic Essence', quality: 2, type: 'other', price: null, gathered: false },
      6217: { name: 'Copper Rod', quality: 1, type: 'vendor', price: 101, gathered: false },
    },
    { c373: { items: [6218], name: 'Runed Copper Rod' }, c374: { items: [6339], name: 'Runed Silver Rod' } },
  )
  const lw = catalog(165, [
    recipe({ id: 19058, name: 'Forceful Heavy Armor Kit', creates: [KIT, 1, 1], reagents: [[LEATHER, 5]], learn: 135 }),
  ])
  const cats = new Map([
    [333, ench],
    [165, lw],
  ])
  const tips = new Map<string, TooltipText | null>([
    tip(
      'spell',
      7779,
      'Enchant Bracer - Minor Agility',
      "Requires Bracers\nPermanently enchant bracers so they increase the wearer's Agility by 3.",
    ),
    tip(
      'spell',
      13661,
      'Enchant Bracer - Strength',
      'Requires Bracers\nPermanently enchant bracers to give +5 Strength.',
    ),
    tip(
      'spell',
      7867,
      'Enchant Boots - Minor Agility',
      "Permanently enchant a pair of boots so they increase the wearer's Agility by 3.",
    ),
    tip('spell', 9999, 'Enchant Bracer - Unpriced', 'Permanently enchant bracers to give +9 Agility.'),
    tip(
      'item',
      KIT,
      'Forceful Heavy Armor Kit',
      'Item Level 30\nRequires Level 30\nUse: Permanently increase the Attack Power value by 6 and armor value by 24 of an item worn on the chest, legs, hands, or feet. Only usable on items level 15 and above.',
    ),
  ])
  const price = (id: number, p: number, q: number) => {
    store.prices!.items[id] = { price: p, quantity: q }
    store.books.set(id, {
      lastUpdated: 'u',
      lastSeen: 'u',
      price: p,
      quantity: q,
      auctions: [{ price: p, quantity: q }],
    })
  }

  it('builds candidates from the catalogs and tooltips', () => {
    expect(candidateTipKeys(cats)).toEqual(
      expect.arrayContaining(['spell:7779', 'spell:13661', 'spell:7867', `item:${KIT}`]),
    )
    const cands = buildCandidates(cats, tips)
    expect(cands.map((c) => c.key).sort()).toEqual([
      'item:252453',
      'spell:13661',
      'spell:7779',
      'spell:7867',
      'spell:9999',
    ])
  })

  it('values against the current enchant and prices from the order books', () => {
    store.prices = { items: {}, snapshot: 's', lastUpdated: 'u' }
    price(DUST, 300, 50)
    price(ESSENCE, 2000, 10)
    price(KIT, 15000, 3)
    price(LEATHER, 1000, 100)
    const w = fullWeights(findPreset('Hunter', 'Marksmanship')!.weights)
    const cands = buildCandidates(cats, tips)
    const slots = planAll(ch, cands, cats, { weights: w, tip: 1000, itemLevels: new Map(), manual: {}, faction: 'A' })
    expect(slots.map((s) => s.gear.slot)).not.toContain('FINGER_1')
    const wrist = slots.find((s) => s.gear.slot === 'WRIST')!
    expect(wrist.current).toBe(0)
    // Minor Agility (3 × 2.4 = 7.2) beats Strength (5 × 0.1); the unpriced one is never the pick
    expect(wrist.best?.cand.name).toBe('Enchant Bracer - Minor Agility')
    expect(wrist.best?.cost.total).toBe(2 * 300 + 1000)
    expect(wrist.best?.gain).toBeCloseTo(7.2)
    expect(wrist.options.find((o) => o.cand.id === 9999)?.cost.total).toBeNull()
    // Strength (+0.5 for 3 s) has a higher gain per gold but less than half the gain: not "best value"
    expect(wrist.value?.cand.name).toBe('Enchant Bracer - Minor Agility')
    // chest already has the kit: re-applying it gains nothing
    const chest = slots.find((s) => s.gear.slot === 'CHEST')!
    expect(chest.current).toBeCloseTo(statValue({ ap: 6, armor: 24 }, w))
    expect(chest.options.find((o) => o.cand.id === KIT)?.gain).toBeCloseTo(0)
    expect(chest.best).toBeNull()
    // a kit is bought when cheaper than its leather (15000 vs 5 × 1000 → craft wins)
    expect(chest.options.find((o) => o.cand.id === KIT)?.cost.how).toBe('craft')
    // waist has no kit yet: the kit fits there? no – waist isn't chest/legs/hands/feet
    expect(slots.find((s) => s.gear.slot === 'WAIST')!.options).toHaveLength(0)
    // manual value for a proc / unparsed effect
    const man = planAll(ch, cands, cats, {
      weights: w,
      tip: 0,
      itemLevels: new Map(),
      manual: { 'spell:13661': 50 },
      faction: 'A',
    })
    expect(man.find((s) => s.gear.slot === 'WRIST')!.best?.cand.id).toBe(13661)
  })

  it('enchanter skill blocks Enchanting spells above it, never items', () => {
    store.prices = { items: {}, snapshot: 's', lastUpdated: 'u' }
    price(DUST, 300, 50)
    price(LEATHER, 1000, 100)
    const w = fullWeights({ agi: 1, str: 1, ap: 0.4 })
    const high = recipe({ id: 20000, name: 'Enchant Bracer - High', reagents: [[DUST, 1]], learn: 100 })
    const ench2 = catalog(333, [...ench.recipes, high], ench.items, ench.tools)
    const cats2 = new Map([
      [333, ench2],
      [165, lw],
    ])
    const tips2 = new Map(tips)
    tips2.set('spell:20000', {
      id: 20000,
      kind: 'spell',
      name: high.name,
      text: `${high.name}\nPermanently enchant bracers to give +20 Agility.`,
      found: true,
    })
    const cands = buildCandidates(cats2, tips2)
    const base = { weights: w, tip: 0, itemLevels: new Map(), manual: {}, faction: 'A' }
    const any = planAll(ch, cands, cats2, { ...base, enchanterSkill: null })
    expect(any.find((s) => s.gear.slot === 'WRIST')!.best?.cand.id).toBe(20000)
    const low = planAll(ch, cands, cats2, { ...base, enchanterSkill: 50 })
    const wrist = low.find((s) => s.gear.slot === 'WRIST')!
    expect(wrist.options.find((o) => o.cand.id === 20000)?.blocked).toBe('needs Enchanting 100')
    expect(wrist.best?.cand.id).not.toBe(20000)
    expect(wrist.options.find((o) => o.cand.id === 7779)?.blocked).toBeNull()
    // items are bought or crafted: never blocked by the enchanter's skill
    const legs = planAll(ch, cands, cats2, { ...base, enchanterSkill: 1 }).find((s) => s.gear.slot === 'LEGS')!
    expect(legs.options.find((o) => o.cand.kind === 'item')?.blocked).toBeNull()
  })

  it('party crafters: no tip for what they can make, their skill lifts the enchanter limit', () => {
    store.prices = { items: {}, snapshot: 's', lastUpdated: 'u' }
    price(DUST, 300, 50)
    price(LEATHER, 1000, 100)
    price(KIT, 15000, 3)
    const w = fullWeights(findPreset('Hunter', 'Marksmanship')!.weights)
    const cands = buildCandidates(cats, tips)
    const base = { weights: w, tip: 1000, itemLevels: new Map(), manual: {}, faction: 'A' }
    const solo = planAll(ch, cands, cats, base).find((s) => s.gear.slot === 'WRIST')!
    expect(solo.best?.cost.total).toBe(2 * 300 + 1000)
    expect(solo.best?.cost.byParty).toBeNull()
    const party = [
      { prof: 333, skill: 175, who: 'Selene Brightoak' },
      { prof: 165, skill: 235, who: 'Garrick Rook' },
    ]
    const withParty = planAll(ch, cands, cats, { ...base, party, enchanterSkill: 1 })
    const wrist = withParty.find((s) => s.gear.slot === 'WRIST')!
    expect(wrist.best?.cost).toMatchObject({ total: 2 * 300, tip: 0, byParty: 'Selene Brightoak' })
    expect(wrist.best?.blocked).toBeNull()
    const kit = withParty.find((s) => s.gear.slot === 'CHEST')!.options.find((o) => o.cand.id === KIT)!
    expect(kit.cost.byParty).toBe('Garrick Rook')
    // too low a skill: no party maker, the tip and the enchanter limit are back
    const weak = planAll(ch, cands, cats, { ...base, party: [{ prof: 333, skill: 0, who: 'X' }] })
    expect(weak.find((s) => s.gear.slot === 'WRIST')!.best?.cost.byParty ?? null).toBeNull()
  })

  it('blocks by character level and item level', () => {
    store.prices = { items: {}, snapshot: 's', lastUpdated: 'u' }
    price(LEATHER, 1000, 100)
    const low = { ...ch, level: 20 }
    const w = fullWeights(findPreset('Hunter', 'Marksmanship')!.weights)
    const cands = buildCandidates(cats, tips)
    const legs = ch.gear.find((g) => g.slot === 'LEGS')!
    const levels = new Map([[legs.id, 10]])
    const s = planAll(low, cands, cats, { weights: w, tip: 0, itemLevels: levels, manual: {}, faction: 'A' })
    expect(s.find((x) => x.gear.slot === 'LEGS')!.options[0].blocked).toBe('needs level 30')
    const s2 = planAll(ch, cands, cats, { weights: w, tip: 0, itemLevels: levels, manual: {}, faction: 'A' })
    expect(s2.find((x) => x.gear.slot === 'LEGS')!.options[0].blocked).toMatch(/item level 15\+/)
  })

  it('budget plan: a lower tier that fits beats the top tier that does not; near misses', () => {
    store.prices = { items: {}, snapshot: 's', lastUpdated: 'u' }
    price(DUST, 300, 50)
    price(ESSENCE, 2000, 10)
    price(77777, 2000, 10)
    // +9 Agility (2000c) is the top tier and the only "best value" (Strength/Minor Agility < half its gain)
    const w = fullWeights({ agi: 1, str: 0.4 })
    const cands = buildCandidates(cats, tips).filter((c) => c.kind === 'spell')
    const slots = planAll(ch, cands, cats, { weights: w, tip: 0, itemLevels: new Map(), manual: {}, faction: 'A' })
    const wrist = slots.find((s) => s.gear.slot === 'WRIST')!
    expect(wrist.value?.cand.name).toBe('Enchant Bracer - Unpriced')
    const plan = budgetPlan(slots, 1000)
    expect(plan.picks.map((p) => p.option.cand.name)).toEqual(['Enchant Bracer - Minor Agility'])
    expect(plan.cost).toBe(600)
    expect(plan.skipped.map((p) => p.option.cand.name)).toEqual(['Enchant Boots - Minor Agility'])
    const near = nearMisses(slots, plan, 1000)
    const up = near.find((m) => m.option.cand.name === 'Enchant Bracer - Unpriced')!
    expect(up).toMatchObject({ kind: 'budget', extraCost: 1400, over: 1000, extraGain: 6 })
    expect(near.find((m) => m.option.cand.name === 'Enchant Boots - Minor Agility')).toMatchObject({
      kind: 'budget',
      from: null,
      over: 3600,
    })
    // enough for both: the optimum spends it on the biggest total gain
    const both = budgetPlan(slots, 6000)
    expect(both.picks.map((p) => p.option.cand.name).sort()).toEqual([
      'Enchant Boots - Minor Agility',
      'Enchant Bracer - Unpriced',
    ])
    // an enchanter a few points short: the +9 is a near miss by skill, not budget
    const skilled = planAll(ch, cands, cats, {
      weights: w,
      tip: 0,
      itemLevels: new Map(),
      manual: {},
      faction: 'A',
      enchanterSkill: 0,
    })
    const nm = nearMisses(skilled, budgetPlan(skilled, null), null)
    expect(nm.length).toBeGreaterThan(0)
    expect(nm.every((m) => m.kind === 'skill' && m.over === 1)).toBe(true)
  })

  it('whisper to an enchanter: their recipes, your mats, total tip, split at the chat limit', () => {
    store.prices = { items: {}, snapshot: 's', lastUpdated: 'u' }
    price(DUST, 300, 50)
    price(ESSENCE, 2000, 10)
    const w = fullWeights({ agi: 1, str: 1, ap: 0.4 })
    const slots = planAll(ch, buildCandidates(cats, tips), cats, {
      weights: w,
      tip: 5000,
      itemLevels: new Map(),
      manual: {},
      faction: 'A',
    })
    const plan = budgetPlan(slots, null)
    // a bought item is not the enchanter's job
    const p0 = plan.picks[0]
    const kit = { ...p0, option: { ...p0.option, cost: { ...p0.option.cost, how: 'buy' as const } } }
    const asks = enchanterAsks([...plan.picks, kit])
    expect(asks.map((a) => a.recipe).sort()).toEqual(['Enchant Boots - Minor Agility', 'Enchant Bracer - Strength'])
    const msg = enchanterWhisper(asks, 5000)
    expect(msg).toHaveLength(1)
    expect(msg[0]).toMatch(/^Hi! Saw your enchanting offer - could you do /)
    expect(msg[0]).toMatch(/ and /)
    expect(msg[0]).toMatch(/\? I have the mats\. 1g tip for all\. Where can we meet\?$/)
    // the enchanter lacks one: ask for the other only
    expect(enchanterWhisper(asks.slice(0, 1), 5000)[0]).toMatch(/could you do [^,]+\? I have the mats\. 50s tip\./)
    expect(enchanterWhisper([], 5000)).toEqual([])
    const lines = enchanterWhisper(
      Array.from({ length: 20 }, () => asks[0]),
      0,
    )
    expect(lines.length).toBeGreaterThan(1)
    expect(lines.every((l) => l.length <= CHAT_MAX)).toBe(true)
    expect(lines[1]).toMatch(/^\.\.\.and /)
    expect(lines[lines.length - 1]).toMatch(/Will tip\. Where can we meet\?$/)
    expect([chatMoney(15000), chatMoney(7500), chatMoney(20), chatMoney(10000)]).toEqual(['1g 50s', '75s', '20c', '1g'])
  })

  it('choices: tiers, unticked slots re-plan the rest, a tier step changes only its slot', () => {
    store.prices = { items: {}, snapshot: 's', lastUpdated: 'u' }
    price(DUST, 300, 50)
    price(ESSENCE, 2000, 10)
    price(77777, 2000, 10)
    const w = fullWeights({ agi: 1, str: 0.4 })
    const cands = buildCandidates(cats, tips).filter((c) => c.kind === 'spell')
    const slots = planAll(ch, cands, cats, { weights: w, tip: 0, itemLevels: new Map(), manual: {}, faction: 'A' })
    const wrist = slots.find((s) => s.gear.slot === 'WRIST')!
    expect(tiers(wrist).map((o) => o.cand.name)).toEqual([
      'Enchant Bracer - Strength',
      'Enchant Bracer - Minor Agility',
      'Enchant Bracer - Unpriced',
    ])
    const none = { excluded: new Set<string>(), chosen: new Map<string, string | null>() }
    const names = (p: { picks: PlanPick[] }) => p.picks.map((x) => x.option.cand.name).sort()
    // 4600: the +9 (2000, gain 9) beats boots + Minor Agility (4600, gain 6)
    expect(names(applyChoices(slots, 4600, none))).toEqual(['Enchant Bracer - Unpriced'])
    // wrist unticked: the gold goes to the boots
    expect(names(applyChoices(slots, 4600, { ...none, excluded: new Set(['WRIST']) }))).toEqual([
      'Enchant Boots - Minor Agility',
    ])
    // step the wrist down: only the wrist changes (the boots don't get the freed gold)
    const down = applyChoices(slots, 4600, { ...none, chosen: new Map([['WRIST', tiers(wrist)[0].cand.key]]) })
    expect(names(down)).toEqual(['Enchant Bracer - Strength'])
    // step it up past the budget: over budget is reported
    const up = applyChoices(slots, 1000, { ...none, chosen: new Map([['WRIST', tiers(wrist)[2].cand.key]]) })
    expect(up.base.picks.map((p) => p.option.cand.name)).toEqual(['Enchant Bracer - Minor Agility'])
    expect(names(up)).toEqual(['Enchant Bracer - Unpriced'])
    expect(up.overBudget).toBe(1000)
    // no enchant on the wrist; a stale key is ignored
    expect(names(applyChoices(slots, 4600, { ...none, chosen: new Map([['WRIST', null]]) }))).toEqual([])
    expect(names(applyChoices(slots, 4600, { ...none, chosen: new Map([['WRIST', 'gone']]) }))).toEqual(
      names(applyChoices(slots, 4600, none)),
    )
  })

  it('materials you already have: buy the rest, priced from the book', () => {
    store.prices = { items: {}, snapshot: 's', lastUpdated: 'u' }
    store.books.set(DUST, {
      lastUpdated: 'u',
      lastSeen: 'u',
      price: 100,
      quantity: 6,
      auctions: [
        { price: 100, quantity: 2 },
        { price: 150, quantity: 4 },
      ],
    })
    const [some, all, none] = afterHave(
      [
        { id: DUST, qty: 5, total: 650, max: 150 },
        { id: ESSENCE, qty: 2, total: 4000, max: 2000 },
        { id: LEATHER, qty: 3, total: 300, max: 100 },
      ],
      { [DUST]: 3, [ESSENCE]: 5 },
    )
    expect(some).toEqual({ id: DUST, need: 5, have: 3, buy: 2, total: 200, max: 100 })
    expect(all).toMatchObject({ need: 2, have: 5, buy: 0, total: 0 })
    expect(none).toEqual({ id: LEATHER, need: 3, have: 0, buy: 3, total: 300, max: 100 })
  })

  it('efficiency limit: a tier (or a step up) must pay min gain per gold', () => {
    store.prices = { items: {}, snapshot: 's', lastUpdated: 'u' }
    price(DUST, 300, 50)
    price(ESSENCE, 2000, 10)
    price(77777, 2000, 10)
    const w = fullWeights({ agi: 1, str: 0.4 })
    const cands = buildCandidates(cats, tips).filter((c) => c.kind === 'spell')
    const slots = planAll(ch, cands, cats, { weights: w, tip: 0, itemLevels: new Map(), manual: {}, faction: 'A' })
    const names = (p: { picks: PlanPick[] }) => p.picks.map((x) => x.option.cand.name).sort()
    // wrist: Strength +2 / 3s, Minor Agility +3 / 6s, +9 / 20s; boots: +3 / 40s
    expect(names(budgetPlan(slots, null))).toEqual(['Enchant Boots - Minor Agility', 'Enchant Bracer - Unpriced'])
    // 20/g: boots (7.5/g) drop out; the +9 stays (its step over Minor Agility pays 6 / 0.14g = 43/g)
    expect(names(budgetPlan(slots, null, 20))).toEqual(['Enchant Bracer - Unpriced'])
    // 45/g: only Strength (66/g) pays; each step up is below the limit
    const strict = budgetPlan(slots, null, 45)
    expect(names(strict)).toEqual(['Enchant Bracer - Strength'])
    // the same with a budget that would allow everything
    expect(names(budgetPlan(slots, 100000, 45))).toEqual(['Enchant Bracer - Strength'])
    const near = nearMisses(slots, strict, null, 2, 45)
    const wrist = near.filter((m) => m.slot.gear.slot === 'WRIST')
    expect(wrist.every((m) => m.kind === 'efficiency')).toBe(true)
    expect(wrist.find((m) => m.option.cand.name === 'Enchant Bracer - Minor Agility')!.over).toBeCloseTo(1 / 0.03)
    expect(near.find((m) => m.slot.gear.slot === 'FEET')).toMatchObject({ kind: 'efficiency', over: 7.5 })
    // the step closest to paying off comes first: +9 (41/g) before Minor Agility (33/g)
    expect(wrist[0].option.cand.name).toBe('Enchant Bracer - Unpriced')
    // applyChoices passes the limit on
    const none = { excluded: new Set<string>(), chosen: new Map<string, string | null>() }
    expect(names(applyChoices(slots, null, none, 45))).toEqual(['Enchant Bracer - Strength'])
  })

  it('budget plan: most gain within the budget', () => {
    store.prices = { items: {}, snapshot: 's', lastUpdated: 'u' }
    price(DUST, 300, 50)
    price(ESSENCE, 2000, 10)
    const w = fullWeights({ agi: 1, str: 1 })
    const cands = buildCandidates(cats, tips).filter((c) => c.kind === 'spell')
    const slots = planAll(ch, cands, cats, { weights: w, tip: 0, itemLevels: new Map(), manual: {}, faction: 'A' })
    const all = budgetPlan(slots, null)
    expect(all.picks.map((p) => p.option.cand.name).sort()).toEqual([
      'Enchant Boots - Minor Agility',
      'Enchant Bracer - Strength',
    ])
    expect(all.cost).toBe(300 + 4000)
    const tight = budgetPlan(slots, 1000)
    expect(tight.picks.map((p) => p.option.cand.name)).toEqual(['Enchant Bracer - Strength'])
    expect(tight.skipped.map((p) => p.option.cand.name)).toEqual(['Enchant Boots - Minor Agility'])
    expect(shoppingList(all.picks)).toEqual([
      { id: ESSENCE, qty: 2, total: 4000, max: 2000 },
      { id: DUST, qty: 1, total: 300, max: 300 },
    ])
  })

  it('recipe items for the shopping list: once each, cheapest of AH and vendor, favor without gold', () => {
    store.prices = { items: {}, snapshot: 's', lastUpdated: 'u' }
    const F1 = 6347
    const F2 = 11039
    const F3 = 249525
    price(F1, 5000, 2)
    price(F2, 9000, 1)
    const r1 = recipe({ id: 1, name: 'Enchant Bracer - A', recipeItem: F1, trainer: false })
    const r2 = recipe({
      id: 2,
      name: 'Enchant Boots - B',
      recipeItem: F2,
      trainer: false,
      vendor: [{ npc: 1318, price: 4000 }],
    })
    const r3 = recipe({
      id: 3,
      name: 'Enchant Cloak - C',
      recipeItem: F3,
      trainer: false,
      vendor: [{ npc: 1318, price: 0, currency: [3402, 240] }],
    })
    const r4 = recipe({ id: 4, name: 'Enchant Chest - D', trainer: true })
    const rk = recipe({ id: 5, name: 'Kit', creates: [KIT, 1, 1], recipeItem: 777 })
    const cat = catalog(333, [r1, r2, r3, r4])
    const cats3 = new Map([
      [333, cat],
      [165, catalog(165, [rk])],
    ])
    const pick = (
      r: Recipe,
      kind: 'spell' | 'item' = 'spell',
      how: 'enchanter' | 'buy' | 'craft' = 'enchanter',
      prof = 333,
    ): PlanPick => ({
      slot: null as never,
      option: {
        cand: {
          key: `${kind}:${r.id}`,
          kind,
          id: r.id,
          name: r.name,
          prof,
          recipe: r,
          rule: null as never,
          effect: null as never,
        },
        cost: { how },
      } as unknown as Option,
    })
    const lines = recipeLines(
      [pick(r1), pick(r1), pick(r2), pick(r3), pick(r4), pick(rk, 'item', 'buy', 165)],
      cats3,
      'A',
    )
    const by = new Map(lines.map((l) => [l.id, l]))
    expect(lines).toHaveLength(3) // r1 once, no line for the trainer recipe or the bought kit
    expect(by.get(F1)).toMatchObject({
      source: 'ah',
      total: 5000,
      forNames: ['Enchant Bracer - A', 'Enchant Bracer - A'],
    })
    expect(by.get(F2)).toMatchObject({ source: 'vendor', total: 4000, vendor: 'Jessara Cordell' })
    expect(by.get(F3)).toMatchObject({ source: 'favor', total: null, favor: 240 })
    // Horde: the Alliance vendor doesn't count, so the AH price is used
    expect(recipeLines([pick(r2)], cats3, 'H')[0]).toMatchObject({ source: 'ah', total: 9000 })
    // a crafted kit needs its pattern
    expect(recipeLines([pick(rk, 'item', 'craft', 165)], cats3, 'A')[0]).toMatchObject({
      id: 777,
      source: 'none',
      total: null,
    })
  })

  it('enchanter prerequisites: skill, rod chain, sources', () => {
    const silverNeeded = recipe({
      id: 5,
      name: 'Enchant Cloak - X',
      learn: 0,
      colors: [0, 120, 140, 160],
      tools: ['c374'],
    })
    const p = prereq(ench, 333, silverNeeded)
    expect(p.guessed).toBe(true)
    expect(p.skill).toBe(95)
    expect(p.tools[0].name).toBe('Runed Silver Rod')
    expect(p.tools[0].skill).toBe(100)
    expect(p.tools[0].chain.map((t) => t.name)).toEqual(['Runed Copper Rod'])
    const boots = prereq(ench, 333, ench.byId.get(7867)!)
    const v = boots.sources.find((s) => s.kind === 'vendor')
    expect(v && v.kind === 'vendor' && vendorsFor(v.npcs, 'A').map((n) => n.name)).toEqual(['Jessara Cordell'])
    const rep = prereq(
      ench,
      333,
      recipe({ reputation: { faction: 'Timbermaw Hold', standing: 'Honored' }, trainer: false }),
    )
    expect(rep.sources).toEqual([{ kind: 'reputation', faction: 'Timbermaw Hold', standing: 'Honored' }])
  })
})
