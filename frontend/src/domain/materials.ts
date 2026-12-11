// Material resolution: walk the plan in order keeping an inventory, so items crafted in earlier steps feed later steps.
import type { Catalog, Recipe } from '../api/types'
import { avgYield, makeUnitCost, vendorPrice } from './pricing'
import { chance, stepStats } from './recipes'
import type { Ctx, Mode, Plan, PlanStep } from './types'

/** Expected skill after `runs` crafts of r, starting from (fractional) expected skill s. */
export function walkSkill(r: Recipe, s: number, runs: number): number {
  const su = Math.max(1, r.skillUps || 1)
  for (let i = 0; i < runs; i += 1) {
    const p = chance(r, Math.floor(s))
    if (p <= 0) break
    s += p * su
  }
  return s
}

export interface MatUse {
  id: number
  qty: number
  fromInv: number
  ah: number
  vendor: number
  crafted: number
  craftRecipe: Recipe | null
  tool?: boolean
}

export interface PreCraft {
  recipe: Recipe
  runs: number
  from: number
  to: number
}

export interface ResolvedStep extends PlanStep {
  planned: PlanStep['crafts']
  n: number
  mats: MatUse[]
  pre: PreCraft[]
  skillStart: number
  skillPre: number
  reachedEarly: boolean
}

export interface Leftover {
  id: number
  qty: number
  kept?: boolean
}

export interface Resolved {
  steps: ResolvedStep[]
  ahBuy: Map<number, number>
  vendorBuy: Map<number, number>
  extraCrafts: Map<number, number>
  usedRecipes: Map<number, Recipe>
  leftovers: Leftover[]
}

interface Inventory {
  inv: Map<number, number>
  ahBuy: Map<number, number>
  vendorBuy: Map<number, number>
  extraCrafts: Map<number, number>
  usedRecipes: Map<number, Recipe>
  kept: Set<number>
  order: { recipe: Recipe; runs: number }[]
}

/**
 * Materials for a plan, with skill-ups from intermediate crafts counted: in each step the intermediates are crafted
 * first (children before parents), they raise the skill while they're not grey, and the main recipe is crafted only as
 * often as still needed to reach the step's target. Skill overshoot carries into the next steps.
 */
