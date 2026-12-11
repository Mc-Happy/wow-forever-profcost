// Item detail drawer: price history & stats, selling numbers, order book depth, uses in the current calculation.
import { useState, type ReactNode } from 'react'
import { cutOf, pctText } from '../../domain/houses'
import type { Catalog } from '../../api/types'
import { BUY_TAIL_CAP, WH_URL } from '../../domain/constants'
import { itemName, profName } from '../../domain/names'
import { bulk, priceAnomaly, sellValue, type SellValue } from '../../domain/pricing'
import { cheapHours, medianOf, priceSeries, priceStats } from '../../domain/stats'
import { store } from '../../domain/store'
import { castOf } from '../../domain/time'
import { sellThrough } from '../../domain/turnover'
import { loadCompare, loadHistory, loadInfos } from '../../services/loaders'
import { HouseCompare } from '../HouseCompare'
import { useApp } from '../../state/app'
import { source } from '../../state/source'
import { TurnBadge } from '../cards'
import { SeriesChart } from '../Chart'
import { fmtDuration, Money } from '../format'
import { RecipeLink, Tip } from '../primitives'
import { OrderBook } from '../sellCards'
import { WatchStar } from '../watch/WatchStar'
import { Facts } from '../blocks'

const ANOMALY_TEXT = {
  high: 'listed far above its usual price – e.g. a lone expensive listing left after the cheap ones sold out',
  low: 'listed far below its usual price – a dump or a mistake; such a deal may vanish quickly',
  emptied: 'almost nothing listed where there usually is plenty – the current price says little',
}

export function findItemCat(id: number): Catalog {
  for (const rn of useApp.getState().runs ?? []) if (rn.cat.items?.[id]) return rn.cat
  for (const c of store.catalogs.values()) if (c.items?.[id]) return c
  return (
    [...store.catalogs.values()][0] ??
    ({ items: {}, toolItems: new Set(), creators: new Map(), byId: new Map(), recipes: [] } as unknown as Catalog)
  )
}

/** Open the drawer for an item (loads its history and info first). */
export async function openItem(id: number) {
  const app = useApp.getState()
  const cat = findItemCat(id)
  const name = itemName(cat, id)
  app.openDrawer(name, <p className="muted">Loading…</p>)
  if (!store.rawHist.has(id)) await loadHistory(source(), [id], false, null, true)
  if (!store.infos.has(id)) await loadInfos(source(), [id])
  await loadCompare(source(), [id]) // the other houses the faction can use (0 API points)
  if (useApp.getState().drawer?.title !== name) return // another drawer was opened meanwhile
  useApp.getState().openDrawer(name, <ItemDetail id={id} cat={cat} />)
}

function AnomalyBox({ id, sv }: { id: number; sv: SellValue }) {
  const a = priceAnomaly(id)
  if (!a) return null
  const usual = a.src === 'history' ? '14-day median' : 'recent median (Undermine)'
  const treat =
    a.kind === 'low' ? (
      <ul>
        <li>
          <b>Buying:</b> the cheap listing is used, but only its quantity (grab it soon, it may vanish).
        </li>
        <li>
          <b>Selling:</b> the low price is used as is (cautious).
        </li>
      </ul>
    ) : (
      <ul>
        <li>
          <b>Selling:</b> counted at most at the usual P75 <Money c={a.p75} />
          {sv.capped ? (
            <>
              {' '}
              (<Money c={sv.ah} /> after the {pctText(cutOf())} cut, not <Money c={sv.rawAh} />)
            </>
          ) : null}
          .
        </li>
        <li>
          <b>Buying:</b> listings above <Money c={BUY_TAIL_CAP * a.p75} /> are skipped; missing units are priced at the
          usual median.
        </li>
      </ul>
    )
  return (
    <div className="anomaly-box">
      <b>⚠ Unusual price</b> <Tip k="anomaly" />
      <br />
      Listed now:{' '}
      <b>
        <Money c={a.now} />
      </b>{' '}
      ({a.qty} listed{a.usualQty != null ? `, usually ~${Math.round(a.usualQty)}` : ''}) · {usual}:{' '}
      <b>
        <Money c={a.med} />
      </b>
      <div className="small">{ANOMALY_TEXT[a.kind]}.</div>
      <div className="small anomaly-treat">{treat}</div>
    </div>
  )
}

