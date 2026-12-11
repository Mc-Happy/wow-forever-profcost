// A priced calculation of one profession range (the unit every view renders).
import type { Catalog } from '../api/types'
import type { Cost } from './costing'
import type { Resolved } from './materials'
import type { Ctx, Mode, Plan } from './types'

export interface Run {
  profId: number
  cat: Catalog
  plan: Plan
  res: Record<Mode, Resolved>
  ctx: Ctx
  cost?: Record<Mode, Cost>
  relevel?: boolean
}

export type PricedRun = Run & { cost: Record<Mode, Cost> }

/** Crafts in a run (main steps + intermediates). */
export const runCrafts = (rn: Run, m: Mode = 'typical'): number =>
  rn.res[m].steps.reduce((s, st) => s + st.n, 0) + [...rn.res[m].extraCrafts.values()].reduce((s, n) => s + n, 0)

/** Recipe items to buy (AH recipe items, plus unknown-price drops) for a run's shopping list. */
export function recipeBuys(rn: PricedRun, m: Mode) {
  return rn.cost[m].recipes
    .filter((x) => x.recipeItem && (x.how === 'AH (recipe item)' || (x.unknown && x.how === 'Drop')))
    .map((x) => ({
      id: x.recipeItem as number,
      n: 1,
      recipe: x.r,
      listed: x.how === 'AH (recipe item)' && !x.stale,
      cost: x.unknown ? 0 : x.cost,
      unknown: !!x.unknown,
      stale: !!x.stale,
    }))
}
