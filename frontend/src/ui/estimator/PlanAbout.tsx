// "About this plan": what the selected plan is, flaws found in this run, comparison with the other plans.
import type { ReactNode } from 'react'
import { profName } from '../../domain/names'
import { learnSkill } from '../../domain/recipes'
import { runCrafts, type PricedRun } from '../../domain/run'
import { normSel, planOptions } from '../../services/estimate'
import { setPref, useApp } from '../../state/app'
import { source } from '../../state/source'
import { CertaintyHover } from '../cards'
import { Empty, Notes } from '../blocks'
import { Money, sentences, timeTxt } from '../format'
import { PLAN_KIND_TEXT } from '../glossary'
import { ItemLink, More, PctChip, RecipeLink, StaticHtml, Tip } from '../primitives'
import { calculate, startAlternatives } from './actions'

function planFlaws(rn: PricedRun): ReactNode[] {
  const c = rn.cost.typical
  const cs = rn.cost.safe
  const r = rn.res.typical
  const cat = rn.cat
  const t = c.totals
  const out: ReactNode[] = []
  const stepWarn = r.steps.filter((st) => st.warnings.length).length
  if (rn.plan.warnings.length)
    out.push(`${rn.plan.warnings.length} plan warning(s) – see the list in the ${profName(rn.profId)} section below`)
  if (stepWarn) out.push(`${stepWarn} step(s) with warnings (e.g. recipe turns grey before the step ends)`)
  if (rn.plan.to < rn.ctx.to) out.push(`Only reaches ${rn.plan.to} of the requested ${rn.ctx.to}`)
  const unknown = c.recipes.filter((x) => x.unknown)
  if (unknown.length)
    out.push(
      `${unknown.length} recipe(s) with unknown acquisition cost (${unknown
        .slice(0, 3)
        .map((x) => x.r.name)
        .join(', ')}${unknown.length > 3 ? '…' : ''}) – drop/quest, not included in the cost`,
    )
  const guessed = [...r.usedRecipes.values()].filter((x) => learnSkill(x).guessed)
  if (guessed.length)
    out.push(
      `${guessed.length} recipe(s) with a guessed learn level (Wowhead has none): ${guessed
        .slice(0, 3)
        .map((x) => x.name)
        .join(', ')}`,
    )
  const vend = c.recipes.filter((x) => x.how === 'Vendor')
  if (vend.length) {
    const where = [
      ...new Set(
        vend.map(
          (x) => `${x.npcName ?? 'vendor'}${x.zone ? ` (${x.zone})` : ''}${x.limited ? ' – limited stock' : ''}`,
        ),
      ),
    ]
    out.push(`Vendor recipe trips: ${where.slice(0, 5).join('; ')}${where.length > 5 ? '…' : ''}`)
  }
  if (t.ah > 0 && c.ah.length) {
    const top = c.ah[0]
    if (top.cost / t.ah >= 0.4)
      out.push(
        <>
          Price risk: <ItemLink cat={cat} id={top.id} /> is {Math.round((top.cost / t.ah) * 100)}% of what you buy on
          the AH
        </>,
      )
  }
  if (t.thin)
    out.push(`${t.thin} item(s) with thin AH supply – the rest is priced at the median and may not be buyable`)
  {
    const saved = r.steps.reduce(
      (a, st) => a + Math.max(0, (st.planned?.typical ?? st.crafts.typical) - st.crafts.typical),
      0,
    )
    const early = r.steps.filter((st) => st.reachedEarly).length
    if (saved > 0)
      out.push(
        `Craft intermediates first ("First craft"): saves ~${saved} main-recipe crafts${
          early ? ` and ${early} step(s) are reached early` : ''
        }`,
        'Counts are expected values: stop a step once you reach its target',
      )
  }
  {
    const odd = [
      ...c.ah.filter((x) => x.anomaly || x.tail).map((x) => ({ id: x.id, buy: true, a: x.anomaly, tail: x.tail })),
      ...c.left
        .filter((l) => l.sv?.anomaly)
        .map((l) => ({ id: l.id, buy: false, a: l.sv?.anomaly ?? null, tail: false })),
    ]
    const capped = c.left.filter((l) => l.sv?.capped && !l.sv.anomaly && (l.ahSold ?? 0) > 0).length
    if (odd.length)
      out.push(
        <>
          Price anomalies <Tip k="anomaly" />:{' '}
          {odd.slice(0, 6).map((o, i) => (
            <span key={i}>
              {i ? '; ' : ''}
              <ItemLink cat={cat} id={o.id} /> (
              {o.buy
                ? o.tail
                  ? 'only overpriced listings – rest at the usual price'
                  : o.a?.kind === 'low'
                    ? 'unusually cheap now – may vanish'
                    : 'unusual price'
                : o.a?.kind === 'low'
                  ? 'selling below its usual price now'
                  : 'sell value capped at its usual price'}
              )
            </span>
          ))}
          {odd.length > 6 ? '…' : ''}
        </>,
      )
    if (capped)
      out.push(
        `${capped} leftover(s) are listed above their usual price right now – counted at their usual (14-day P75) price instead`,
      )
  }
  if (t.noPrice) out.push(`${t.noPrice} item(s) without any AH price – not costed`)
  if (t.spend > 0 && t.income / t.spend >= 0.3 && t.incomeCertainty < 0.7)
    out.push(
      `Net depends on selling leftovers: income is ${Math.round((t.income / t.spend) * 100)}% of spend but only ${Math.round(t.incomeCertainty * 100)}% certain`,
    )
  if (t.net > 0 && cs.totals.net > t.net * 1.25)
    out.push(`Bad-luck sensitive: Safe costs ${Math.round((cs.totals.net / t.net - 1) * 100)}% more than Typical`)
  const crafts = runCrafts(rn)
  const inter = [...r.extraCrafts.values()].reduce((s, n) => s + n, 0)
  out.push(`${crafts} crafts${inter ? `, ${inter} of them intermediates` : ''} using ${r.usedRecipes.size} recipes`)
  return out
}

