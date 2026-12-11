// "Proven sellers": recipes in the range whose product sells ≥ 1/day at a profit (Estimator).
import { profName } from '../../domain/names'
import { cutOf, pctText } from '../../domain/houses'
import { PROVEN_MIN_SOLD_PER_DAY, type ProvenRow } from '../../domain/proven'
import type { Run } from '../../domain/run'
import { store } from '../../domain/store'
import { TurnBadge } from '../cards'
import { Empty, Notes } from '../blocks'
import { Money } from '../format'
import { AnomalyTag, ItemLink, More, RecipeLink, Tip } from '../primitives'

export const provenTitle = (rn: Run, rows: ProvenRow[]) =>
  rows.length ? (
    <>
      Proven sellers – {profName(rn.profId)} {rn.plan.from}→{rn.plan.to} <Tip k="provenSeller" />
    </>
  ) : (
    <>Proven sellers</>
  )

export function Proven({ rn, rows }: { rn: Run; rows: ProvenRow[] }) {
  const cov = store.marketCoverage?.profId === rn.profId ? store.marketCoverage : null
  const covNote = cov
    ? `Sales data for ${cov.ready} of ${cov.total} sellable products.${cov.ready < cov.total ? ' The rest is still being collected (or never sells).' : ''}`
    : ''
  if (!rows.length)
    return (
      <Empty
        title={`No proven seller in ${rn.plan.from}→${rn.plan.to} right now`}
        hint={`Nothing here sells ≥ ${PROVEN_MIN_SOLD_PER_DAY}/day at a profit.${covNote ? ` ${covNote}` : ''}`}
      />
    )
  const fmtD = (v: number) => (v >= 100 ? Math.round(v).toLocaleString('en-US') : v.toFixed(1))
  return (
    <>
      <p className="sec-lead">
        Recipes in this range worth crafting extra to sell: ≥ {PROVEN_MIN_SOLD_PER_DAY}/day and profitable after the{' '}
        {pctText(cutOf())} cut.
      </p>
      <div className="scroll">
        <table>
          <thead>
            <tr>
              <th>Recipe → product</th>
              <th className="num">Skill colors</th>
              <th className="num">Materials</th>
              <th className="num">AH after cut</th>
              <th className="num">Profit / craft</th>
              <th className="num" data-tip="goldPerHour">
                Per hour of crafting
              </th>
              <th
                className="num"
                data-tip-text="Units sold per day on this realm; ? = statistical estimate from hourly totals, no ? = listing tracker"
              >
                Sold / day
              </th>
              <th
                className="num"
                data-tip-text="Expected share sold within 24 h if you craft 5 – your share of buyers, the item's sale rate and posting at most 5 a day included"
              >
                Sells 5 in 24h
              </th>
              <th className="num">Learn</th>
            </tr>
          </thead>
          <tbody>
            {rows.slice(0, 25).map((x) => {
              const [o, y, g, gr] = x.r.colors
              return (
                <tr key={x.r.id}>
                  <td>
                    <RecipeLink r={x.r} />
                    {x.inPlan ? (
                      <>
                        {' '}
                        <span className="tag good">in your plan</span>
                      </>
                    ) : null}
                    <br />
                    <span className="small muted">
                      → <ItemLink cat={rn.cat} id={x.out} />
                    </span>
                    <AnomalyTag id={x.out} />
                  </td>
                  <td className="num">
                    <span className="small">
                      <span style={{ color: '#ff8040' }}>{o}</span> <span style={{ color: '#ffff00' }}>{y}</span>{' '}
                      <span style={{ color: '#40bf40' }}>{g}</span> <span style={{ color: '#808080' }}>{gr}</span>
                    </span>
                    <br />
                    <span className="small muted">learn {x.ls}</span>
                  </td>
                  <td className="num">
                    <Money c={x.mat} />
                  </td>
                  <td className="num">
                    <Money c={x.ah} />
                  </td>
                  <td className="num">
                    <b>
                      <Money c={x.profit} profit />
                    </b>
                  </td>
                  <td
                    className="num"
                    data-tip-text={`${x.cast.known ? '' : '~'}${x.cast.sec} s per craft – if you can sell everything you craft`}
                  >
                    {x.perHour != null ? (
                      <>
                        {x.cast.known ? '' : '~'}
                        <Money c={x.perHour} />
                      </>
                    ) : (
                      '—'
                    )}
                  </td>
                  <td className="num">
                    {fmtD(x.t.D)}
                    {x.t.source === 'tracked' ? '' : '?'}
                  </td>
                  <td className="num" data-v={x.t.noData ? -1 : x.t.pct}>
                    <TurnBadge t={x.t} />
                  </td>
                  <td className="num">
                    <More detail={x.li.how}>
                      {x.li.cost ? <Money c={x.li.cost} /> : <span className="muted">—</span>}
                    </More>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      <Notes
        items={[
          'Sorted by profit × sales per day (capped at 10/day).',
          'Profit ignores AH deposits and being undercut.',
          'Prices are the current lowest listing.',
          covNote,
        ]}
      />
    </>
  )
}
