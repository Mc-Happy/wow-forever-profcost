// Cards about selling one item, shared by the Transmutes details and the Sell-through tab: suggested post price and
// the best hours to buy the inputs and to sell; the order book (item drawer too).
import { useState } from 'react'
import type { Catalog } from '../api/types'
import { itemName } from '../domain/names'
import { postPrice } from '../domain/postPrice'
import { cheapHours, dearHours, PATTERN_DAYS, priceSeries, recentSeries } from '../domain/stats'
import { store } from '../domain/store'
import { loadBooks } from '../services/loaders'
import { source } from '../state/source'
import { hh, Money } from './format'
import { Notes } from './blocks'

const pctTxt = (r: number) => `${Math.abs(Math.round(r * 100))}%`

export function TimingCard({ cat, sellId, buyIds = [] }: { cat: Catalog; sellId: number; buyIds?: number[] }) {
  const series = (id: number) => recentSeries(priceSeries(store.rawHist.get(id)?.hourly), PATTERN_DAYS)
  const sell = dearHours(series(sellId))
  return (
    <div className="tm-card">
      <h3>Best time to {buyIds.length ? 'buy & sell' : 'sell'}</h3>
      <ul className="tm-list small">
        {buyIds.map((id) => {
          const w = cheapHours(series(id))
          return (
            <li key={id}>
              Buy {itemName(cat, id)}:{' '}
              {w ? (
                <>
                  <b>
                    {hh(w.from)}–{hh(w.to)}
                  </b>{' '}
                  (~{pctTxt(1 - w.avg)} below the day&apos;s median)
                </>
              ) : (
                <span className="muted">no reliable cheap hours</span>
              )}
            </li>
          )
        })}
        <li>
          Sell {itemName(cat, sellId)}:{' '}
          {sell ? (
            <>
              <b>
                {hh(sell.from)}–{hh(sell.to)}
              </b>{' '}
              (~{pctTxt(sell.avg - 1)} above the day&apos;s median)
            </>
          ) : (
            <span className="muted">no reliable pricey hours</span>
          )}
        </li>
      </ul>
      <Notes
        open
        items={[
          `Your local time, from the last ${PATTERN_DAYS} days.`,
          'A window counts only if it shows up on most days.',
        ]}
      />
    </div>
  )
}

/** profitOf: what one listing price (net after the cut, per unit) earns, e.g. per cast; omitted = just the net. */
export function PostCard({
  cat,
  id,
  profitOf,
  profitLabel = 'per unit',
}: {
  cat: Catalog
  id: number
  profitOf?: (net: number) => number
  profitLabel?: string
}) {
  const p = postPrice(id)
  return (
    <div className="tm-card">
      <h3>Suggested post price</h3>
      {p.suggest == null ? (
        <p className="small muted">No listings or price history for {itemName(cat, id)}.</p>
      ) : (
        <>
          <p>
            List at <b>{<Money c={p.suggest} />}</b> each{' '}
            <span className="small muted">
              (
              {p.floor == null
                ? 'nothing listed: the usual median'
                : p.dumped
                  ? 'the usual median'
                  : '1c under the floor'}
              )
            </span>
          </p>
          <ul className="tm-list small">
            {p.floor != null ? (
              <li>
                Floor now <Money c={p.floor} />
                {p.nearFloor ? `, ${Math.round(p.nearFloor)} unit(s) within 5% of it` : ''}
              </li>
            ) : null}
            {p.dumped ? (
              <li>
                <span className="tag warn">floor unusually low</span> don&apos;t follow it down: post at the usual price
                or wait
              </li>
            ) : null}
            {p.low ? (
              <li>
                <span className="tag warn">market below usual</span> plenty is listed under the usual low end, so the
                market has moved: undercutting sells, the usual price{' '}
                {p.usualMed != null ? <Money c={p.usualMed} /> : null} may not.
              </li>
            ) : null}
            {p.high ? (
              <li>
                <span className="tag">floor above usual</span> it may come down before your auctions sell.
              </li>
            ) : null}
            <li>
              You get <Money c={p.net} /> each after the cut
              {profitOf ? (
                <>
                  : profit <Money c={profitOf(p.net)} signed profit /> {profitLabel}
                </>
              ) : null}
            </li>
            {p.netAtMed != null && p.usualMed !== p.suggest ? (
              <li className="muted">
                At the usual median <Money c={p.usualMed} />:{' '}
                {profitOf ? (
                  <>
                    <Money c={profitOf(p.netAtMed)} signed profit /> {profitLabel}
                  </>
                ) : (
                  <>
                    <Money c={p.netAtMed} /> each after the cut
                  </>
                )}
              </li>
            ) : null}
            {p.vendorBetter ? (
              <li>
                <span className="tag">vendor</span> the vendor pays <Money c={p.vendor} />: the AH barely beats it.
              </li>
            ) : null}
          </ul>
        </>
      )}
    </div>
  )
}

/** Order book depth: cumulative quantity and cost up to each of the 12 cheapest price levels; loads on demand. */
export function OrderBook({ id, onLoaded }: { id: number; onLoaded?: () => void }) {
  const [busy, setBusy] = useState(false)
  const [, setTick] = useState(0)
  const src = source()
  const book = store.books.get(id)
  const load = async () => {
    setBusy(true)
    try {
      await loadBooks(src, [id], false)
    } finally {
      setBusy(false)
      setTick((x) => x + 1)
      onLoaded?.()
    }
  }
  if (!book?.auctions?.length)
    return (
      <p className="muted">
        <button type="button" className="secondary small-btn" disabled={busy} onClick={load}>
          {busy ? 'Loading…' : `Load order book${src.isStatic ? '' : ' (1 API point)'}`}
        </button>
      </p>
    )
  const depth = [...book.auctions]
    .sort((a, z) => a.price - z.price)
    .slice(0, 12)
    .reduce<{ price: number; q: number; cq: number; cc: number }[]>((acc, a) => {
      const prev = acc[acc.length - 1]
      const q = a.quantity ?? 1
      acc.push({ price: a.price, q, cq: (prev?.cq ?? 0) + q, cc: (prev?.cc ?? 0) + q * a.price })
      return acc
    }, [])
  return (
    <div className="scroll">
      <table className="nosort">
        <thead>
          <tr>
            <th className="num">Price each</th>
            <th className="num">Qty</th>
            <th className="num">Cumulative qty</th>
            <th className="num">Cost to buy all up to here</th>
          </tr>
        </thead>
        <tbody>
          {depth.map((d, i) => (
            <tr key={i}>
              <td className="num">
                <Money c={d.price} />
              </td>
              <td className="num">{d.q}</td>
              <td className="num">{d.cq}</td>
              <td className="num">
                <Money c={d.cc} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