function PlanDiff({ sel, alt }: { sel: PricedRun; alt: PricedRun }) {
  const crafts = (rn: PricedRun) => {
    const m = new Map<number, number>()
    for (const st of rn.res.typical.steps) m.set(st.recipe.id, (m.get(st.recipe.id) ?? 0) + st.n)
    return m
  }
  const a = crafts(sel)
  const b = crafts(alt)
  const shared = [...b.keys()].filter((id) => a.has(id)).length
  const only = [...b]
    .filter(([id]) => !a.has(id))
    .sort((x, y) => y[1] - x[1])
    .slice(0, 3)
  const cost = (rn: PricedRun) => {
    const m = new Map<number, number>()
    for (const x of rn.cost.typical.ah) m.set(x.id, x.cost)
    for (const x of rn.cost.typical.vendor) m.set(x.id, (m.get(x.id) ?? 0) + x.cost)
    return m
  }
  const ca = cost(sel)
  const cb = cost(alt)
  const diffs = [...new Set([...ca.keys(), ...cb.keys()])]
    .map((id) => [id, (cb.get(id) ?? 0) - (ca.get(id) ?? 0)] as const)
    .filter(([, d]) => Math.abs(d) >= 100)
    .sort((x, y) => Math.abs(y[1]) - Math.abs(x[1]))
    .slice(0, 3)
  const bits: ReactNode[] = [`${shared} of its ${b.size} recipes are also in your plan`]
  if (only.length)
    bits.push(
      <>
        uses instead:{' '}
        {only.map(([id, n], i) => (
          <span key={id}>
            {i ? ', ' : ''}
            <RecipeLink r={alt.cat.byId.get(id)} /> ×{n}
          </span>
        ))}
      </>,
    )
  if (diffs.length)
    bits.push(
      <>
        biggest material differences:{' '}
        {diffs.map(([id, d], i) => (
          <span key={id}>
            {i ? ', ' : ''}
            <ItemLink cat={alt.cat} id={id} /> <Money c={d} signed />
          </span>
        ))}
      </>,
    )
  if (alt.plan.to < alt.ctx.to) bits.push(<span className="tag warn">only reaches {alt.plan.to}</span>)
  return (
    <>
      {bits.map((x, i) => (
        <span key={i}>
          {i ? ' · ' : ''}
          {x}
        </span>
      ))}
    </>
  )
}

export function aboutTitle(rn: PricedRun) {
  const sel = normSel(rn.profId, rn.ctx.guide)
  const opt = planOptions(rn.profId).find((o) => o.sel === sel) ?? {
    kind: rn.plan.kind === 'guide' ? 'community' : 'cheapest',
    label: rn.plan.name,
  }
  return opt
}

