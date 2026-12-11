// Data loading for the Sell-through, Alchemy, Merchant favor and Transmutes tabs.
import type { DataSource } from '../api/source'
import type { Catalog, MarketIds } from '../api/types'
import { ALCH_SUBCLASS, mergeCatalogs, potionTier, type AlchEntry } from '../domain/alchemy'
import { ALCHEMY, FIRST_AID } from '../domain/constants'
import { favorIds } from '../domain/favor'
import { marketGroup, type MarketGroup } from '../domain/sellers'
import { profName } from '../domain/names'
import { turnoverStats } from '../domain/turnover'
import { avgYield, bulk, vendorPrice } from '../domain/pricing'
import { recipeAvailable } from '../domain/recipes'
import { store } from '../domain/store'
import { smeltOreIds } from '../domain/smelting'
import { STONE_TOOL, transmuteIds, transmuteList, type TEntry } from '../domain/transmute'
import type { Ctx } from '../domain/types'
import { loadMarket, type Status } from './estimate'
import {
  loadBooks,
  loadCompare,
  loadHistory,
  loadInfos,
  loadPrices,
  loadProfession,
  loadSeries,
  loadTracked,
} from './loaders'

const quiet: Status = () => {}

export interface MarketData {
  cat: Catalog
  ctx: Ctx
  group: MarketGroup
}

/** One profession's catalog, products' sales data and the collector's price series (golden-tested load order). */
export async function loadMarketData(
  src: DataSource,
  form: Ctx,
  profId: number,
  onStatus: Status = quiet,
): Promise<MarketData> {
  onStatus(`Loading ${profName(profId)} market data…`)
  await loadPrices(src, false)
  const { cat } = await loadProfession(src, profId)
  const ctx: Ctx = { ...form, prof: profId, from: 1, to: 300, sellMode: 'ahFirst', window: 24 }
  store.overtime = ctx.overtime ?? 0
  await loadMarket(src, cat, ctx)
  let ids: MarketIds | null = null
  try {
    ids = await src.getJSON<MarketIds>('/market/ids')
  } catch {
    /* backend without market collector */
  }
  const group = marketGroup(cat, ids)
  await loadSeries(src, [...group.crafted, ...group.materials])
  return { cat, ctx, group }
}

export interface SellersData {
  /** all chosen professions' catalogs merged */
  cat: Catalog
  groups: { prof: number; group: MarketGroup }[]
}

/** Sell-through tab: market data of each profession, plus sales stats for the materials (products have them). */
export async function loadSellersTab(
  src: DataSource,
  form: Ctx,
  profs: number[],
  onStatus: Status = quiet,
): Promise<SellersData> {
  const cats: Catalog[] = []
  const groups: SellersData['groups'] = []
  for (const p of profs) {
    const d = await loadMarketData(src, form, p, onStatus)
    cats.push(d.cat)
    groups.push({ prof: p, group: d.group })
  }
  const mats = [...new Set(groups.flatMap((g) => g.group.materials))]
  onStatus('Loading sales data for materials…')
  const notTracked = mats.filter((id) => !store.tracked.has(id))
  for (let i = 0; i < notTracked.length; i += 200) await loadTracked(src, notTracked.slice(i, i + 200), false)
  for (const id of mats) {
    const h = store.rawHist.get(id)?.hourly
    if (!store.history.has(id) && h?.length) store.history.set(id, turnoverStats(h))
  }
  await loadInfos(
    src,
    mats.filter((id) => !store.infos.has(id)),
  )
  // the other houses the faction can use: "Better at" column and the Cross-house view (0 API points)
  const all = [...new Set(groups.flatMap((g) => [...g.group.crafted, ...g.group.materials]))]
  if (all.length) {
    onStatus('Loading the other auction houses…')
    await loadCompare(src, all)
  }
  return { cat: cats.length === 1 ? cats[0] : mergeCatalogs(cats), groups }
}

export interface AlchemyData {
  cat: Catalog
  list: AlchEntry[]
  /** true when the backend's item infos lack item levels / icons (very old proxy) */
  oldProxy: boolean
  /** ingredient -> potions using it (per craft) */
  usedIn: Map<number, { x: AlchEntry; q: number }[]>
  potionByOut: Map<number, AlchEntry>
}

