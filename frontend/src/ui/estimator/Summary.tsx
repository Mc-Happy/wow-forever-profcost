// Overview: total cards and the cost summary table (typical / safe per run, grand total).
import { Fragment, type ReactNode } from 'react'
import type { Cost } from '../../domain/costing'
import { SELL_MODES } from '../../domain/constants'
import { profName } from '../../domain/names'
import { basketRisk } from '../../domain/risk'
import type { PricedRun } from '../../domain/run'
import type { Mode } from '../../domain/types'
import { CertaintyHover } from '../cards'
import { fmtDuration, Money, timeTxt } from '../format'
import { Tip, VerdictTag } from '../primitives'

const MODES: Mode[] = ['typical', 'safe']

export function SummaryTable({ runs }: { runs: PricedRun[] }) {
  const rows: [ReactNode, (c: Cost) => number][] = [
    [
      <>
        AH materials (order book) <Tip k="orderBook" />
      </>,
      (c) => c.totals.ah,
    ],
    ['Vendor materials', (c) => c.totals.vendor],
    ['Recipes', (c) => c.totals.recipes],
    ['Rank training', (c) => c.totals.ranks],
    [
      <>
        Leftover income <Tip k="income" />
      </>,
      (c) => -c.totals.income,
    ],
  ]
  const cols = runs.flatMap((rn) => MODES.map((m) => ({ rn, m, c: rn.cost[m] })))
  const multi = runs.length > 1
  const tsum = (mm: Mode) => runs.reduce((a, rn) => a + rn.cost[mm].totals.timeSec, 0)
  const tknown = runs.every((rn) => rn.cost.typical.totals.timeKnown > 0.999)
  return (
    <div className="scroll">
      <table className="summary-table nosort">
        <thead>
          <tr>
            <th />
            {runs.map((rn, i) => (
              <th className="num" colSpan={2} key={i}>
                {profName(rn.profId)} {rn.plan.from}→{rn.plan.to}
                {rn.relevel ? ' (re-level)' : ''}
              </th>
            ))}
            {multi ? (
              <th className="num" colSpan={2}>
                Grand total
              </th>
            ) : null}
          </tr>
          <tr>
            <th />
            {runs.map((_, i) => (
              <Fragment key={i}>
                <th className="num">
                  Typical <Tip k="typicalSafe" />
                </th>
                <th className="num">Safe</th>
              </Fragment>
            ))}
            {multi ? (
              <>
                <th className="num">Typical</th>
                <th className="num">Safe</th>
              </>
            ) : null}
          </tr>
        </thead>
        <tbody>
          {rows.map(([label, f], i) => (
            <tr key={i}>
              <td>{label}</td>
              {cols.map((col, j) => (
                <td className="num" key={j}>
                  <Money c={f(col.c)} />
                </td>
              ))}
              {multi
                ? MODES.map((m) => (
                    <td className="num" key={m}>
                      <Money c={runs.reduce((s, rn) => s + f(rn.cost[m]), 0)} />
                    </td>
                  ))
                : null}
            </tr>
          ))}
          <tr>
            <td>
              Income certainty <Tip k="incomeCertainty" />{' '}
              <span className="small muted">(expected ÷ if everything sold)</span>
            </td>
            {cols.map((col, j) => (
              <td className="num" data-v={col.c.totals.incomeCertainty} key={j}>
                <CertaintyHover
                  rn={col.rn}
                  m={col.m}
                >{`${Math.round(col.c.totals.incomeCertainty * 100)}%`}</CertaintyHover>
              </td>
            ))}
            {multi ? (
              <>
                <td />
                <td />
              </>
            ) : null}
          </tr>
          <tr>
            <td>
              Crafting time <Tip k="craftTime" />
            </td>
            {cols.map((col, j) => (
              <td className="num" key={j}>
                {timeTxt({ sec: col.c.totals.timeSec, known: col.c.totals.timeKnown })}
              </td>
            ))}
            {multi
              ? MODES.map((mm) => (
                  <td className="num" key={mm}>
                    {tknown ? '' : '~'}
                    {fmtDuration(tsum(mm))}
                  </td>
                ))
              : null}
          </tr>
          <tr className="sumrow">
            <td>
              Net cost <Tip k="net" />
            </td>
            {cols.map((col, j) => (
              <td className="num" key={j}>
                <Money c={col.c.totals.net} />
              </td>
            ))}
            {multi
              ? MODES.map((m) => (
                  <td className="num" key={m}>
                    <Money c={runs.reduce((s, rn) => s + rn.cost[m].totals.net, 0)} />
                  </td>
                ))
              : null}
          </tr>
        </tbody>
      </table>
    </div>
  )
}

