// Sell-through tab (replaces Market): search and filter a profession's products and materials, ranked by profit per
// day (margin × units you can realistically sell per day); a detail panel per item. Collector data, 0 API points.
import { useEffect, useMemo, useRef, useState } from 'react'
import { useHouseReload } from '../useHouseReload'
import { betterAt, crossRows, houseQuotes, type CrossRow, type HouseQuote } from '../../domain/compare'
import { houseLabel, pickedHouse, usableHouses } from '../../domain/houses'
import { LEGACY_PROFS } from '../../domain/legacy'
import { profName } from '../../domain/names'
import { DEFAULT_FILTER, filterRows, sellerRows, type SellerFilter, type SellerRow } from '../../domain/sellers'
import { store } from '../../domain/store'
import { loadBooks } from '../../services/loaders'
import { loadSellersTab, type SellersData } from '../../services/tabs'
import { normalizeForm, useApp } from '../../state/app'
import { charSkill, useCharacter } from '../../state/character'
import { source } from '../../state/source'
import { ls } from '../../state/storage'
import { TurnBadge } from '../cards'
import { fmtRate, Money } from '../format'
import { AnomalyTag, RangeStrip, Tip, WIcon } from '../primitives'
import { SellerDetail } from './Detail'
import { NumberInput } from '../NumberInput'
import { Empty } from '../blocks'

const OPT_KEY = 'profcost.sellers'
type ProfSel = number | 'all'

interface Opts {
  prof: ProfSel
  /** skill cap per profession key ('all' included); missing = character's skill, else 300 */
  caps: Record<string, number>
  windowH: number
  filter: Omit<SellerFilter, 'query'>
}

const loadOpts = (form: { prof: number }): Opts => {
  const o = ls.json<Partial<Opts>>(OPT_KEY, {})
  const prof: ProfSel =
    o.prof === 'all' || (LEGACY_PROFS as readonly number[]).includes(Number(o.prof))
      ? (o.prof as ProfSel)
      : (LEGACY_PROFS as readonly number[]).includes(form.prof)
        ? form.prof
        : LEGACY_PROFS[0]
  const { query: _q, ...f } = DEFAULT_FILTER
  return { prof, caps: o.caps ?? {}, windowH: o.windowH === 48 ? 48 : 24, filter: { ...f, ...(o.filter ?? {}) } }
}

type SortKey = 'profit' | 'margin' | 'you' | 'sell' | 'price' | 'name'
const SORTS: Record<SortKey, (r: SellerRow) => number | string> = {
  profit: (r) => (Number.isFinite(r.profitPerDay) ? r.profitPerDay : -Infinity),
  margin: (r) => (Number.isFinite(r.margin) ? r.margin : -Infinity),
  you: (r) => r.perDay,
  sell: (r) => r.t.pct,
  price: (r) => r.vs ?? 0,
  name: (r) => r.name.toLowerCase(),
}

function Th({
  k,
  sort,
  setSort,
  children,
  num = true,
  tip,
}: {
  k: SortKey
  sort: { k: SortKey; dir: 1 | -1 }
  setSort: (s: { k: SortKey; dir: 1 | -1 }) => void
  children: React.ReactNode
  num?: boolean
  tip?: string
}) {
  const on = sort.k === k
  return (
    <th className={num ? 'num' : undefined} aria-sort={on ? (sort.dir < 0 ? 'descending' : 'ascending') : 'none'}>
      <button
        type="button"
        className="st-sort"
        onClick={() => setSort({ k, dir: on ? (-sort.dir as 1 | -1) : k === 'name' ? 1 : -1 })}
      >
        {children}
        <span className="st-arrow" aria-hidden="true">
          {on ? (sort.dir < 0 ? '▾' : '▴') : ''}
        </span>
      </button>
      {tip ? <Tip k={tip} /> : null}
    </th>
  )
}