export async function loadAlchemy(src: DataSource, form: Ctx, onStatus: Status = quiet): Promise<AlchemyData> {
  onStatus('Loading Alchemy and First Aid recipes…')
  await loadPrices(src, false)
  const [{ cat: alc }, { cat: fa }] = await Promise.all([loadProfession(src, ALCHEMY), loadProfession(src, FIRST_AID)])
  const cat = mergeCatalogs([alc, fa])
  const profOf = new Map<number, number>()
  for (const [c, p] of [
    [alc, ALCHEMY],
    [fa, FIRST_AID],
  ] as const)
    for (const r of c.recipes) profOf.set(r.id, p)
  const recs = cat.recipes.filter((r) => r.creates?.[0] && recipeAvailable(cat, r, form) && !r.event)
  const outs = [...new Set(recs.map((r) => (r.creates as [number])[0]))]
  onStatus(`Loading item details for ${outs.length} Alchemy and First Aid products…`)
  await loadInfos(src, outs)
  const infos = outs.map((id) => store.infos.get(id)).filter(Boolean)
  const oldProxy = infos.length > 0 && infos.every((i) => !('subclass' in (i as object)))
  const list: AlchEntry[] = recs
    .map((r) => ({
      r,
      out: (r.creates as [number])[0],
      info: store.infos.get((r.creates as [number])[0]),
      yld: avgYield(r),
      prof: profOf.get(r.id) as number,
    }))
    .filter((x): x is Omit<AlchEntry, 'tier'> => !!x.info?.name && !!ALCH_SUBCLASS[x.info.subclass as number])
    .map((x) => ({ ...x, tier: potionTier(x.info.name) }))
  // names in "Recipe from" + ingredient icons
  const extra = [...new Set(list.flatMap((x) => [x.r.recipeItem, ...x.r.reagents.map(([id]) => id)]))].filter(
    (id): id is number => !!id && !store.infos.has(id),
  )
  if (extra.length) {
    onStatus(`Loading ${extra.length} ingredient and recipe item details…`)
    await loadInfos(src, extra)
  }
  const ids = new Set<number>()
  for (const x of list) {
    ids.add(x.out)
    for (const [id] of x.r.reagents) if (vendorPrice(cat, id) == null) ids.add(id)
  }
  onStatus('Loading price history (market collector, 0 API points)…')
  try {
    await loadSeries(src, [...ids])
  } catch (e) {
    console.warn('market series unavailable', e)
  }
  const usedIn = new Map<number, { x: AlchEntry; q: number }[]>()
  for (const x of list)
    for (const [id, q] of x.r.reagents) {
      if (!usedIn.has(id)) usedIn.set(id, [])
      usedIn.get(id)!.push({ x, q })
    }
  return { cat, list, oldProxy, usedIn, potionByOut: new Map(list.map((x) => [x.out, x])) }
}

/** Crate and fill order books, their price history and item infos. */
export async function loadFavor(src: DataSource, refresh = false, onStatus: Status = quiet): Promise<void> {
  const ids = favorIds()
  const live = refresh && !src.isStatic
  await loadPrices(src, false)
  if (live) for (const id of ids) store.books.delete(id)
  onStatus(`Loading ${ids.filter((id) => !store.books.has(id)).length} order book(s) for crates and fills…`)
  await loadBooks(src, ids, live, (d, n) => onStatus(`Loading order books ${d}/${n}…`))
  onStatus('Loading price history (market collector, 0 API points)…')
  try {
    await loadSeries(src, ids)
  } catch (e) {
    console.warn('market series unavailable', e)
  }
  await loadInfos(
    src,
    ids.filter((id) => !store.infos.has(id)),
  )
}

export interface TransmuteData {
  cat: Catalog
  list: TEntry[]
}

/**
 * Alchemy catalog, the transmutes, and for their reagents, outputs, the ores they smelt from and the Philosopher's
 * Stone (+ its reagents): item
 * infos, order books, price history (collector, 0 points) and sales history of the outputs (local only).
 */
export async function loadTransmute(
  src: DataSource,
  refresh = false,
  onStatus: Status = quiet,
): Promise<TransmuteData> {
  onStatus('Loading Alchemy transmutes…')
  await loadPrices(src, false)
  const { cat } = await loadProfession(src, ALCHEMY)
  const list = transmuteList(cat)
  const stoneId = cat.tools?.[STONE_TOOL]?.items?.[0]
  const stoneRecipe = stoneId ? cat.recipes.find((r) => r.creates?.[0] === stoneId) : undefined
  const ids = [
    ...new Set([
      ...transmuteIds(list),
      ...(stoneId ? [stoneId] : []),
      ...(stoneRecipe?.reagents.map(([id]) => id) ?? []),
      ...smeltOreIds(), // a miner may buy ore instead of bars
    ]),
  ]
  await loadInfos(src, [...ids, ...list.map((e) => e.r.recipeItem).filter((id): id is number => !!id)])
  const bookIds = ids.filter((id) => vendorPrice(cat, id) == null && !!bulk(id))
  const live = refresh && !src.isStatic
  if (live) for (const id of bookIds) store.books.delete(id)
  await loadBooks(src, bookIds, live, (d, n) => onStatus(`Loading order books ${d}/${n}…`))
  onStatus('Loading price and sales history (market collector, 0 API points)…')
  try {
    await loadSeries(src, ids)
  } catch (e) {
    console.warn('market series unavailable', e)
  }
  const outs = [...new Set(list.map((e) => e.out))]
  await loadHistory(src, outs, false, null, true)
  await loadTracked(
    src,
    outs.filter((id) => !store.tracked.has(id)),
    false,
  )
  return { cat, list }
}
