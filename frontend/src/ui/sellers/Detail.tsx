// Sell-through tab, detail panel of one item: headline numbers, price and listed-quantity charts, the selling facts,
// recipe economics with a batch slider, post price, best hours, order book and an Auctionator line.
import { useState } from 'react'
import { cutOf, pctText } from '../../domain/houses'
import type { Catalog } from '../../api/types'
import { WH_URL } from '../../domain/constants'
import { profName } from '../../domain/names'
import { vendorPrice } from '../../domain/pricing'
import { batchOutcome, LIST_UNITS, type SellerRow } from '../../domain/sellers'
import { store } from '../../domain/store'
import { TipCard, turnCard, TurnBadge } from '../cards'
import { QtyChart, SeriesChart } from '../Chart'
import { fmtDays, fmtDuration, fmtRate, Money } from '../format'
import { RecipeLink, Tip, WIcon } from '../primitives'
import { OrderBook, PostCard, TimingCard } from '../sellCards'
import { HouseCompare } from '../HouseCompare'
import { ChartPanel, Insight } from '../blocks'

function Kpi({
  label,
  children,
  sub,
  tip,
}: {
  label: string
  children: React.ReactNode
  sub?: React.ReactNode
  tip?: string
}) {
  return (
    <div className="st-kpi">
      <div className="st-kpi-label">
        {label} {tip ? <Tip k={tip} /> : null}
      </div>
      <div className="st-kpi-value">{children}</div>
      {sub ? <div className="st-kpi-sub">{sub}</div> : null}
    </div>
  )
}

function Batch({ row, windowH }: { row: SellerRow; windowH: number }) {
  const [n, setN] = useState(row.kind === 'product' ? Math.max(1, Math.round(5 * row.yld)) : 20)
  const b = batchOutcome(row, n, windowH)
  const verb = row.kind === 'product' ? 'Craft' : 'Sell'
  return (
    <div className="tm-card">
      <h3>What if you {row.kind === 'product' ? 'craft' : 'sell'} a batch</h3>
      <label className="st-slider">
        {verb} <b>{n}</b>
        <input type="range" min={1} max={100} value={n} onChange={(e) => setN(Number(e.target.value))} />
      </label>
      <dl className="kv">
        <dt>Sells in {windowH} h</dt>
        <dd>
          <TurnBadge t={b.t} extra={{ ah: row.sv.ah, price: row.net, vendor: row.sv.vendor }} />
          {b.t.noData ? null : (
            <span className="small muted">
              {' '}
              ~{Math.round(b.sold)} of {n}
            </span>
          )}
        </dd>
        <dt>All {n} sold in</dt>
        <dd>{fmtDays(b.clearDays)}</dd>
        <dt>Income</dt>
        <dd>
          <Money c={b.income} /> <span className="small muted">unsold ones at the vendor</span>
        </dd>
        {row.kind === 'product' ? (
          <>
            <dt>Materials</dt>
            <dd>
              <Money c={b.cost} />
            </dd>
            <dt>Profit</dt>
            <dd>
              <b>
                <Money c={b.profit} signed profit />
              </b>
            </dd>
          </>
        ) : null}
      </dl>
    </div>
  )
}

