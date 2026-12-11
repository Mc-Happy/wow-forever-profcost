// Plan builders: follow a Wowhead guide, or search the cheapest recipe for every skill point (dynamic programming).
import type { Catalog, Guide, Recipe } from '../api/types'
import { cutOf } from './houses'
import {
  CRAFT_TIME_COPPER,
  OPT_NET_FLOOR,
  OPT_RESALE_WEIGHT,
  OPT_START_QTY,
  RANKS,
  UNKNOWN_SALES_WEIGHT,
} from './constants'
import { avgYield, bulk, makeUnitCost, sellValue, vendorPrice } from './pricing'
import { chance, learnInfo, learnSkill, levelCap, needsTrip, recipeAvailable, sideOk, stepStats } from './recipes'
import { store } from './store'
import { castOf } from './time'
import { ahPriceFor, sellThrough } from './turnover'
import type { Ctx, Plan, PlanStep, Warning } from './types'

export function rangeFor(ctx: Pick<Ctx, 'from' | 'to' | 'level'>): { from: number; to: number; warnings: Warning[] } {
  const cap = levelCap(ctx.level)
  const warnings: Warning[] = []
  let to = ctx.to
  if (to > cap) {
    const nextRank = RANKS.find((rk) => rk.cap > cap)
    warnings.push({
      level: 'bad',
      text: `Character level ${ctx.level} caps this profession at ${cap} (${nextRank?.name} requires level ${nextRank?.level}). Plan stops at ${cap}.`,
    })
    to = cap
  }
  return { from: ctx.from, to, warnings }
}

export function buildGuidePlan(cat: Catalog, guide: Guide, ctx: Ctx): Plan {
  const { from, to, warnings } = rangeFor(ctx)
  const steps: PlanStep[] = []
  let cur = from
  const sorted = [...(guide.steps ?? [])].sort((a, b) => a.from - b.from)
  for (const s of sorted) {
    const lo = Math.max(s.from, cur)
    const hi = Math.min(s.to, to)
    if (lo >= hi) continue
    if (lo > cur) warnings.push({ level: 'warn', text: `Guide has no step for skill ${cur}–${lo}.` })
    const r = cat.byId.get(s.recipe)
    if (!r) {
      warnings.push({
        level: 'warn',
        text: `Step ${lo}–${hi}: ${s.text ? 'text-only step' : `recipe ${s.recipe} not in catalog`}${s.note ? ` (“${s.note}”)` : ''} – not costed.`,
      })
      cur = hi
      continue
    }
    const st = stepStats(r, lo, hi)
    const stepWarn = [...st.issues]
    if (!sideOk(cat, r, ctx.faction)) stepWarn.push('recipe vendor is other faction')
    steps.push({
      recipe: r,
      from: lo,
      to: hi,
      crafts: { typical: st.typical, safe: st.safe },
      mean: st.mean,
      note: s.note,
      warnings: stepWarn,
    })
    cur = hi
  }
  if (cur < to) warnings.push({ level: 'warn', text: `Guide ends at ${cur}; nothing planned for ${cur}–${to}.` })
  return { name: guide.name, kind: 'guide', from, to, steps, warnings }
}

/**
 * Expected income per crafted unit when `units` of an item are made, under the selected selling mode – the same rule
 * that values leftovers. Without sales data the AH price only counts at a quarter (it may never sell).
 */
export function resalePerUnit(cat: Catalog, id: number | undefined, units: number, ctx: Ctx): number {
  if (!id || cat.toolItems.has(id)) return 0
  const sv = sellValue(cat, id)
  if (ctx.sellMode === 'vendor' || !(sv.ah > sv.vendor)) return sv.vendor
  const t = sellThrough(id, Math.max(1, units), ctx.window ?? 24)
  if (t.noData && !store.history.has(id)) {
    const b = bulk(id)
    const conservative = b ? Math.min(b.price, b.median ?? b.price) * (1 - cutOf()) : 0
    return Math.max(sv.vendor, conservative * UNKNOWN_SALES_WEIGHT)
  }
  if (t.noData) return sv.vendor
  const p = Math.max(sv.vendor, ahPriceFor(id, sv, t))
  return (t.sold * p + (units - t.sold) * sv.vendor) / Math.max(1, units)
}