/** Flags shown under the cards (missing prices, thin supply, ...). */
export function runFlags(runs: PricedRun[]): string[] {
  const flags: string[] = []
  for (const rn of runs) {
    const tt = rn.cost.typical.totals
    if (tt.noPrice) flags.push(`${tt.noPrice} item(s) without any AH price`)
    if (tt.thin) flags.push(`${tt.thin} item(s) with thin AH supply (rest priced at median)`)
    if (tt.tail) flags.push(`${tt.tail} item(s) with only overpriced listings left (rest priced at the usual median)`)
    if (tt.unknownRecipes) flags.push(`${tt.unknownRecipes} recipe(s) with unknown acquisition cost`)
  }
  return flags
}

export function Cards({ runs }: { runs: PricedRun[] }) {
  const t = (m: Mode) => runs.reduce((s, rn) => s + rn.cost[m].totals.net, 0)
  const main = runs[0]
  const rel = runs[1]
  const allKnown = runs.every((rn) => rn.cost.typical.totals.timeKnown > 0.999)
  const totalSec = runs.reduce((a, rn) => a + rn.cost.typical.totals.timeSec, 0)
  const mt = main.cost.typical.totals
  const risk = basketRisk([main])
  return (
    <div className="cards">
      <div className="card total">
        <h3>
          Total net cost <Tip k="net" />
        </h3>
        <div className="big">
          <Money c={t('typical')} />
        </div>
        <div className="sub">
          safe estimate <Tip k="typicalSafe" />: <Money c={t('safe')} />
          <br />
          crafting time <Tip k="craftTime" />: {allKnown ? '' : '~'}
          {fmtDuration(totalSec)}
          {main.ctx.timeValue > 0 ? (
            <>
              {' '}
              (≈ <Money c={(totalSec / 3600) * main.ctx.timeValue * 10000} /> of your time)
            </>
          ) : null}
        </div>
      </div>
      <div className="card">
        <h3>
          {profName(main.profId)} {main.plan.from}→{main.plan.to}
        </h3>
        <div className="big">
          <Money c={mt.net} />
        </div>
        <div className="sub">
          spend <Money c={mt.spend} /> · income <Money c={mt.income} /> (
          <CertaintyHover rn={main} m="typical">{`${Math.round(mt.incomeCertainty * 100)}% certain`}</CertaintyHover>)
          <br />
          selling: {SELL_MODES[main.ctx.sellMode ?? 'ahFirst']}
          <br />
          crafting: {timeTxt({ sec: mt.timeSec, known: mt.timeKnown })}
          {risk?.stats ? (
            <>
              <br />
              price risk ±{Math.round((risk.riskPct ?? 0) * 100)}% <VerdictTag r={risk} />
            </>
          ) : null}
        </div>
      </div>
      {rel ? (
        <div className="card">
          <h3>Alchemy re-level 1→{rel.plan.to}</h3>
          <div className="big">
            <Money c={rel.cost.typical.totals.net} />
          </div>
          <div className="sub">
            spend <Money c={rel.cost.typical.totals.spend} /> · income <Money c={rel.cost.typical.totals.income} /> (
            <CertaintyHover
              rn={rel}
              m="typical"
            >{`${Math.round(rel.cost.typical.totals.incomeCertainty * 100)}% certain`}</CertaintyHover>
            )
          </div>
        </div>
      ) : null}
    </div>
  )
}