function Row({
  r,
  max,
  selected,
  onSelect,
  better,
}: {
  r: SellerRow
  max: number
  selected: boolean
  onSelect: () => void
  /** undefined = single house (no column); null = the picked house is best */
  better?: HouseQuote | null
}) {
  const product = r.kind === 'product'
  const ppd = r.profitPerDay
  const w = Number.isFinite(ppd) && ppd > 0 && max > 0 ? Math.max(2, (ppd / max) * 100) : 0
  return (
    <tr className={selected ? 'st-row sel' : 'st-row'} onClick={onSelect} aria-selected={selected}>
      <td>
        <button type="button" className="linkish st-name" onClick={onSelect}>
          <WIcon icon={store.infos.get(r.id)?.icon} /> {r.name}
        </button>{' '}
        {product ? null : <span className="tag">material</span>}
        {r.aboveCap ? <span className="tag warn">needs {r.learn}</span> : null}
        {r.favor != null ? <span className="tag">{r.favor} favor</span> : null}
        {r.anomaly ? (
          <AnomalyTag id={r.id} side="sell" />
        ) : r.signal === 'bargain' ? (
          <span className="tag good">▼ bargain</span>
        ) : r.signal === 'spike' ? (
          <span className="tag warn">▲ spike</span>
        ) : null}
      </td>
      <td className="num st-profit">
        {Number.isFinite(ppd) ? <Money c={ppd} signed={product} profit /> : <span className="tag bad">no price</span>}
        <span className="st-bar" aria-hidden="true">
          <span style={{ width: `${w}%` }} />
        </span>
      </td>
      <td className="num">{Number.isFinite(r.margin) ? <Money c={r.margin} signed={product} profit /> : '—'}</td>
      <td className="num" title="you can sell / all sellers together, per day">
        <b>~{fmtRate(r.perDay)}</b>{' '}
        <span className="muted small">
          of {fmtRate(r.t.D)}
          {r.t.source === 'tracked' ? '' : '?'}
        </span>
      </td>
      <td className="num" onClick={(e) => e.stopPropagation()}>
        <TurnBadge t={r.t} extra={{ ah: r.sv.ah, price: r.net, vendor: r.sv.vendor }} />
      </td>
      <td className="num" onClick={(e) => e.stopPropagation()}>
        {r.st ? <RangeStrip st={r.st} /> : <span className="muted">—</span>}
      </td>
      {better !== undefined ? (
        <td className="num">
          {better ? (
            <span
              className="tag good"
              title={`${houseLabel(better.house)}: ${better.net} c net per unit after its cut, ~${fmtRate(better.perDay)} you can sell per day`}
            >
              {better.house.name} <Money c={better.net - r.net} signed profit />
            </span>
          ) : (
            <span className="muted">—</span>
          )}
        </td>
      ) : null}
    </tr>
  )
}

