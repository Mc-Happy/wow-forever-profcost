// Crafting time: cast time per recipe (Wowhead tooltip, cached by the backend) and the time a run takes.
import type { Catalog, Recipe } from '../api/types'
import { DEFAULT_CAST_SEC } from './constants'
import { medianOf } from './stats'
import { store } from './store'

/** Cast time of a recipe; unknown -> median of the known ones of this profession (marked as estimated). */
export function castOf(cat: Catalog, r: Recipe): { sec: number; known: boolean } {
  const v = store.cast.get(r.id)
  if (v != null) return { sec: v, known: true }
  if (!cat._castMedian) {
    const known = cat.recipes.map((x) => store.cast.get(x.id)).filter((x): x is number => x != null && x > 0)
    cat._castMedian = known.length >= 5 ? medianOf(known) : null
  }
  return { sec: cat._castMedian ?? DEFAULT_CAST_SEC, known: false }
}

export function runTime(
  cat: Catalog,
  res: { steps: { recipe: Recipe; n: number }[]; extraCrafts: Map<number, number> },
) {
  let sec = 0
  let knownSec = 0
  const add = (r: Recipe, n: number) => {
    const c = castOf(cat, r)
    sec += n * c.sec
    if (c.known) knownSec += n * c.sec
  }
  for (const st of res.steps) add(st.recipe, st.n)
  for (const [id, n] of res.extraCrafts) {
    const rc = cat.byId.get(id)
    if (rc) add(rc, n)
  }
  return { sec, known: sec > 0 ? knownSec / sec : 1 }
}
