// Smelting (Mining) for the bars transmutes use. The Wowhead leveling catalogs this app loads have no Mining, so the
// ore -> bar recipes are listed here. Ids checked against the Wowhead Forever item data (all three ores are traded on
// the AH). Heavy Thorium Bar (Forever-only, Legionite) is left out: its smelting recipe isn't confirmed. Arcane Crystal
// and Fel Crystal can't be crafted at all.

export interface Smelt {
  bar: number
  ore: number
  /** ore per smelt */
  oreQty: number
  /** bars per smelt */
  barQty: number
  /** Mining skill to learn it */
  skill: number
}

export const SMELTING: Smelt[] = [
  { bar: 3575, ore: 2772, oreQty: 1, barQty: 1, skill: 125 }, // Iron Bar <- Iron Ore
  { bar: 3860, ore: 3858, oreQty: 1, barQty: 1, skill: 175 }, // Mithril Bar <- Mithril Ore
  { bar: 12359, ore: 10620, oreQty: 1, barQty: 1, skill: 230 }, // Thorium Bar <- Thorium Ore
]

const byBar = new Map(SMELTING.map((s) => [s.bar, s]))
export const smeltOf = (bar: number): Smelt | undefined => byBar.get(bar)
/** ore per bar */
export const oreRatio = (s: Smelt): number => s.oreQty / s.barQty
export const smeltOreIds = (): number[] => SMELTING.map((s) => s.ore)