function ItemDetail({ id, cat }: { id: number; cat: Catalog }) {
  const { runs, viewMode: m } = useApp.getState()
  const [busy, setBusy] = useState(false)
  const src = source()
  const info = store.infos.get(id)
  const b = bulk(id)
  const sv = sellValue(cat, id)
  const series = priceSeries(store.rawHist.get(id)?.hourly)
  const st = priceStats(series)
  const daily = store.rawHist.get(id)?.daily ?? []
  const pct = (v: number) => `${v >= 0 ? '+' : '−'}${Math.abs(Math.round(v * 100))}%`
  const uses: ReactNode[] = []
  for (const rn of runs ?? []) {
    const label = `${profName(rn.profId)}${rn.relevel ? ' (re-level)' : ''}`
    const buy = rn.cost[m].ah.find((x) => x.id === id) ?? rn.cost[m].vendor.find((x) => x.id === id)
    if (buy)
      uses.push(
        <>
          {label}: buy <b>{buy.n}</b> for <Money c={buy.cost} />
        </>,
      )
    for (const s of rn.res[m].steps.filter(
      (s) => s.recipe.creates?.[0] === id || s.recipe.reagents.some(([r]) => r === id),
    ))
      uses.push(
        <>
          {label}: {s.recipe.creates?.[0] === id ? 'crafted' : 'used'} in step {s.from}–{s.to}{' '}
          <RecipeLink r={s.recipe} /> ({s.n} crafts, {fmtDuration(s.n * castOf(rn.cat, s.recipe).sec)})
        </>,
      )
    const left = rn.cost[m].left.find((l) => l.id === id)
    if (left)
      uses.push(
        <>
          {label}: <b>{left.qty}</b> left over → <Money c={left.total} />
        </>,
      )
  }
  const qty = (runs ?? []).reduce((a, rn) => a + (rn.cost[m].left.find((l) => l.id === id)?.qty ?? 0), 0) || 5
  const t = sv.hasAh ? sellThrough(id, qty, 24) : null
  const reopen = () => openItem(id)
  const loadHist = async () => {
    setBusy(true)
    store.history.delete(id)
    await loadHistory(src, [id], false)
    reopen()
  }
  const cheap = st ? cheapHours(series) : null
  const aucLine = itemName(cat, id).replace(/[\^;"]/g, '')
  return (
    <>
      <p>
        {info?.bop ? null : (
          <>
            <WatchStar id={id} cat={cat} label />{' '}
          </>
        )}
        <a href={`${WH_URL}/item=${id}`} target="_blank" rel="noopener">
          Open on Wowhead ↗
        </a>
        {info?.bop ? (
          <>
            {' '}
            <span className="tag">soulbound</span>
          </>
        ) : null}
      </p>
      <h3>
        Price <Tip k="lowestListing" />
      </h3>
      <AnomalyBox id={id} sv={sv} />
      {st ? (
        <>
          <dl className="kv">
            <dt>Now (lowest listing)</dt>
            <dd>
              <Money c={b && !b.stale ? b.price : st.now} />{' '}
              {priceAnomaly(id) ? null : st.now > st.p90 ? (
                <span className="tag warn">spike now</span>
              ) : st.now < st.p10 ? (
                <span className="tag good">bargain</span>
              ) : null}
            </dd>
            <dt>
              Median <Tip k="median" />
            </dt>
            <dd>
              <Money c={st.med} /> (now {pct(st.now / st.med - 1)})
            </dd>
            <dt>
              Cheap – expensive <Tip k="percentile" />
            </dt>
            <dd>
              <Money c={st.p10} /> – <Money c={st.p90} /> (P10–P90)
            </dd>
            <dt>
              Volatility <Tip k="volatility" />
            </dt>
            <dd>{Math.round(st.cv * 100)}%</dd>
            <dt>
              Trend <Tip k="trend" />
            </dt>
            <dd>
              {pct(st.trend)} (last 3 days vs {Math.round(st.days)} days)
            </dd>
            <dt>
              Best time of day <Tip k="bestTime" />
            </dt>
            <dd>
              {cheap
                ? `${String(cheap.from).padStart(2, '0')}–${String(cheap.to).padStart(2, '0')} h, ~${Math.round((1 - cheap.avg) * 100)}% cheaper`
                : 'no consistent pattern'}
            </dd>
          </dl>
          <SeriesChart series={series} st={st} label="Price" />
        </>
      ) : (
        <p className="muted">
          No price history collected for this item yet.{' '}
          {src.isStatic ? null : (
            <button type="button" className="secondary small-btn" disabled={busy} onClick={loadHist}>
              {busy ? 'Loading…' : 'Load 14-day history (3 API points)'}
            </button>
          )}
        </p>
      )}
      {daily.length >= 21 ? (
        <Facts
          className="long-term"
          items={[
            {
              label: `Long-term median (${daily.length} d)`,
              value: <Money c={medianOf(daily.map((d) => d.median))} />,
            },
            { label: 'Lowest day', value: <Money c={Math.min(...daily.map((d) => d.min))} /> },
            { label: 'Highest day', value: <Money c={Math.max(...daily.map((d) => d.max))} /> },
          ]}
        />
      ) : null}
      <h3>
        Selling <Tip k="sellThrough" />
      </h3>
      <dl className="kv">
        <dt>
          AH (after {pctText(cutOf())} cut) <Tip k="ahCut" />
        </dt>
        <dd>{sv.hasAh ? <Money c={sv.ah} /> : '—'}</dd>
        <dt>Vendor</dt>
        <dd>
          <Money c={sv.vendor} />
        </dd>
        {t && !t.noData ? (
          <>
            <dt>
              Sold per day <Tip k="soldPerDay" />
            </dt>
            <dd>
              ~{t.D >= 100 ? Math.round(t.D).toLocaleString('en-US') : t.D.toFixed(1)}{' '}
              {t.source === 'tracked' ? (
                <span className="tag good">tracked</span>
              ) : (
                <span className="tag">estimate ?</span>
              )}{' '}
              <Tip k="tracked" />
            </dd>
            <dt>{qty} listed now sell in 24 h</dt>
            <dd>
              <TurnBadge t={t} extra={{ ah: sv.ah, vendor: sv.vendor }} />
            </dd>
            <dt>
              Expired per day <Tip k="expired" />
            </dt>
            <dd>~{Math.round(t.expired ?? 0).toLocaleString('en-US')}</dd>
          </>
        ) : (
          <>
            <dt>Sales</dt>
            <dd className="muted">no sales data</dd>
          </>
        )}
        <dt>Listed now</dt>
        <dd>{b?.qty ?? 0} units</dd>
      </dl>
      <h3>
        Order book <Tip k="orderBook" />
      </h3>
      <OrderBook id={id} onLoaded={reopen} />
      {uses.length ? (
        <>
          <h3>In your calculation</h3>
          <ul>
            {uses.map((u, i) => (
              <li key={i}>{u}</li>
            ))}
          </ul>
        </>
      ) : null}
      <HouseCompare cat={cat} id={id} />
      <h3>Auctionator</h3>
      <textarea readOnly rows={2} value={`Item ${aucLine}^"${aucLine}";;;;;;;;;;;#;;${qty}`} />
    </>
  )
}
