// Orchestration: load what a calculation needs, build and price the plans. No DOM - progress goes to `onStatus`.
import type { DataSource } from '../api/source'
import type { Catalog } from '../api/types'
import { ALCHEMY, RELEVEL_TO } from '../domain/constants'
import { costRun } from '../domain/costing'
import { buildLegacyRanking, LEGACY_PROFS, legacySegments, type Segment } from '../domain/legacy'
import { resolveMaterials } from '../domain/materials'
import { profName } from '../domain/names'
import { buildCheapestPlan, buildGuidePlan, optimizerReagentIds } from '../domain/plans'
import { bulk, sellValue } from '../domain/pricing'
import { levelCap, recipeAvailable } from '../domain/recipes'
import { runCrafts, type PricedRun, type Run } from '../domain/run'
import { store } from '../domain/store'
import type { Ctx, Mode, Plan } from '../domain/types'
import {
  guideSteps,
  loadBooks,
  loadCastTimes,
  loadHistory,
  loadInfos,
  loadMarketStatus,
  loadPrices,
  loadProfession,
  loadTracked,
} from './loaders'

export type Status = (msg: string) => void
const MODES: Mode[] = ['typical', 'safe']
const quiet: Status = () => {}

/**
 * Market-wide data for every sellable recipe output of a profession: history from the collector (0 API points;
 * items not collected yet are skipped), tracker stats (read only) and vendor prices.
 */
export async function loadMarket(src: DataSource, cat: Catalog, ctx: Ctx): Promise<number[]> {
  const outs = new Set<number>()
  for (const r of cat.recipes) {
    const out = r.creates?.[0]
    if (out && recipeAvailable(cat, r, ctx) && !cat.toolItems.has(out) && bulk(out)) outs.add(out)
  }
  const ids = [...outs]
  await loadInfos(src, ids)
  await loadCastTimes(
    src,
    cat.recipes.filter((r) => recipeAvailable(cat, r, ctx)).map((r) => r.id),
  ) // crafting time & gold/hour
  cat._castMedian = null
  if (ctx.sellMode !== 'vendor') {
    await loadHistory(src, ids, false, null, true)
    const notTracked = ids.filter((id) => !store.tracked.has(id))
    for (let i = 0; i < notTracked.length; i += 200) await loadTracked(src, notTracked.slice(i, i + 200), false)
  }
  const ready = ids.filter((id) => store.history.has(id) || store.tracked.has(id)).length
  store.marketCoverage = { profId: ctx.prof, ready, total: ids.length }
  await loadMarketStatus(src)
  return ids
}

/** guideSel: 'cheapest' (optimizer), 'official', or a guide id. */
export async function computeProfession(
  src: DataSource,
  profId: number,
  ctx: Ctx,
  guideSel: string,
  opts: { onStatus?: Status } = {},
): Promise<Run> {
  const say = opts.onStatus ?? quiet
  store.overtime = ctx.overtime ?? 0
  const { cat, guides } = await loadProfession(src, profId)
  let plan: Plan
  await loadMarket(src, cat, ctx)
  // the optimizer needs cast times for every candidate when your time has a value; otherwise only the plan's recipes
  if (guideSel === 'cheapest' && ctx.timeValue > 0)
    await loadCastTimes(
      src,
      cat.recipes.filter((r) => recipeAvailable(cat, r, ctx)).map((r) => r.id),
    )
  if (guideSel === 'cheapest') {
    // the optimizer prices materials by walking their order books for the quantities a plan needs
    await loadBooks(src, optimizerReagentIds(cat, ctx), false, (d, t) =>
      say(`Loading AH order books for the optimizer… ${d}/${t}`),
    )
    plan = buildCheapestPlan(cat, ctx)
  } else {
    const gid = guideSel === 'official' ? (guides.find((g) => g.official) ?? guides[0])?.id : Number(guideSel)
    if (!gid) throw new Error('No guide available for this profession.')
    plan = buildGuidePlan(cat, await guideSteps(src, profId, gid), ctx)
  }
  const res = { typical: resolveMaterials(cat, plan, 'typical', ctx), safe: resolveMaterials(cat, plan, 'safe', ctx) }
  await loadCastTimes(
    src,
    MODES.flatMap((m) => [...res[m].steps.map((st) => st.recipe.id), ...res[m].extraCrafts.keys()]),
  )
  cat._castMedian = null
  return { profId, cat, plan, res, ctx }
}