/** AH-bought reagents the optimizer may price (their order books are loaded before planning). */
export function optimizerReagentIds(cat: Catalog, ctx: Ctx): number[] {
  const ids = new Set<number>()
  for (const r of cat.recipes) {
    if (!recipeAvailable(cat, r, ctx)) continue
    for (const [id] of r.reagents) if (vendorPrice(cat, id) == null && bulk(id)) ids.add(id)
  }
  return [...ids]
}

interface Cand {
  r: Recipe
  mat: number
  out: number | undefined
  yld: number
  learn: number
  learnAt: number
  timeCost: number
  /** intermediates crafted per craft of r: [recipe, runs] */
  subs: [Recipe, number][]
  /** AH materials bought per craft of r */
  ahPer: Map<number, number>
  net?: number
}
type Back = { s: number; r: Recipe; c: Cand } | null

export function buildCheapestPlan(cat: Catalog, ctx: Ctx): Plan {
  const { from, to, warnings } = rangeFor(ctx)
  // Candidate recipes priced with AH materials walked for `needs` units each (OPT_START_QTY when unknown).
  const priceCands = (needs: Map<number, number>): Cand[] => {
    const unitCost = makeUnitCost(cat, ctx, (id) => needs.get(id) ?? OPT_START_QTY)
    const cands: Cand[] = []
    for (const r of cat.recipes) {
      if (!recipeAvailable(cat, r, ctx) || r.cooldown > 0) continue
      const li = learnInfo(cat, r, ctx.faction, ctx.travel === true)
      if (li.unknown) continue // drop / quest only recipes are not plannable automatically
      if (needsTrip(li, ctx)) continue // vendor trips not allowed
      if (r.event) continue
      let mat = 0
      let ok = true
      for (const [id, q] of r.reagents) {
        const u = unitCost(id)
        if (!u) {
          ok = false
          break
        }
        mat += u.price * q
      }
      if (!ok) continue
      const subs: [Recipe, number][] = []
      const addSubs = (id: number, qty: number, stack: Set<number>) => {
        const u = unitCost(id)
        if (u?.source !== 'craft' || !u.recipe || stack.has(id)) return
        const runs = qty / avgYield(u.recipe)
        subs.push([u.recipe, runs])
        for (const [rid, q] of u.recipe.reagents) addSubs(rid, runs * q, new Set(stack).add(id))
      }
      for (const [id, q] of r.reagents) addSubs(id, q, new Set())
      const ahPer = new Map<number, number>()
      const addAh = (id: number, qty: number, stack: Set<number>) => {
        const u = unitCost(id)
        if (!u || stack.has(id)) return
        if (u.source === 'ah') ahPer.set(id, (ahPer.get(id) ?? 0) + qty)
        else if (u.source === 'craft' && u.recipe)
          for (const [rid, q] of u.recipe.reagents) addAh(rid, (qty / avgYield(u.recipe)) * q, new Set(stack).add(id))
      }
      for (const [id, q] of r.reagents) addAh(id, q, new Set())
      // your time: gold/hour × cast time incl. intermediates (1 c tie-breaker when time is free)
      const castSec = castOf(cat, r).sec + subs.reduce((t, [ir, runs]) => t + runs * castOf(cat, ir).sec, 0)
      const timeCost = ctx.timeValue > 0 ? (ctx.timeValue * 10000 * castSec) / 3600 : CRAFT_TIME_COPPER
      cands.push({
        r,
        mat,
        out: r.creates?.[0],
        yld: avgYield(r),
        learn: li.cost,
        learnAt: learnSkill(r).skill,
        timeCost,
        subs,
        ahPer,
      })
    }
    return cands
  }
  // Net cost per craft depends on how much of the output would sell, which depends on how many we craft.
  const netFor = (c: Cand, crafts: number) => {
    const units = Math.max(1, crafts) * c.yld
    const resale = OPT_RESALE_WEIGHT * resalePerUnit(cat, c.out, units, ctx) * c.yld
    return Math.max(c.mat * OPT_NET_FLOOR, c.mat - resale) + c.timeCost
  }
  const runDP = (cands: Cand[]) => {
    const N = to + 1
    const dp = new Array<number>(N).fill(Infinity)
    const back = new Array<Back>(N).fill(null)
    dp[from] = 0
    for (let s = from; s < to; s += 1) {
      if (!isFinite(dp[s])) continue
      for (const c of cands) {
        const r = c.r
        if (s < c.learnAt) continue
        let acc = c.learn
        const su = Math.max(1, r.skillUps || 1)
        for (let e = s; e < to; e += 1) {
          const p = chance(r, e)
          if (p <= 0) break
          // intermediates crafted for this recipe give skill-ups too while they aren't grey
          let gain = p * su
          for (const [ir, runs] of c.subs) gain += runs * chance(ir, e) * Math.max(1, ir.skillUps || 1)
          acc += (c.net as number) / gain
          const v = dp[s] + acc
          if (v < dp[e + 1]) {
            dp[e + 1] = v
            back[e + 1] = { s, r, c }
          }
        }
      }
    }
    return { dp, back }
  }
  const craftsOf = (back: Back[], end: number) => {
    const m = new Map<number, number>()
    for (let s = end; s > from && back[s];) {
      const b = back[s] as NonNullable<Back>
      m.set(b.r.id, (m.get(b.r.id) ?? 0) + stepStats(b.r, b.s, s).typical)
      s = b.s
    }
    return m
  }
  const endOf = (dp: number[]) => {
    if (isFinite(dp[to])) return to
    for (let s = to; s > from; s -= 1) if (isFinite(dp[s])) return s
    return from
  }
  const needsOf = (m: Map<number, number>, byId: Map<number, Cand>) => {
    const needs = new Map<number, number>()
    for (const [rid, n] of m)
      for (const [id, q] of byId.get(rid)?.ahPer ?? []) needs.set(id, (needs.get(id) ?? 0) + q * n)
    return needs
  }
  // Real cost of a plan: materials priced at the plan's own totals (walked books), resale at its own craft counts.
  const evalPlan = (back: Back[], end: number, byId: Map<number, Cand>) => {
    const m = craftsOf(back, end)
    const needs = needsOf(m, byId)
    const own = new Map(priceCands(needs).map((c) => [c.r.id, c]))
    let cost = 0
    for (const [rid, n] of m) {
      const c = (own.get(rid) ?? byId.get(rid)) as Cand
      cost += c.learn + n * netFor(c, n)
    }
    return { m, needs, cost }
  }
  // Each pass prices materials at the previous plan's quantities and resale at its craft counts; every plan is judged
  // at its own real cost and the cheapest one is kept (the passes can't oscillate into a worse plan).
  let needs = new Map<number, number>()
  let crafts = new Map<number, number>()
  let best: { dp: number[]; back: Back[]; end: number; cost: number } | null = null
  const seen = new Set<string>()
  for (let pass = 0; pass < 6; pass += 1) {
    const cands = priceCands(needs)
    const byId = new Map(cands.map((c) => [c.r.id, c]))
    for (const c of cands) c.net = netFor(c, crafts.get(c.r.id) ?? 10)
    const { dp, back } = runDP(cands)
    const end = endOf(dp)
    const ev = evalPlan(back, end, byId)
    if (!best || end > best.end || (end === best.end && ev.cost < best.cost)) best = { dp, back, end, cost: ev.cost }
    const key = [...ev.m]
      .sort((a, b) => a[0] - b[0])
      .map(([id, n]) => `${id}:${n}`)
      .join(',')
    if (seen.has(key)) break // same plan again: converged (or cycling)
    seen.add(key)
    needs = ev.needs
    crafts = ev.m
  }
  const { dp, back } = best as NonNullable<typeof best>
  let end = to
  if (!isFinite(dp[to])) {
    end = from
    for (let s = to; s > from; s -= 1)
      if (isFinite(dp[s])) {
        end = s
        break
      }
    warnings.push({ level: 'bad', text: `No priced, learnable recipe found beyond skill ${end}. Plan stops there.` })
  }
  const segs: { r: Recipe; from: number; to: number }[] = []
  for (let s = end; s > from && back[s];) {
    const b = back[s] as NonNullable<Back>
    segs.unshift({ r: b.r, from: b.s, to: s })
    s = b.s
  }
  const merged: { r: Recipe; from: number; to: number }[] = []
  for (const sg of segs) {
    const last = merged[merged.length - 1]
    if (last && last.r.id === sg.r.id && last.to === sg.from) last.to = sg.to
    else merged.push({ ...sg })
  }
  const steps: PlanStep[] = merged.map((sg) => {
    const st = stepStats(sg.r, sg.from, sg.to)
    return {
      recipe: sg.r,
      from: sg.from,
      to: sg.to,
      crafts: { typical: st.typical, safe: st.safe },
      mean: st.mean,
      note: '',
      warnings: st.issues,
    }
  })
  return { name: 'Cheapest (AH-optimized)', kind: 'cheapest', from, to: end, steps, warnings }
}
