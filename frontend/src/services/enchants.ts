// Data loading for the Enchants tab: the character (Blizzard Profile API via the backend), the four enchant-making
// professions' catalogs, tooltip texts (effects), and AH order books + history for everything that could be bought.
import { pool, StaticSource, type DataSource } from '../api/source'
import type { Catalog, CharacterJson, ItemsLike, TooltipText } from '../api/types'
import { parseCharacter, type Character } from '../domain/character'
import { buildCandidates, candidateTipKeys, ENCHANT_PROFS, fits, type Candidate } from '../domain/enchantCatalog'
import { parseEffect } from '../domain/enchantEffect'
import { resetCostMemo } from '../domain/enchantPlan'
import { store } from '../domain/store'
import { loadBooks, loadInfos, loadPrices, loadProfession, loadSeries } from './loaders'
import type { Status } from './estimate'

const quiet: Status = () => {}

/** Tooltip texts by "spell:ID" / "item:ID" (null = could not be loaded). Kept for the page's lifetime. */
export const tips = new Map<string, TooltipText | null>()

export interface EnchantData {
  char: Character
  cats: Map<number, Catalog>
  cands: Candidate[]
  /** equipped item id → item level (from its tooltip) */
  itemLevels: Map<number, number | null>
  /** names/qualities of every item shown (all four catalogs + items only known from tooltips) */
  items: ItemsLike
}

export async function loadTips(src: DataSource, keys: string[], onProgress?: (d: number, n: number) => void) {
  const todo = keys.filter((k) => !tips.has(k))
  let done = 0
  await pool(todo, 6, async (k) => {
    const [kind, id] = k.split(':')
    try {
      tips.set(k, await src.getJSON<TooltipText>(`/wh/tip/${kind}/${id}`))
    } catch {
      tips.set(k, null)
    }
    onProgress?.(++done, todo.length)
  })
}

/** Characters available in a static snapshot (live backend: any name can be looked up → null). */
export async function snapshotCharacters(src: DataSource): Promise<string[] | null> {
  return src instanceof StaticSource ? src.characters() : null
}

export async function loadCharacter(src: DataSource, slug: string, refresh = false): Promise<Character> {
  const j = await src.getJSON<CharacterJson>(
    `/bnet/character/${encodeURIComponent(slug)}${refresh && !src.isStatic ? '?refresh=1' : ''}`,
  )
  return parseCharacter(j)
}

/** Everything the enchant plan needs for an already-loaded character (state/character.ts). */
export async function loadEnchantTab(
  src: DataSource,
  char: Character,
  refresh = false,
  onStatus: Status = quiet,
): Promise<EnchantData> {
  const d = await loadEnchantData(src, [char], refresh, onStatus)
  return { char, cats: d.cats, cands: d.cands, itemLevels: d.itemLevels, items: d.items }
}

export interface PartyEnchantData {
  chars: Character[]
  cats: Map<number, Catalog>
  cands: Candidate[]
  itemLevels: Map<number, number | null>
  items: ItemsLike
}

/**
 * Catalogs, effects and prices for several characters at once (the party): one catalog load, the union of every
 * member's fitting candidates priced once.
 */
export async function loadEnchantData(
  src: DataSource,
  chars: Character[],
  refresh = false,
  onStatus: Status = quiet,
): Promise<PartyEnchantData> {
  onStatus('Loading recipes (Enchanting, Leatherworking, Engineering, Blacksmithing)…')
  await loadPrices(src, false)
  const cats = new Map<number, Catalog>()
  for (const p of ENCHANT_PROFS) {
    try {
      cats.set(p, (await loadProfession(src, p)).cat)
    } catch (e) {
      console.warn(`catalog ${p} unavailable`, e)
    }
  }
  const gear = chars.flatMap((c) => c.gear)
  const extra = [...new Set(gear.flatMap((g) => (g.enchant?.sourceItem ? [g.enchant.sourceItem.id] : [])))]
  const keys = [...candidateTipKeys(cats, extra), ...new Set(gear.map((g) => `item:${g.id}`))]
  await loadTips(src, keys, (d, n) => onStatus(`Reading enchant effects ${d}/${n}…`))
  const cands = buildCandidates(cats, tips, extra)
  const itemLevels = new Map(
    gear.map((g) => [
      g.id,
      (() => {
        const t = tips.get(`item:${g.id}`)
        return t?.found ? parseEffect(t.text).itemLevel : null
      })(),
    ]),
  )

  // price only what fits the characters' gear: reagents, finished items, recipe items (+ one level of sub-reagents)
  const fitting = cands.filter((c) => gear.some((g) => fits(c.rule, g)))
  const ids = new Set<number>()
  for (const c of fitting) {
    if (c.kind === 'item') ids.add(c.id)
    if (c.recipe?.recipeItem) ids.add(c.recipe.recipeItem)
    const cat = c.prof != null ? cats.get(c.prof) : undefined
    for (const [rid] of c.recipe?.reagents ?? []) {
      ids.add(rid)
      for (const r of cat?.creators.get(rid) ?? []) for (const [sub] of r.reagents) ids.add(sub)
    }
  }
  const list = [...ids]
  const live = refresh && !src.isStatic
  if (live) for (const id of list) store.books.delete(id)
  onStatus(`Loading ${list.filter((id) => !store.books.has(id)).length} order book(s)…`)
  await loadBooks(src, list, live, (d, n) => onStatus(`Loading order books ${d}/${n}…`))
  onStatus('Loading price history (market collector, 0 API points)…')
  try {
    await loadSeries(src, list)
  } catch (e) {
    console.warn('market series unavailable', e)
  }
  await loadInfos(src, [...list, ...gear.map((g) => g.id)])
  for (const cat of cats.values()) resetCostMemo(cat)

  const items: ItemsLike = { items: {} }
  for (const cat of cats.values()) Object.assign(items.items, cat.items)
  for (const [k, t] of tips)
    if (t?.found && k.startsWith('item:') && !items.items[t.id]) items.items[t.id] = { name: t.name ?? `#${t.id}` }
  for (const id of list) {
    const info = store.infos.get(id)
    if (info?.name && !items.items[id]) items.items[id] = { name: info.name, quality: info.quality ?? 1 }
  }
  onStatus('')
  return { chars, cats, cands, itemLevels, items }
}
