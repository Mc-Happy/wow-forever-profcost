// Price risk & timing: the shopping list's cost over the collected history, verdict, cheap hours, per-material risk.
import { cutOf } from '../../domain/houses'
import { priceAnomaly } from '../../domain/pricing'
import { basketRisk } from '../../domain/risk'
import type { PricedRun } from '../../domain/run'
import { priceSeries, priceStats, RISK_DAYS } from '../../domain/stats'
import { store } from '../../domain/store'
import type { Mode } from '../../domain/types'
import { ChartPanel, Empty, Insight } from '../blocks'
import { SeriesChart } from '../Chart'
import { Money, ordinal } from '../format'
import { AnomalyTag, ItemLink, More, PctChip, RangeStrip, Sparkline, Tip, VerdictTag } from '../primitives'

const pctTxt = (v: number) => `${v >= 0 ? '+' : '−'}${Math.abs(Math.round(v * 100))}%`

export function riskTitle(runs: PricedRun[], m: Mode) {
  const r = basketRisk(runs, m)
  if (!r) return null
  if (r.noHistory || !r.stats) return <>Price risk &amp; timing</>
  return (
    <>
      Price risk &amp; timing <Tip k="verdict" /> <VerdictTag r={r} />
    </>
  )
}

export function PriceRisk({ runs, m }: { runs: PricedRun[]; m: Mode }) {
  const r = basketRisk(runs, m)
  if (!r) return null
  if (r.noHistory || !r.stats || !r.series)
    return <Empty title="Not enough price history yet" hint="The market collector is still gathering it." />
  const st = r.stats
  const rows = r.per
    .map((x) => ({ ...x, share: x.cost / r.total }))
    .sort((a, b) => b.share * (b.stats?.cv ?? 0) - a.share * (a.stats?.cv ?? 0))
    .slice(0, 15)
  let incLo = 0
  let incHi = 0
  let incNow = 0
  for (const rn of runs)
    for (const l of rn.cost?.[m]?.left ?? []) {
      if (!l.ahSold || !l.sv) continue
      const ps = priceStats(priceSeries(store.rawHist.get(l.id)?.hourly))
      const k = l.ahSold * (1 - cutOf())
      incNow += l.ahSold * l.sv.ah
      incLo += ps ? k * ps.p10 : l.ahSold * l.sv.ah
      incHi += ps ? k * ps.p90 : l.ahSold * l.sv.ah
    }
  const hour = (h: number) => `${String(h).padStart(2, '0')}:00`
  return (
    <>
      <ChartPanel
        title={`Shopping list cost (${m})`}
        facts={[
          {
            label: 'Buy now',
            value: <Money c={st.now} />,
            sub: `${ordinal(Math.round(st.pct * 100))} percentile`,
            tip: 'percentile',
          },
          {
            label: `Median ${Math.round(st.days)} d`,
            value: <Money c={st.med} />,
            sub: `now ${pctTxt(st.now / st.med - 1)}`,
          },
          {
            label: 'Cheapest 10% of hours',
            value: (
              <>
                ≤ <Money c={st.p10} />
              </>
            ),
          },
          {
            label: 'Price risk',
            value: `±${Math.round((r.riskPct ?? 0) * 100)}%`,
            sub: `last ${RISK_DAYS} days`,
            tip: 'priceRisk',
          },
          {
            label: 'Trend',
            value: pctTxt(st.trend),
            sub: 'last 3 days vs period',
            tip: 'trend',
            tone: st.trend > 0.03 ? 'bad' : st.trend < -0.03 ? 'good' : undefined,
          },
        ]}
        insights={
          <>
            {r.cheap ? (
              <Insight
                tone="tip"
                icon="time"
                title={
                  <>
                    Best time of day <Tip k="bestTime" />
                  </>
                }
              >
                About <b>{Math.round((1 - r.cheap.avg) * 100)}% cheaper</b> between {hour(r.cheap.from)} and{' '}
                {hour(r.cheap.to)} (your time), on {Math.round(r.cheap.share * 100)}% of {r.cheap.days} days.
              </Insight>
            ) : (
              <Insight icon="time" title="No reliable cheap hours">
                No window is ≥ 2% cheaper on most days.
              </Insight>
            )}
            {incNow > 0 ? (
              <Insight tone="good" icon="good" title="Income side">
                Leftovers for the AH are worth <Money c={incNow} /> today (usual <Money c={incLo} /> –{' '}
                <Money c={incHi} />
                ).
              </Insight>
            ) : null}
          </>
        }
        notes={[
          'Undermine records only the lowest listing per hour; it is smoothed with a 3-hour rolling median and scaled to today’s order-book cost.',
          `${Math.round((r.covered ?? 0) * 100)}% of the list’s cost has price history.`,
          'History: 15 days hourly, then daily min / median / max for up to 180 days.',
          'Percentiles describe the past, not a forecast.',
        ]}
      >
        <SeriesChart series={r.series} st={st} />
      </ChartPanel>
      <details className="subcard">
        <summary>
          Per-material price risk <span className="small muted">top 15 by cost share × volatility</span>
        </summary>
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th>Item</th>
                <th className="num">Qty</th>
                <th className="num">Now</th>
                <th className="num">
                  Usual range <Tip k="percentile" />
                </th>
                <th className="num">
                  Volatility <Tip k="volatility" />
                </th>
                <th className="num">Now vs median</th>
                <th>Last 14 days</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((x) => {
                const s = x.stats
                if (!s)
                  return (
                    <tr key={x.id}>
                      <td>
                        <ItemLink cat={x.cat} id={x.id} />
                      </td>
                      <td className="num">{x.n}</td>
                      <td colSpan={5} className="muted">
                        no price history yet
                      </td>
                    </tr>
                  )
                const vs = s.now / s.med - 1
                return (
                  <tr key={x.id}>
                    <td>
                      <More detail={`${Math.round(x.share * 100)}% of the shopping list's cost`}>
                        <ItemLink cat={x.cat} id={x.id} />
                      </More>
                      {priceAnomaly(x.id) ? (
                        <>
                          <AnomalyTag id={x.id} side="buy" /> <span className="small muted">not a timing signal</span>
                        </>
                      ) : s.now > s.p90 ? (
                        <>
                          {' '}
                          <span className="tag warn">spike now</span>
                        </>
                      ) : s.now < s.p10 ? (
                        <>
                          {' '}
                          <span className="tag good">bargain</span>
                        </>
                      ) : null}
                    </td>
                    <td className="num">{x.n}</td>
                    <td className="num">
                      <Money c={s.now} />
                    </td>
                    <td className="num" data-v={s.med}>
                      <RangeStrip st={s} />
                    </td>
                    <td className="num" data-v={s.cv}>
                      {Math.round(s.cv * 100)}%
                    </td>
                    <td className="num" data-v={vs}>
                      <PctChip
                        v={vs}
                        title={`now ${(s.now / 10000).toFixed(2)} g vs median ${(s.med / 10000).toFixed(2)} g`}
                      />
                    </td>
                    <td>
                      <Sparkline series={x.series} />
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </details>
    </>
  )
}
