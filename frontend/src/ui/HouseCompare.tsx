// "Other houses" table: what an item costs and fetches at each auction house (item drawer, Sell-through detail).
import type { Catalog } from '../api/types'
import { betterAt, houseQuotes } from '../domain/compare'
import { houseLabel, multiHouse, pctText, pickedHouse } from '../domain/houses'
import { useApp } from '../state/app'
import { fmtRate, Money } from './format'
import { Tip } from './primitives'

export function HouseCompare({ cat, id, windowH = 24 }: { cat: Catalog; id: number; windowH?: number }) {
  useApp((s) => s.dataVersion)
  if (!multiHouse()) return null
  const quotes = houseQuotes(cat, id, windowH).filter((q) => q.usable)
  if (quotes.length < 2) return null
  const better = betterAt(quotes)
  const picked = pickedHouse().key
  return (
    <div className="house-compare">
      <h4>
        Auction houses <Tip k="auctionHouse" />
      </h4>
      <table className="nosort small">
        <thead>
          <tr>
            <th>House</th>
            <th className="num">Lowest</th>
            <th className="num">Usual</th>
            <th className="num">Net / unit</th>
            <th className="num">You sell / day</th>
          </tr>
        </thead>
        <tbody>
          {quotes.map((q) => (
            <tr key={q.house.key} className={q.house.key === picked ? 'sel' : undefined}>
              <td>
                {houseLabel(q.house)} <span className="muted">({pctText(q.house.cut)})</span>
                {q.house.key === picked ? <span className="tag">picked</span> : null}
                {better?.house.key === q.house.key ? <span className="tag good">sells better</span> : null}
              </td>
              {q.loaded ? (
                <>
                  <td className="num">
                    {q.price != null ? <Money c={q.price} /> : <span className="muted">none listed</span>}
                  </td>
                  <td className="num">{q.usual != null ? <Money c={q.usual} /> : '—'}</td>
                  <td className="num">{q.net > 0 ? <Money c={q.net} /> : '—'}</td>
                  <td className="num">
                    {q.t.noData ? (
                      <span className="muted">no data</span>
                    ) : (
                      <>
                        ~{fmtRate(q.perDay)}
                        {q.t.source === 'tracked' ? '' : <span className="muted"> (est.)</span>}
                      </>
                    )}
                  </td>
                </>
              ) : (
                <td colSpan={4} className="muted">
                  not loaded
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