function Recipe({ cat, row }: { cat: Catalog; row: SellerRow }) {
  const r = row.recipe
  if (!r) return null
  const total = row.mats.reduce((a, m) => a + (m.unit ?? 0) * m.q, 0)
  return (
    <div className="tm-card">
      <h3>Recipe</h3>
      <p className="small">
        <RecipeLink r={r} /> · learn at {row.learn}
        {row.aboveCap ? <span className="tag warn">above your skill cap</span> : null}
        {row.trip ? <span className="tag">vendor trip</span> : null}
        {row.favor != null ? <span className="tag">recipe costs {row.favor} Merchant's Favor</span> : null}
        {row.yld !== 1 ? ` · makes ${row.yld.toFixed(1)}` : ''}
      </p>
      <table className="nosort st-mats">
        <tbody>
          {row.mats.map((m) => (
            <tr key={m.id}>
              <td>
                {m.q}× <WIcon icon={store.infos.get(m.id)?.icon} /> {cat.items?.[m.id]?.name ?? `#${m.id}`}
                {m.source === 'vendor' ? <span className="tag">vendor</span> : null}
                {m.source === 'craft' ? <span className="tag">craft</span> : null}
              </td>
              <td className="num">
                {m.unit == null ? <span className="tag bad">no price</span> : <Money c={m.unit * m.q} />}
              </td>
            </tr>
          ))}
          <tr className="st-total">
            <td>Materials per craft</td>
            <td className="num">
              <Money c={total} />
            </td>
          </tr>
        </tbody>
      </table>
      <dl className="kv">
        <dt>Per unit: cost → AH</dt>
        <dd>
          <Money c={row.matUnit} /> → <Money c={row.net} />
        </dd>
        <dt>
          Per hour of crafting <Tip k="goldPerHour" />
        </dt>
        <dd>
          {row.perCraftHour == null ? '—' : <Money c={row.perCraftHour} signed profit />}
          {row.craftSec ? <span className="small muted"> · {fmtDuration(row.craftSec)} a cast</span> : null}
        </dd>
        {row.cooldownSec > 0 ? (
          <>
            <dt>Cooldown</dt>
            <dd>{fmtDuration(row.cooldownSec)}: it limits how many you make a day</dd>
          </>
        ) : null}
      </dl>
    </div>
  )
}

export function SellerDetail({
  cat,
  row,
  windowH,
  onClose,
}: {
  cat: Catalog
  row: SellerRow
  windowH: number
  onClose: () => void
}) {
  const [, setTick] = useState(0)
  const hist = store.rawHist.get(row.id)?.hourly ?? []
  const qty = hist
    .map((h) => ({ t: Date.parse(h.snapshot), q: h.quantity ?? 0 }))
    .filter((p) => isFinite(p.t))
    .sort((a, b) => a.t - b.t)
  const t = row.t
  const card = t.noData ? null : turnCard(t, { ah: row.sv.ah, price: row.net, vendor: row.sv.vendor })
  const product = row.kind === 'product'
  const aucName = row.name.replace(/[\^;"]/g, '')
  return (
    <aside className="st-detail" aria-label={`${row.name} details`}>
      <div className="st-head">
        <WIcon icon={store.infos.get(row.id)?.icon} />
        <h2>{row.name}</h2>
        <button type="button" className="icon-btn st-close" aria-label="Close details" onClick={onClose}>
          ✕
        </button>
      </div>
      <p className="small muted st-sub">
        {product ? 'Crafted' : 'Material'} · {row.profs.map(profName).join(', ')} ·{' '}
        <a href={`${WH_URL}/item=${row.id}`} target="_blank" rel="noopener">
          Wowhead ↗
        </a>
      </p>

      <div className="st-kpis">
        <Kpi label="Profit / day" tip="profitPerDay" sub={product ? 'after materials' : 'sale income'}>
          {t.noData || !Number.isFinite(row.profitPerDay) ? (
            '—'
          ) : (
            <Money c={row.profitPerDay} signed={product} profit />
          )}
        </Kpi>
        <Kpi label="You sell / day" tip="youPerDay" sub={t.noData ? 'no sales data' : `market ~${fmtRate(t.D)}/day`}>
          {t.noData ? '—' : `~${fmtRate(row.perDay)}`}
        </Kpi>
        <Kpi label={product ? 'Margin / unit' : 'AH / unit'} sub={`after the ${pctText(cutOf())} cut`}>
          {Number.isFinite(row.margin) ? <Money c={row.margin} signed={product} profit /> : '—'}
        </Kpi>
        <Kpi
          label="Price now"
          sub={
            row.st
              ? row.vs != null
                ? `${row.vs >= 0 ? '+' : '−'}${Math.abs(Math.round(row.vs * 100))}% vs usual`
                : ''
              : 'no history'
          }
        >
          <Money c={row.st?.now ?? row.sv.rawAh} />
        </Kpi>
      </div>

      {row.st ? (
        <ChartPanel title={`Price, last ${Math.max(1, Math.round(row.st.days))} days`} tip="percentile">
          <SeriesChart series={row.series} st={row.st} label="Price" />
        </ChartPanel>
      ) : null}
      {qty.length >= 12 ? (
        <ChartPanel title="Units listed">
          <QtyChart points={qty} />
        </ChartPanel>
      ) : null}

      <section className="st-sec">
        <HouseCompare cat={cat} id={row.id} windowH={windowH} />
      </section>

      <section className="st-sec">
        <h3>
          Selling <Tip k="sellThrough" />
        </h3>
        {card ? (
          <div className="st-facts">
            <TipCard title={card.title} sections={card.sections} advice={card.advice} notes={card.notes} />
          </div>
        ) : (
          <Insight title="No sales data at this house yet" icon="info">
            {t.trackingNote ?? 'Not tracked'}
            {row.sv.vendor > 0 ? (
              <>
                {' '}
                · plan with the vendor price (<Money c={row.sv.vendor} />)
              </>
            ) : null}
          </Insight>
        )}
      </section>

      <div className="st-cards">
        <Recipe cat={cat} row={row} />
        <Batch key={`${row.id}-${windowH}`} row={row} windowH={windowH} />
        <PostCard
          cat={cat}
          id={row.id}
          profitOf={product && Number.isFinite(row.matUnit) ? (net) => net - row.matUnit : undefined}
          profitLabel="per unit"
        />
        <TimingCard
          cat={cat}
          sellId={row.id}
          buyIds={product ? row.mats.filter((m) => vendorPrice(cat, m.id) == null).map((m) => m.id) : []}
        />
      </div>

      <details className="st-sec st-more">
        <summary>
          Order book &amp; Auctionator <Tip k="orderBook" />
        </summary>
        <OrderBook id={row.id} onLoaded={() => setTick((x) => x + 1)} />
        <textarea readOnly rows={2} value={`Item ${aucName}^"${aucName}";;;;;;;;;;;#;;${LIST_UNITS}`} />
      </details>
    </aside>
  )
}
