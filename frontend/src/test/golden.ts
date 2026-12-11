// Golden-test helpers: a StaticSource over fixtures/data/golden/site (written by the old Python build), the frozen
// clock of the fixtures, and the same result summaries tools/golden/frontend.mjs recorded from the old page.
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { StaticSource } from '../api/source'
import type { PricedRun } from '../domain/run'
import type { Ctx, Mode } from '../domain/types'
import type { Totals } from '../domain/costing'

export const REPO = resolve(__dirname, '../../..')
export const SITE = join(REPO, 'fixtures/data/golden/site')
export const GOLDEN = join(REPO, 'fixtures/data/golden/frontend')
export const hasFixtures = existsSync(join(SITE, 'manifest.json')) && existsSync(GOLDEN)
export const frozenMs = () =>
  JSON.parse(readFileSync(join(REPO, 'fixtures/data/input/meta.json'), 'utf8')).frozenNow * 1000

export function goldenSource(): StaticSource {
  const html = readFileSync(join(SITE, 'index.html'), 'utf8')
  const built = html.match(/name="static-build" content="([^"]+)"/)?.[1] ?? ''
  return new StaticSource(built, async (rel) => {
    const p = join(SITE, rel)
    return existsSync(p) ? readFileSync(p, 'utf8') : null
  })
}

export const golden = <T = unknown>(name: string): T => JSON.parse(readFileSync(join(GOLDEN, `${name}.json`), 'utf8'))

/** The form the old harness filled in (page defaults + scenario overrides). */
export function ctxFor(over: Partial<Ctx> = {}): Ctx {
  return {
    prof: 202,
    from: 1,
    to: 300,
    level: 60,
    faction: 'A',
    guide: 'cheapest',
    relevel: false,
    travel: false,
    window: 24,
    sellMode: 'ahFirst',
    timeValue: 0,
    overtime: 0,
    ...over,
  }
}

const totals = (t: Totals) => ({
  ah: t.ah,
  vendor: t.vendor,
  fixed: t.fixed,
  income: t.income,
  net: t.net,
  noPrice: t.noPrice,
  thin: t.thin,
  unknownRecipes: t.unknownRecipes,
})

/** Same shape as runSummary() in tools/golden/frontend.mjs. */
export function runSummary(rn: PricedRun) {
  const mode = (m: Mode) => ({
    totals: totals(rn.cost[m].totals),
    steps: rn.res[m].steps.map((s) => ({
      from: s.from,
      to: s.to,
      recipe: s.recipe.id,
      crafts: s.crafts[m],
      warnings: s.warnings,
      mats: s.mats.map((x) => [x.id, x.qty, x.crafted ?? 0, x.fromInv ?? 0]),
    })),
    extraCrafts: [...rn.res[m].extraCrafts].map(([id, n]) => [id, n]),
    leftovers: rn.cost[m].left.map((l) => [l.id, l.qty, l.total, !!l.kept]),
    recipes: rn.cost[m].recipes.map((x) => [x.r.id, x.how, x.cost, !!x.unknown]),
  })
  return {
    profId: rn.profId,
    plan: { name: rn.plan.name, from: rn.plan.from, to: rn.plan.to },
    warnings: rn.plan.warnings.map((w) => w.text),
    typical: mode('typical'),
    safe: mode('safe'),
  }
}

/** JSON round trip: drops undefined, turns -0 into 0 - what the recorded files went through. */
export const viaJson = <T>(v: T): T => JSON.parse(JSON.stringify(v))