/** Fetch order books + item infos needed by the runs (both modes) and cost them. */
export async function priceRuns(
  src: DataSource,
  runs: Run[],
  refresh = false,
  opts: { onStatus?: Status; track?: boolean; fetchMissing?: boolean } = {},
): Promise<PricedRun[]> {
  const say = opts.onStatus ?? quiet
  const buyIds = new Set<number>()
  const infoIds = new Set<number>()
  for (const rn of runs)
    for (const m of MODES) {
      const r = rn.res[m]
      r.ahBuy.forEach((_, id) => buyIds.add(id))
      r.leftovers.forEach((l) => infoIds.add(l.id))
      r.usedRecipes.forEach((rc) => {
        if (rc.recipeItem) infoIds.add(rc.recipeItem)
      })
      r.ahBuy.forEach((_, id) => {
        if (!rn.cat.items?.[id]?.name) infoIds.add(id)
      })
    }
  await loadBooks(src, [...buyIds], refresh, (d, t) => say(`Loading AH order books… ${d}/${t}`))
  say('Loading item sell prices…')
  await loadInfos(src, [...infoIds])
  // sales history only where selling on the AH could beat the vendor
  const histIds = new Set<number>()
  for (const rn of runs)
    for (const m of MODES) {
      if (rn.ctx.sellMode === 'vendor') continue // turnover not needed: everything goes to the vendor
      for (const l of rn.res[m].leftovers) {
        if (l.kept) continue
        const sv = sellValue(rn.cat, l.id)
        if (sv.hasAh && sv.ah > sv.vendor) histIds.add(l.id)
      }
    }
  await loadHistory(src, [...histIds], refresh, (d, t) => say(`Loading sales history… ${d}/${t}`))
  await loadTracked(src, [...histIds], opts.track !== false && !src.isStatic)
  // price history of everything bought on the AH (risk & timing): collector data first (0 points), then - for the
  // main calculation only - a normal fetch for materials the collector doesn't have yet
  const matIds = [...new Set(runs.flatMap((rn) => MODES.flatMap((m) => [...rn.res[m].ahBuy.keys()])))]
  await loadHistory(
    src,
    matIds.filter((id) => !store.rawHist.has(id)),
    false,
    null,
    true,
  )
  if (opts.fetchMissing) {
    const miss = matIds.filter((id) => !store.rawHist.has(id)).slice(0, 40)
    if (miss.length) await loadHistory(src, miss, false, (d, t) => say(`Loading price history… ${d}/${t}`))
  }
  for (const rn of runs) {
    store.overtime = rn.ctx.overtime ?? 0
    rn.cost = {
      typical: costRun(rn.cat, rn.plan, rn.res.typical, rn.ctx),
      safe: costRun(rn.cat, rn.plan, rn.res.safe, rn.ctx),
    }
  }
  return runs as PricedRun[]
}

/** The Estimator: the selected profession (+ optional Alchemy re-level), priced. */
export async function runEstimate(
  src: DataSource,
  ctx: Ctx,
  opts: { refresh?: boolean; onStatus?: Status } = {},
): Promise<PricedRun[]> {
  const say = opts.onStatus ?? quiet
  const refresh = !!opts.refresh && !src.isStatic
  say('Loading Wowhead guide data…')
  await loadProfession(src, ctx.prof)
  if (ctx.relevel) await loadProfession(src, ALCHEMY)
  say('Loading AH price snapshot…')
  await loadPrices(src, refresh)
  const runs = [await computeProfession(src, ctx.prof, ctx, ctx.guide, { onStatus: say })]
  if (ctx.relevel) {
    const rctx: Ctx = { ...ctx, prof: ALCHEMY, from: 1, to: RELEVEL_TO }
    const rn = await computeProfession(src, ALCHEMY, rctx, ctx.guide === 'cheapest' ? 'cheapest' : 'official', {
      onStatus: say,
    })
    rn.relevel = true
    runs.push(rn)
  }
  return priceRuns(src, runs, refresh, { onStatus: say, fetchMissing: true })
}

// ---------------------------------------------------------------- other plans for comparison
export interface PlanOption {
  sel: string
  label: string
  kind: 'cheapest' | 'official' | 'community'
  owner?: string
}

export function planOptions(profId: number): PlanOption[] {
  const guides = store.guides.get(profId) ?? []
  const official = guides.find((g) => g.official) ?? guides[0]
  const opts: PlanOption[] = [{ sel: 'cheapest', label: 'Cheapest (AH-optimized)', kind: 'cheapest' }]
  for (const g of guides) {
    opts.push({
      sel: g === official ? 'official' : String(g.id),
      label: g === official ? `Wowhead official – ${g.name}` : `${g.name} – by ${g.owner ?? 'community'}`,
      kind: g === official ? 'official' : 'community',
      owner: g.owner,
    })
  }
  return opts
}

