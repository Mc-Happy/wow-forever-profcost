// Transmutes tab, details row of one transmute: profit history, most profitable batch, best hours to buy and sell, and
// a suggested post price for the result.
import type { Catalog } from '../../api/types'
import { cutOf, pctText } from '../../domain/houses'
import { vendorPrice } from '../../domain/pricing'
import { castsPerDay, type BestBatch, type ProfitHistory, type TransmuteResult } from '../../domain/transmute'
import { ChartPanel, Empty } from '../blocks'
import { SeriesChart } from '../Chart'
import { fmtDuration, Money } from '../format'
import { PostCard, TimingCard } from '../sellCards'

function HistoryCard({ h, x }: { h: ProfitHistory; x: TransmuteResult }) {
  const st = h.st
  if (!st)
    return (
      <div className="tm-card">
        <h3>Profit history</h3>
        <Empty title="Not enough price history yet" hint="Needs 12+ hours of prices for the result and every input." />
      </div>
    )
  const where =
    x.profitCast > st.p90
      ? 'higher than usual: a good time'
      : x.profitCast < st.p10
        ? 'lower than usual: maybe wait'
        : 'in its usual range'
  return (
    <ChartPanel
      className="tm-card tm-wide"
      title={`Profit per cast, last ${Math.max(1, Math.round(st.days))} days`}
      facts={[
        {
          label: 'Today',
          value: <Money c={x.profitCast} signed profit />,
          sub: where,
          tone: x.profitCast > st.p90 ? 'good' : x.profitCast < st.p10 ? 'warn' : undefined,
        },
        { label: 'Usual (median)', value: <Money c={st.med} signed profit /> },
        {
          label: '10–90% range',
          value: (
            <>
              <Money c={st.p10} signed profit /> – <Money c={st.p90} signed profit />
            </>
          ),
        },
      ]}
      notes={[
        `Rebuilt from each item’s hourly lowest listing (result after the ${pctText(cutOf())} cut).`,
        'It can differ a little from the table, which caps the result at its usual P75.',
      ]}
    >
      <SeriesChart series={h.series} st={st} label="Profit per cast" />
    </ChartPanel>
  )
}

function BatchCard({ b, x, onUse }: { b: BestBatch; x: TransmuteResult; onUse: (n: number) => void }) {
  const cd = x.e.cdSec
  const longCd = cd >= 20 * 3600
  return (
    <div className="tm-card">
      <h3>Most profitable batch</h3>
      {b.best == null ? (
        <Empty title="No batch makes money today" />
      ) : (
        <>
          <p>
            {b.limit === 'cap' ? 'At least ' : ''}
            <b>{b.best} casts</b>: <Money c={b.profit} signed profit /> in total{' '}
            <button type="button" className="secondary" onClick={() => onUse(b.best as number)}>
              Use {b.best}
            </button>
          </p>
          <p className="small">
            {b.limit === 'market'
              ? 'Past that, dearer inputs and a flooded market cost more than another cast earns.'
              : b.limit === 'supply'
                ? 'Past that, the inputs run out on the AH (only overpriced listings or none left).'
                : 'Profit still grows at 200 casts: the market is deep enough for anything you can cast.'}
          </p>
          {b.breakEven != null && b.limit === 'market' ? (
            <p className="small">Still profitable up to ~{b.breakEven} casts.</p>
          ) : null}
          <p className="small muted">
            {longCd
              ? `With a ${fmtDuration(cd)} cooldown you get ~${Math.max(1, Math.round(castsPerDay(x.e)))} cast a day, so the cooldown is your limit, not the market.`
              : cd > 0
                ? `${b.best} casts take ~${fmtDuration(b.best * cd)} of cooldowns.`
                : 'No cooldown: only the market limits it.'}
          </p>
        </>
      )}
    </div>
  )
}

export function TransmuteDetails({
  cat,
  x,
  h,
  b,
  onUse,
}: {
  cat: Catalog
  x: TransmuteResult
  h: ProfitHistory
  b: BestBatch
  onUse: (n: number) => void
}) {
  return (
    <div className="tm-details">
      <HistoryCard h={h} x={x} />
      <BatchCard b={b} x={x} onUse={onUse} />
      <TimingCard
        cat={cat}
        sellId={x.e.out}
        buyIds={x.inputs.filter((i) => vendorPrice(cat, i.id) == null).map((i) => i.ore?.id ?? i.id)}
      />
      <PostCard cat={cat} id={x.e.out} profitOf={(net) => net * x.e.yld - x.costCast} profitLabel="per cast" />
    </div>
  )
}