export function resolveMaterials(cat: Catalog, plan: Plan, mode: Mode, ctx: Ctx): Resolved {
  const unitCost = makeUnitCost(cat, ctx)
  const add = (m: Map<number, number>, id: number, q: number) => m.set(id, (m.get(id) ?? 0) + q)
  const fresh = (): Inventory => ({
    inv: new Map(),
    ahBuy: new Map(),
    vendorBuy: new Map(),
    extraCrafts: new Map(),
    usedRecipes: new Map(),
    kept: new Set(),
    order: [],
  })
  const clone = (c: Inventory): Inventory => ({
    inv: new Map(c.inv),
    ahBuy: new Map(c.ahBuy),
    vendorBuy: new Map(c.vendorBuy),
    extraCrafts: new Map(c.extraCrafts),
    usedRecipes: new Map(c.usedRecipes),
    kept: new Set(c.kept),
    order: [],
  })

  const consume = (C: Inventory, id: number, need: number, stack: Set<number>): MatUse => {
    const res: MatUse = { id, qty: need, fromInv: 0, ah: 0, vendor: 0, crafted: 0, craftRecipe: null }
    const have = C.inv.get(id) ?? 0
    const take = Math.min(have, need)
    if (take > 0) C.inv.set(id, have - take)
    res.fromInv = take
    const rem = need - take
    if (rem <= 1e-9) return res
    if (vendorPrice(cat, id) != null) {
      add(C.vendorBuy, id, rem)
      res.vendor = rem
      return res
    }
    const u = unitCost(id)
    if (u?.source === 'craft' && u.recipe && !stack.has(id)) {
      const r = u.recipe
      const y = avgYield(r)
      const runs = Math.ceil(rem / y - 1e-9)
      add(C.extraCrafts, r.id, runs)
      C.usedRecipes.set(r.id, r)
      const s2 = new Set(stack).add(id)
      for (const [rid, q] of r.reagents) consume(C, rid, runs * q, s2)
      C.order.push({ recipe: r, runs }) // post-order: what you'd craft first comes first
      add(C.inv, id, runs * y - rem)
      res.crafted = rem
      res.craftRecipe = r
      return res
    }
    add(C.ahBuy, id, rem)
    res.ah = rem
    return res
  }

  // dry run of one step with n main crafts, starting at skill `cur`
  const tryStep = (C: Inventory, r: Recipe, n: number, cur: number) => {
    const C2 = clone(C)
    const mats: MatUse[] = []
    for (const key of r.tools ?? []) {
      const items = cat.tools?.[key]?.items ?? []
      if (!items.length || items.some((i) => C2.kept.has(i) || (C2.inv.get(i) ?? 0) >= 1)) continue
      const res = consume(C2, items[0], 1, new Set())
      res.tool = true
      C2.kept.add(items[0])
      mats.push(res)
    }
    for (const [id, q] of r.reagents) mats.push(consume(C2, id, n * q, new Set()))
    let s = cur
    const pre: PreCraft[] = []
    for (const o of C2.order) {
      const a = s
      s = walkSkill(o.recipe, s, o.runs)
      pre.push({ recipe: o.recipe, runs: o.runs, from: a, to: s })
    }
    return { C2, mats, pre, skillPre: s, end: walkSkill(r, s, n) }
  }

  let C = fresh()
  let cur = plan.from
  const steps: ResolvedStep[] = plan.steps.map((st) => {
    const r = st.recipe
    C.usedRecipes.set(r.id, r)
    cur = Math.max(cur, st.from)
    const start = cur
    let nTyp: number
    if (cur >= st.to - 1e-9) nTyp = 0
    else {
      const maxN = Math.max(1, st.crafts.typical) * 3 + 10
      if (tryStep(C, r, maxN, cur).end < st.to - 1e-9)
        nTyp = st.crafts.typical // can't reach (grey etc.): keep the estimate
      else {
        let lo = 0
        let hi = maxN
        while (lo < hi) {
          const mid = (lo + hi) >> 1
          if (tryStep(C, r, mid, cur).end >= st.to - 1e-9) hi = mid
          else lo = mid + 1
        }
        nTyp = lo
      }
    }
    const typ = tryStep(C, r, nTyp, cur)
    // bad luck margin: the step's own safe/typical ratio over the part the main recipe still has to cover
    const ss = nTyp > 0 ? stepStats(r, Math.max(st.from, Math.floor(typ.skillPre)), st.to) : null
    const nSafe = nTyp > 0 && ss?.typical ? Math.max(nTyp, Math.ceil((nTyp * ss.safe) / ss.typical)) : nTyp
    const n = mode === 'safe' ? nSafe : nTyp
    const run = n === nTyp ? typ : tryStep(C, r, n, cur)
    C = run.C2
    C.order = []
    const out = r.creates?.[0]
    if (out && n > 0) {
      add(C.inv, out, n * avgYield(r))
      if (cat.toolItems.has(out)) C.kept.add(out)
    }
    cur = typ.end // expected skill carries on (overshoot included)
    return {
      ...st,
      crafts: { typical: nTyp, safe: nSafe },
      planned: st.crafts,
      n,
      mats: run.mats,
      pre: run.pre,
      skillStart: start,
      skillPre: run.skillPre,
      reachedEarly: nTyp === 0 && start >= st.to - 1e-9,
    }
  })

  const leftovers: Leftover[] = []
  for (const [id, q] of C.inv) {
    const whole = Math.floor(q + 1e-6)
    if (whole < 1) continue
    if (C.kept.has(id) || cat.toolItems.has(id)) {
      leftovers.push({ id, qty: whole, kept: true })
      continue
    }
    leftovers.push({ id, qty: whole })
  }
  return {
    steps,
    ahBuy: C.ahBuy,
    vendorBuy: C.vendorBuy,
    extraCrafts: C.extraCrafts,
    usedRecipes: C.usedRecipes,
    leftovers,
  }
}