export const normSel = (profId: number, sel: string): string => {
  const official = (store.guides.get(profId) ?? []).find((g) => g.official)
  return official && sel === String(official.id) ? 'official' : sel
}

export type Alternative = PlanOption & { rn?: PricedRun; error?: string }

/** Price the plans the user did not pick (same inputs), for the comparison table. */
export async function computeAlternatives(src: DataSource, main: PricedRun): Promise<Alternative[]> {
  const ctx = main.ctx
  const cur = normSel(main.profId, ctx.guide)
  const list: Alternative[] = planOptions(main.profId)
    .filter((o) => o.sel !== cur)
    .map((o) => ({ ...o }))
  const ok: Run[] = []
  for (const a of list) {
    try {
      const rn = await computeProfession(src, main.profId, ctx, a.sel)
      a.rn = rn as PricedRun
      ok.push(rn)
    } catch (e) {
      a.error = (e as Error).message
    }
  }
  try {
    await priceRuns(src, ok, false, { track: false })
  } catch (e) {
    for (const a of list) if (a.rn && !a.rn.cost) a.error = (e as Error).message
  }
  return list
}

// ---------------------------------------------------------------- legacy point planner
export interface LegacyResult {
  entries: Segment[]
  locked: Segment[]
  relevel: PricedRun | null
  timeValue: number
  form: Ctx
  cap: number
}

/** Rank the not-yet-earned profession milestones by cost per legacy point. timeValue: copper per hour of crafting. */
export async function planLegacy(
  src: DataSource,
  form: Ctx,
  earned: Record<number, number[]>,
  opts: { refresh?: boolean; onStatus?: Status } = {},
): Promise<LegacyResult> {
  const say = opts.onStatus ?? quiet
  const refresh = !!opts.refresh && !src.isStatic
  const timeValue = Math.max(0, Number(form.timeValue) || 0) * 10000
  const planSel = form.guide === 'cheapest' ? 'cheapest' : 'official'
  const cap = levelCap(form.level)
  say('Loading Wowhead guide data for all crafting professions…')
  await Promise.all(LEGACY_PROFS.map((p) => loadProfession(src, p)))
  say('Loading AH price snapshot…')
  await loadPrices(src, refresh)
  const stubs = LEGACY_PROFS.flatMap((p) => legacySegments(p, earned[p]))
  const segs: (Segment & { run: Run })[] = []
  const runs: Run[] = []
  for (const sg of stubs) {
    const locked = sg.to > cap
    const ctx: Ctx = { ...form, prof: sg.profId, from: sg.from, to: sg.to, level: locked ? 60 : form.level }
    say(`Planning ${profName(sg.profId)} ${sg.from}→${sg.to}…`)
    const rn = await computeProfession(src, sg.profId, ctx, planSel)
    runs.push(rn)
    segs.push({ ...(sg as Segment), locked, run: rn })
  }
  let relevel: Run | null = null
  if (stubs.some((s) => s.needsSwap)) {
    const ctx: Ctx = { ...form, prof: ALCHEMY, from: 1, to: RELEVEL_TO }
    relevel = await computeProfession(src, ALCHEMY, ctx, planSel)
    relevel.relevel = true
    runs.push(relevel)
  }
  await priceRuns(src, runs, refresh)
  for (const sg of segs) {
    const c = (sg.run as PricedRun).cost
    sg.net = c.typical.totals.net
    sg.netSafe = c.safe.totals.net
    sg.spend = c.typical.totals.spend
    sg.income = c.typical.totals.income
    sg.optimisticIncome = c.typical.totals.optimisticIncome
    sg.crafts = runCrafts(sg.run)
    sg.craftsSafe = runCrafts(sg.run, 'safe')
    sg.timeSec = c.typical.totals.timeSec
    sg.timeKnown = c.typical.totals.timeKnown
    sg.rankCost = sg.net + (timeValue * sg.timeSec) / 3600
    sg.runs = [sg.run]
    sg.warnings = sg.run.plan.warnings.filter((w) => !/caps this profession/.test(w.text))
    if (sg.run.plan.to < sg.to) sg.incomplete = true
  }
  return { ...buildLegacyRanking(segs), relevel: relevel as PricedRun | null, timeValue, form, cap }
}