export function PlanAbout({ rn }: { rn: PricedRun }) {
  const { compare, alts } = useApp()
  const opt = aboutTitle(rn)
  const K = PLAN_KIND_TEXT[opt.kind as keyof typeof PLAN_KIND_TEXT]
  const A = alts?.for === rn ? alts : null
  let cmp: ReactNode
  if (!compare) cmp = <Empty title="Comparison is off" />
  else if (!A || A.loading) cmp = <Empty title="Comparing with the other plans…" />
  else if (!A.list.length) cmp = <Empty title="No other plans for this profession" />
  else {
    const t0 = rn.cost.typical.totals
    const use = (sel: string) => {
      useApp.getState().setForm({ guide: sel })
      void calculate(false)
      window.scrollTo({ top: 0, behavior: 'smooth' })
    }
    const row = (label: string, r: PricedRun, isSel: boolean, selKey?: string) => {
      const t = r.cost.typical.totals
      const d = t.net - t0.net
      return (
        <tr key={label} className={isSel ? 'sumrow' : undefined}>
          <td>
            {label}
            {isSel ? (
              <>
                {' '}
                <span className="tag good">selected</span>
              </>
            ) : null}
          </td>
          <td className="num">
            <Money c={t.net} />
          </td>
          <td className="num">
            <Money c={r.cost.safe.totals.net} />
          </td>
          <td className="num">
            <Money c={t.spend} />
          </td>
          <td className="num">{runCrafts(r)}</td>
          <td className="num" data-v={t.timeSec}>
            {timeTxt({ sec: t.timeSec, known: t.timeKnown })}
          </td>
          <td className="num">{r.res.typical.usedRecipes.size}</td>
          <td className="num">
            <Money c={t.fixed} />
          </td>
          <td className="num" data-v={t.incomeCertainty}>
            <CertaintyHover rn={r} m="typical">{`${Math.round(t.incomeCertainty * 100)}%`}</CertaintyHover>
          </td>
          <td className="num" data-v={d}>
            {isSel ? (
              '—'
            ) : (
              <More
                detail={
                  <>
                    <Money c={d} signed /> net vs your plan
                  </>
                }
              >
                <PctChip v={t0.net !== 0 ? d / Math.abs(t0.net) : d > 0 ? 1 : -1} />
              </More>
            )}
          </td>
          <td>
            {isSel ? null : (
              <button
                type="button"
                className="secondary small-btn"
                data-use-plan={selKey}
                onClick={() => use(selKey as string)}
              >
                Use this plan
              </button>
            )}
          </td>
        </tr>
      )
    }
    cmp = (
      <>
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th>Plan</th>
                <th className="num">
                  Net (typical) <Tip k="net" />
                </th>
                <th className="num">
                  Net (safe) <Tip k="typicalSafe" />
                </th>
                <th className="num">
                  Spend <Tip k="spend" />
                </th>
                <th className="num">Crafts</th>
                <th className="num">
                  Time <Tip k="craftTime" />
                </th>
                <th className="num">Recipes</th>
                <th className="num">Fixed costs</th>
                <th className="num">
                  Income certainty <Tip k="incomeCertainty" />
                </th>
                <th className="num">Δ net vs selected</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {row(opt.label, rn, true)}
              {A.list.map((a) =>
                a.rn?.cost ? (
                  row(a.label, a.rn, false, a.sel)
                ) : (
                  <tr key={a.label}>
                    <td>{a.label}</td>
                    <td colSpan={10} className="muted">
                      could not be priced: {a.error ?? 'unknown error'}
                    </td>
                  </tr>
                ),
              )}
            </tbody>
          </table>
        </div>
        {A.list.some((a) => a.rn?.cost) ? (
          <>
            <h4 className="sub-head">How the others differ from your plan</h4>
            <ul>
              {A.list
                .filter((a) => a.rn?.cost)
                .map((a) => (
                  <li key={a.label}>
                    <b>{a.label}</b>: <PlanDiff sel={rn} alt={a.rn as PricedRun} />
                  </li>
                ))}
            </ul>
          </>
        ) : null}
        <Notes
          open
          items={[
            'Same profession, range, level, faction and selling mode.',
            A.points != null ? `Comparison used ${A.points} API points.` : null,
          ]}
        />
      </>
    )
  }
  return (
    <>
      <ul className="lead-list">
        {sentences(K.what.replace('collected by proxy.py', 'collected by the backend')).map((x, i) => (
          <StaticHtml as="li" key={i} html={x} />
        ))}
      </ul>
      <div className="about-grid">
        <div>
          <b>Strengths</b>
          <ul>
            {K.good.map((x, i) => (
              <StaticHtml as="li" key={i} html={x} />
            ))}
          </ul>
        </div>
        <div>
          <b>Known flaws of this plan type</b>
          <ul>
            {K.flaws.map((x, i) => (
              <StaticHtml as="li" key={i} html={x} />
            ))}
          </ul>
        </div>
        <div>
          <b>Found in this run</b>
          <ul>
            {planFlaws(rn).map((x, i) => (
              <li key={i}>{x}</li>
            ))}
          </ul>
        </div>
      </div>
      <h3>
        Compared with the other plans{' '}
        <label className="inline small">
          <input
            type="checkbox"
            checked={compare}
            onChange={(e) => {
              setPref('compare', e.target.checked)
              if (e.target.checked && !useApp.getState().alts) void startAlternatives(rn)
            }}
          />{' '}
          compare{source().isStatic ? '' : ' (uses some API points)'}
        </label>
      </h3>
      {cmp}
    </>
  )
}