/** Buy at one house, sell at the other (Sell-through → Cross-house). */
function CrossTable({
  rows,
  names,
  onSelect,
}: {
  rows: CrossRow[]
  names: Map<number, string>
  onSelect: (id: number) => void
}) {
  if (!rows.length)
    return (
      <Empty
        title="No cross-house deal right now"
        hint="Nothing is cheaper at one house than it nets at the other. Check after the next snapshot."
      />
    )
  return (
    <div className="scroll">
      <table className="nosort st-table" id="crossTable">
        <thead>
          <tr>
            <th>Item</th>
            <th>Buy at</th>
            <th>Sell at</th>
            <th className="num">Buy / unit</th>
            <th className="num">Net / unit</th>
            <th className="num">Margin</th>
            <th className="num">Units / day</th>
            <th className="num">
              Profit / day <Tip k="crossHouse" />
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((x) => (
            <tr key={`${x.id}-${x.buy.key}-${x.sell.key}`} className="st-row" onClick={() => onSelect(x.id)}>
              <td>
                <button type="button" className="linkish st-name">
                  <WIcon icon={store.infos.get(x.id)?.icon} /> {names.get(x.id) ?? x.id}
                </button>
              </td>
              <td>{houseLabel(x.buy)}</td>
              <td>{houseLabel(x.sell)}</td>
              <td className="num">
                <Money c={x.buyUnit} />
                <span className="muted small"> ×{x.buyable}</span>
              </td>
              <td className="num">
                <Money c={x.sellNet} />
              </td>
              <td className="num">
                <Money c={x.margin} signed profit />
              </td>
              <td className="num">
                ~{fmtRate(x.perDay)}
                {x.estimated ? (
                  <span
                    className="est-mark"
                    data-tip-text="Estimated from hourly totals – not tracked long enough for an exact sales count"
                  >
                    est.
                  </span>
                ) : null}
              </td>
              <td className="num">
                <Money c={x.profitPerDay} profit />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

export function SellersTab() {
  const form = useApp((s) => s.form)
  const busy = useApp((s) => s.busy)
  const dataVersion = useApp((s) => s.dataVersion)
  const [o, setO] = useState<Opts>(() => loadOpts(form))
  const [query, setQuery] = useState('')
  const [data, setData] = useState<{ key: string; d: SellersData } | null>(null)
  const char = useCharacter((c) => c.char) // the hero's character sets the default skill cap per profession
  const [sel, setSel] = useState<number | 'none' | null>(null)
  const [sort, setSort] = useState<{ k: SortKey; dir: 1 | -1 }>({ k: 'profit', dir: -1 })
  const [showNoData, setShowNoData] = useState(false)
  const [view, setView] = useState<'items' | 'cross'>('items')
  const detailRef = useRef<HTMLDivElement>(null)
  const wanted = useRef<string | null>(null) // the latest load asked for: older ones finishing late are dropped
  const save = (n: Opts) => {
    setO(n)
    ls.set(OPT_KEY, JSON.stringify(n))
  }
  const profKey = String(o.prof)
  const profs = o.prof === 'all' ? [...LEGACY_PROFS] : [o.prof]
  const charCap = o.prof === 'all' ? undefined : (charSkill(char, profName(o.prof)) ?? undefined)
  const cap = o.caps[profKey] ?? charCap ?? 300

  const load = async (ps: number[], key: string) => {
    wanted.current = key
    useApp.getState().set({ busy: true })
    try {
      const d = await loadSellersTab(source(), normalizeForm(useApp.getState().form), ps, (m) =>
        useApp.getState().setStatus(m),
      )
      if (wanted.current !== key) return
      setData({ key, d })
      useApp.getState().setStatus('')
    } catch (e) {
      console.error(e)
      useApp.getState().setStatus((e as Error).message, true)
    } finally {
      useApp.getState().set({ busy: false })
    }
  }
  useHouseReload(() => load(profs, profKey), !!data)
  // load on the first visit (deferred: StrictMode's double mount must not load twice); profession changes load from
  // the select's handler
  useEffect(() => {
    const id = setTimeout(() => void load(profs, profKey))
    return () => clearTimeout(id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const rows = useMemo(
    () =>
      data && data.key === profKey ? sellerRows(data.d.cat, form, data.d.groups, { cap, windowH: o.windowH }) : [],
    // dataVersion: market data in the store changed
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [data, profKey, cap, o.windowH, form.faction, form.travel, dataVersion],
  )
  const { shown, noData } = useMemo(() => filterRows(rows, { ...o.filter, query }), [rows, o.filter, query])
  // other auction houses the faction can use: where each item sells better, and buy-here-sell-there rows
  const multi = usableHouses(form.faction).length > 1
  const better = useMemo(
    () =>
      multi && data && data.key === profKey
        ? new Map(shown.map((r) => [r.id, betterAt(houseQuotes(data.d.cat, r.id, o.windowH))]))
        : null,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [multi, shown, o.windowH, dataVersion],
  )
  const cross = useMemo(
    () =>
      multi && view === 'cross' && data && data.key === profKey
        ? crossRows(
            data.d.cat,
            rows.filter((r) => !query || r.name.toLowerCase().includes(query.toLowerCase())).map((r) => r.id),
            o.windowH,
          )
        : [],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [multi, view, rows, query, o.windowH, dataVersion],
  )
  const names = useMemo(() => new Map(rows.map((r) => [r.id, r.name])), [rows])
  const loadCrossBooks = async () => {
    const ids = [...new Set(cross.slice(0, 30).map((x) => x.id))]
    useApp.getState().set({ busy: true })
    try {
      for (const h of usableHouses(form.faction)) await loadBooks(source(), ids, false, null, h.key)
      useApp.getState().bump()
    } finally {
      useApp.getState().set({ busy: false })
    }
  }
  const sorted = useMemo(() => {
    const f = SORTS[sort.k]
    return [...shown].sort((a, b) => {
      const x = f(a)
      const y = f(b)
      const c = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y))
      return c * sort.dir
    })
  }, [shown, sort])
  const selRow = sel === 'none' ? null : (rows.find((r) => r.id === sel) ?? sorted[0] ?? null)
  const max = Math.max(0, ...shown.map((r) => (Number.isFinite(r.profitPerDay) ? r.profitPerDay : 0)))
  const best = shown.reduce<SellerRow | null>(
    (a, r) => (Number.isFinite(r.profitPerDay) && (!a || r.profitPerDay > a.profitPerDay) ? r : a),
    null,
  )
  const top5 = [...shown]
    .filter((r) => Number.isFinite(r.profitPerDay) && r.profitPerDay > 0)
    .sort((a, b) => b.profitPerDay - a.profitPerDay)
    .slice(0, 5)
    .reduce((a, r) => a + r.profitPerDay, 0)
  const tracked = rows.filter((r) => !r.aboveCap && r.t.source === 'tracked').length
  const estimated = rows.filter((r) => !r.aboveCap && r.t.source === 'estimate').length
  const none = rows.filter((r) => !r.aboveCap && r.noData).length
  const select = (id: number) => {
    setSel(id)
    if (window.matchMedia?.('(max-width: 1100px)').matches)
      requestAnimationFrame(() => detailRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }))
  }
  const setF = (patch: Partial<Opts['filter']>) => save({ ...o, filter: { ...o.filter, ...patch } })

  return (
    <>
      <section className="block panel-head st-filters">
        <div className="ph-top">
          <h2>Sell-through</h2>
          <input
            type="search"
            className="st-search"
            placeholder="Search an item…"
            aria-label="Search an item"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <div className="ph-actions">
            <button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={() => {
                for (const id of rows.map((r) => r.id)) {
                  store.rawHist.delete(id)
                  store.history.delete(id)
                  store.tracked.delete(id)
                }
                void load(profs, profKey)
              }}
            >
              Refresh
            </button>
          </div>
        </div>
        <div className="ph-fields">
          <label>
            Profession{' '}
            <select
              value={profKey}
              onChange={(e) => {
                const prof: ProfSel = e.target.value === 'all' ? 'all' : Number(e.target.value)
                setSel(null)
                save({ ...o, prof })
                void load(prof === 'all' ? [...LEGACY_PROFS] : [prof], String(prof))
              }}
            >
              {LEGACY_PROFS.map((p) => (
                <option key={p} value={p}>
                  {profName(p)}
                </option>
              ))}
              <option value="all">All professions</option>
            </select>
          </label>
          <label>
            Skill cap{' '}
            <NumberInput
              min={1}
              max={300}
              value={cap}
              onChange={(e) =>
                save({ ...o, caps: { ...o.caps, [profKey]: Math.max(1, Math.min(300, Number(e.target.value) || 1)) } })
              }
            />
            {charCap != null && o.caps[profKey] == null ? <span className="small muted">your character</span> : null}
          </label>
          <label>
            Sell window{' '}
            <select value={o.windowH} onChange={(e) => save({ ...o, windowH: Number(e.target.value) })}>
              <option value={24}>24 h</option>
              <option value={48}>48 h</option>
            </select>
          </label>
          <label>
            Min sold / day{' '}
            <NumberInput
              min={0}
              step={0.5}
              value={o.filter.minSold}
              onChange={(e) => setF({ minSold: Math.max(0, Number(e.target.value) || 0) })}
            />
          </label>
          <div className="fchips" role="radiogroup" aria-label="Kind">
            {(
              [
                ['all', 'All'],
                ['product', 'Crafted'],
                ['material', 'Materials'],
              ] as const
            ).map(([k, label]) => (
              <label key={k} className="fchip">
                <input type="radio" name="stKind" checked={o.filter.kind === k} onChange={() => setF({ kind: k })} />
                {label}
              </label>
            ))}
          </div>
          <label className="switch">
            <input
              type="checkbox"
              checked={o.filter.profitable}
              onChange={(e) => setF({ profitable: e.target.checked })}
            />
            <span className="sw" />
            Profitable only
          </label>
          <label className="switch" data-tip="spike">
            <input type="checkbox" checked={o.filter.bargains} onChange={(e) => setF({ bargains: e.target.checked })} />
            <span className="sw" />
            Bargains now
          </label>
          <label className="switch">
            <input
              type="checkbox"
              checked={o.filter.noCooldown}
              onChange={(e) => setF({ noCooldown: e.target.checked })}
            />
            <span className="sw" />
            No cooldown
          </label>
        </div>
      </section>

      {data && data.key === profKey ? (
        <>
          <div className="st-summary" aria-live="polite">
            <div className="st-kpi">
              <div className="st-kpi-label">Best seller</div>
              <div className="st-kpi-value">{best ? best.name : '—'}</div>
              <div className="st-kpi-sub">
                {best ? (
                  <>
                    <Money c={best.profitPerDay} signed={best.kind === 'product'} profit /> / day
                  </>
                ) : (
                  'nothing matches'
                )}
              </div>
            </div>
            <div className="st-kpi">
              <div className="st-kpi-label">
                Top 5 together <Tip k="profitPerDay" />
              </div>
              <div className="st-kpi-value">
                <Money c={top5} profit /> / day
              </div>
              <div className="st-kpi-sub">if you keep all five posted</div>
            </div>
            <div className="st-kpi">
              <div className="st-kpi-label">Shown</div>
              <div className="st-kpi-value">{shown.length}</div>
              <div className="st-kpi-sub">
                {query
                  ? `matching “${query}”`
                  : `${profKey === 'all' ? 'all professions' : profName(Number(profKey))}, skill ≤ ${cap}`}
              </div>
            </div>
            <div className="st-kpi">
              <div className="st-kpi-label">
                Sales data <Tip k="tracked" />
              </div>
              <div className="st-kpi-value">
                {tracked} <span className="st-kpi-unit">tracked</span> · {estimated}{' '}
                <span className="st-kpi-unit">estimated</span>
              </div>
              <div className="st-kpi-sub">{none} without data yet</div>
            </div>
          </div>

          <div className={selRow ? 'st-layout' : 'st-layout solo'}>
            <section className="block st-list">
              {multi ? (
                <div className="fchips st-view" role="radiogroup" aria-label="View">
                  <label className="fchip">
                    <input type="radio" name="stView" checked={view === 'items'} onChange={() => setView('items')} />
                    Items at {pickedHouse().name}
                  </label>
                  <label className="fchip">
                    <input type="radio" name="stView" checked={view === 'cross'} onChange={() => setView('cross')} />
                    Cross-house
                  </label>
                  {view === 'cross' ? (
                    <button
                      type="button"
                      className="secondary small"
                      disabled={busy || !cross.length}
                      onClick={() => void loadCrossBooks()}
                    >
                      Check order books (top 30)
                    </button>
                  ) : null}
                </div>
              ) : null}
              {multi && view === 'cross' ? (
                <CrossTable rows={cross} names={names} onSelect={select} />
              ) : sorted.length ? (
                <div className="scroll">
                  <table className="nosort st-table">
                    <thead>
                      <tr>
                        <Th k="name" sort={sort} setSort={setSort} num={false}>
                          Item
                        </Th>
                        <Th k="profit" sort={sort} setSort={setSort} tip="profitPerDay">
                          Profit / day
                        </Th>
                        <Th k="margin" sort={sort} setSort={setSort}>
                          Margin
                        </Th>
                        <Th k="you" sort={sort} setSort={setSort} tip="youPerDay">
                          Sales / day
                        </Th>
                        <Th k="sell" sort={sort} setSort={setSort} tip="sellThrough">
                          Sells {o.windowH} h
                        </Th>
                        <Th k="price" sort={sort} setSort={setSort} tip="percentile">
                          Price
                        </Th>
                        {better ? (
                          <th className="num">
                            Better at <Tip k="betterAt" />
                          </th>
                        ) : null}
                      </tr>
                    </thead>
                    <tbody>
                      {sorted.map((r) => (
                        <Row
                          key={r.id}
                          r={r}
                          max={max}
                          selected={selRow?.id === r.id}
                          onSelect={() => select(r.id)}
                          better={better ? (better.get(r.id) ?? null) : undefined}
                        />
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <Empty
                  title={query ? `No item matching “${query}”` : 'Nothing matches these filters'}
                  hint={query ? undefined : 'Try turning off “Profitable only” or lowering “Min sold / day”.'}
                />
              )}
              {noData.length ? (
                <details className="st-nodata" open={showNoData} onToggle={(e) => setShowNoData(e.currentTarget.open)}>
                  <summary>No sales data yet ({noData.length})</summary>
                  <p className="small muted">Not seen often enough yet to tell how fast they sell.</p>
                  <ul className="st-chips">
                    {noData.map((r) => (
                      <li key={r.id}>
                        <button type="button" className="fchip-btn" onClick={() => select(r.id)}>
                          <WIcon icon={store.infos.get(r.id)?.icon} /> {r.name}
                        </button>
                      </li>
                    ))}
                  </ul>
                </details>
              ) : null}
            </section>
            <div className="st-side" ref={detailRef}>
              {selRow ? (
                <SellerDetail
                  key={selRow.id}
                  cat={data.d.cat}
                  row={selRow}
                  windowH={o.windowH}
                  onClose={() => setSel('none')}
                />
              ) : null}
            </div>
          </div>
        </>
      ) : busy ? null : (
        <Empty title="Loading market data…" />
      )}
    </>
  )
}
