// "Proven sellers": recipes available in a run's skill range whose products sell steadily at a profit.
import { avgYield, makeUnitCost, sellValue } from './pricing'
import { learnInfo, learnSkill, needsTrip, recipeAvailable } from './recipes'
import type { Run } from './run'
import { castOf } from './time'
import { sellThrough } from './turnover'

export const PROVEN_MIN_SOLD_PER_DAY = 1

export function provenSellers(rn: Run) {
  const cat = rn.cat
  const ctx = rn.ctx
  const unitCost = makeUnitCost(cat, ctx)
  const inPlan = new Set(rn.res.typical.steps.map((st) => st.recipe.id))
  const rows = []
  for (const r of cat.recipes) {
    const out = r.creates?.[0]
    if (!out || cat.toolItems.has(out) || !recipeAvailable(cat, r, ctx) || r.cooldown > 0 || r.event) continue
    const li = learnInfo(cat, r, ctx.faction, ctx.travel === true)
    if (li.unknown || needsTrip(li, ctx)) continue
    const ls = learnSkill(r).skill
    if (ls > rn.plan.to || (r.colors?.[3] ?? 0) <= rn.plan.from) continue // learnable within the range, not grey at its start
    const sv = sellValue(cat, out)
    if (!(sv.ah > 0)) continue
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
    const yld = avgYield(r)
    const profit = yld * sv.ah - mat
    if (profit <= 0) continue
    const t = sellThrough(out, Math.max(1, Math.round(5 * yld)), 24)
    if (t.noData || !(t.D >= PROVEN_MIN_SOLD_PER_DAY)) continue
    const cast = castOf(cat, r)
    rows.push({
      r,
      out,
      ls,
      mat,
      ah: sv.ah * yld,
      profit,
      t,
      li,
      cast,
      perHour: cast.sec > 0 ? (profit * 3600) / cast.sec : null,
      score: profit * Math.min(t.D, 10),
      inPlan: inPlan.has(r.id),
    })
  }
  rows.sort((a, b) => b.score - a.score)
  return rows
}
export type ProvenRow = ReturnType<typeof provenSellers>[number]
