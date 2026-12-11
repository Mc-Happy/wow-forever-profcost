// Watchlist tab: follow any AH item (gear included) – price now, change since added and over 24 h, usual price, trend,
// the alert rule, a status tag – with details (history chart, rule editor, order book) and the settings panel.
import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import type { Copper, PriceSummary } from '../../api/types'
import { HOUR, PROFESSIONS, WH_URL } from '../../domain/constants'
import { priceStats, type SeriesPoint } from '../../domain/stats'
import {
  houseLabel,
  houseOf,
  multiHouse,
  pickedHouse,
  primaryKey,
  skey,
  storeOfHouse,
  usableHouses,
} from '../../domain/houses'
import { store } from '../../domain/store'
import { parseItemRef, resolveRule, type Rule } from '../../domain/watch'
import { searchItems, type SearchHit, type WhSearchItem } from '../../domain/watchSearch'
import { loadHistory, loadInfos, loadProfession } from '../../services/loaders'
import { notifyPermission } from '../../services/notify'
import {
  checkWatch,
  defaultRule,
  loadWatchSummary,
  mergedHistory,
  seedHistory,
  tabNotifies,
  usualPrice,
} from '../../services/watch'
import { useApp } from '../../state/app'
import { source } from '../../state/source'
import { useWatch, wk, wkOf, type WatchItem } from '../../state/watch'
import { SeriesChart } from '../Chart'
import { fmtTime, Money } from '../format'
import { PctChip, Sparkline, WIcon } from '../primitives'
import { OrderBook } from '../sellCards'
import { useSortable } from '../useSortable'
import { ruleSummary, RuleEditor } from './RuleEditor'
import { WatchSettingsPanel } from './Settings'
import { addToWatch } from './WatchStar'
import { Empty, Insight, Notes } from '../blocks'

const WH_ITEM = (id: number) => `${WH_URL}/item=${id}`

function ItemCell({ it }: { it: WatchItem }) {
  return (
    <span className="nowrap">
      <WIcon icon={it.icon ?? store.infos.get(it.id)?.icon} />{' '}
      <a className={`q${it.quality}`} href={WH_ITEM(it.id)} target="_blank" rel="noopener" data-item={it.id}>
        {it.name}
      </a>
      {it.ah && it.ah !== primaryKey() ? <span className="tag">{houseOf(it.ah).name}</span> : null}
    </span>
  )
}

function Status({ price, qty, rule, usual }: { price: Copper; qty: number; rule: Rule; usual: Copper | null }) {
  if (qty <= 0) return <span className="tag bad">sold out</span>
  if (rule.target != null && price <= rule.target) return <span className="tag good">at target</span>
  if (usual && rule.belowUsualPct != null && price * 100 <= usual * (100 - rule.belowUsualPct))
    return <span className="tag good">bargain</span>
  if (usual && price >= usual * 1.3) return <span className="tag warn">pricey</span>
  return null
}

const pctOf = (now: number | null, then: number | null | undefined) => (now != null && then ? now / then - 1 : null)

function Search({ sum }: { sum: PriceSummary | null }) {
  const [q, setQ] = useState('')
  const [wh, setWh] = useState<WhSearchItem[]>([])
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')
  const [, setTick] = useState(0)
  const catalogsLoading = useRef(false)
  const src = source()
  const ref = parseItemRef(q)
  // names of crafted items: load every profession catalog once (cached by the backend / static files)
  const loadCatalogs = () => {
    if (catalogsLoading.current) return
    catalogsLoading.current = true
    void Promise.all(PROFESSIONS.map((p) => loadProfession(src, p.id).catch(() => null))).then(() =>
      setTick((x) => x + 1),
    )
  }
  const askWowhead = !src.isStatic && !ref && q.trim().length >= 3
  useEffect(() => {
    if (!askWowhead) return
    let alive = true
    const t = setTimeout(() => {
      src
        .getJSON<WhSearchItem[]>(`/wh/search?q=${encodeURIComponent(q.trim())}`)
        .then((r) => alive && setWh(Array.isArray(r) ? r : []))
        .catch(() => alive && setWh([]))
    }, 300)
    return () => {
      alive = false
      clearTimeout(t)
    }
  }, [q, askWowhead, src])
  const hits = ref ? [] : searchItems(q, sum, askWowhead ? wh : [], 12)
  const add = async (id: number, hit?: SearchHit) => {
    setBusy(true)
    try {
      if (!hit && !store.infos.has(id)) await loadInfos(src, [id])
      addToWatch(id, undefined, hit ? { name: hit.name, quality: hit.quality, icon: hit.icon } : {})
      const it = useWatch.getState().items.find((x) => x.id === id)
      setNote(`Added ${it?.name ?? `item ${id}`}${sum && !sum.items[id] ? ' – not on the AH right now' : ''}.`)
      setQ('')
      setOpen(false)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="watch-search">
      <input
        type="search"
        placeholder={src.isStatic ? 'Item name, ID or Wowhead link' : 'Search any item, or paste an ID / Wowhead link'}
        aria-label="Add an item"
        value={q}
        onFocus={() => {
          setOpen(true)
          loadCatalogs()
        }}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        onChange={(e) => {
          setQ(e.target.value)
          setOpen(true)
          setNote('')
        }}
        onKeyDown={(e) => {
          if (e.key !== 'Enter') return
          e.preventDefault()
          if (ref) void add(ref)
          else if (hits[0]) void add(hits[0].id, hits[0])
        }}
      />
      <button
        type="button"
        disabled={busy || (!ref && !hits.length)}
        onClick={() => (ref ? add(ref) : add(hits[0].id, hits[0]))}
      >
        Add
      </button>
      {note ? <span className="small muted">{note}</span> : null}
      {open && (ref || hits.length || q.trim().length >= 2) ? (
        <ul className="watch-hits" role="listbox">
          {ref ? (
            <li>
              <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => add(ref)}>
                Add item #{ref}
                {sum?.items[ref]?.quantity ? (
                  <span className="muted">
                    {' '}
                    · <Money c={sum.items[ref].price} />
                  </span>
                ) : (
                  <span className="muted"> · not listed now</span>
                )}
              </button>
            </li>
          ) : null}
          {hits.map((h) => (
            <li key={h.id}>
              <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => add(h.id, h)}>
                <WIcon icon={h.icon} /> <span className={`q${h.quality}`}>{h.name}</span>
                {h.listed && sum ? (
                  <span className="muted">
                    {' '}
                    · <Money c={sum.items[h.id].price} />
                  </span>
                ) : (
                  <span className="muted"> · not listed now</span>
                )}
              </button>
            </li>
          ))}
          {!ref && !hits.length ? (
            <li className="muted small">
              No known item matches.{' '}
              {src.isStatic
                ? 'Paste the item’s Wowhead link or ID instead (name search over every item needs the live backend).'
                : 'Try another spelling, or paste the Wowhead link.'}
            </li>
          ) : null}
        </ul>
      ) : null}
    </div>
  )
}

/**
 * Price history of an item at every auction house the chart shows: the houses the faction can use plus the house the
 * item is followed at. The solid line follows the picked house; the others are dashed (the followed house is marked,
 * its alerts and row numbers stay with it). Re-renders when the picker changes.
 */
function useHouseLines(id: number, mine: string) {
  const faction = useApp((s) => s.form.faction)
  useApp((s) => s.housesInfo) // re-render once the house list has loaded
  useApp((s) => s.houseVersion) // …and when the picked house changes
  const houses = usableHouses(faction).map((h) => h.key)
  if (!houses.includes(mine)) houses.push(mine)
  const keys = houses.join(',')
  const [, setRev] = useState(0)
  useEffect(() => {
    let alive = true
    void (async () => {
      const src = source()
      for (const key of keys.split(',')) {
        const st = storeOfHouse(key)
        if (st.rawHist.get(id)?.hourly?.length) continue
        // the backend's collected history first (0 points); else Undermine's (live only, cached by the backend)
        await loadHistory(src, [id], false, null, true, key).catch(() => null)
        if (!st.rawHist.get(id)?.hourly?.length && !src.isStatic) {
          st.history.delete(id)
          await loadHistory(src, [id], false, null, false, key).catch(() => null)
        }
      }
      if (alive) setRev((r) => r + 1)
    })()
    return () => {
      alive = false
    }
  }, [id, keys])
  const picked = pickedHouse().key
  const main = houses.includes(picked) ? picked : mine
  const line = (key: string): SeriesPoint[] =>
    mergedHistory(id, key === primaryKey() ? undefined : key).map((p) => ({ t: p[0] * 1000, p: p[1] }))
  const label = (key: string) => `${houseLabel(houseOf(key))}${key === mine && houses.length > 1 ? ' (alerts)' : ''}`
  return {
    main,
    series: line(main),
    name: label(main),
    compare: houses.filter((k) => k !== main).map((k) => ({ label: label(k), series: line(k) })),
  }
}

function Detail({ it, rule, defaults }: { it: WatchItem; rule: Rule; defaults: Rule }) {
  const setRule = useWatch((s) => s.setRule)
  const mine = it.ah || primaryKey()
  const otherHouse = mine !== pickedHouse().key
  const lines = useHouseLines(it.id, mine)
  const series = lines.series
  const st = priceStats(series)
  return (
    <div className="watch-detail">
      <div>
        <h4>Alert when</h4>
        <RuleEditor rule={it.rule} defaults={defaults} onChange={(r) => setRule(wk(it), r)} />
        <p className="small muted">Now: {ruleSummary(rule)}</p>
      </div>
      <div>
        <h4>Price history</h4>
        {st ? (
          <SeriesChart
            series={series}
            st={st}
            label="Price"
            name={multiHouse() ? lines.name : undefined}
            compare={lines.compare}
          />
        ) : (
          <Empty
            title={`${series.length} of 12 price points so far`}
            hint={
              source().isStatic
                ? 'Recorded on every new snapshot while a page is open.'
                : 'Recorded on every new snapshot (by the backend too when Web Push is on).'
            }
          />
        )}
      </div>
      <div>
        <h4>Order book</h4>
        {otherHouse ? (
          <Empty
            title={`Followed at ${houseOf(it.ah || primaryKey()).name}`}
            hint="Pick that auction house in the banner to see its order book."
          />
        ) : (
          <OrderBook id={it.id} />
        )}
      </div>
    </div>
  )
}

export function WatchTab() {
  const {
    items,
    settings,
    summary,
    summaries,
    lastCheck,
    lastSnapshot,
    checking,
    error,
    queued,
    focusId,
    focusAh,
    remove,
    set,
  } = useWatch()
  const [showSettings, setShowSettings] = useState(false)
  const [open, setOpen] = useState<Set<string>>(new Set())
  /** the summary of an item's house (the picked house's summary for primary items before the first check) */
  const sumFor = (it: WatchItem) => summaries[skey(it.ah || primaryKey())] ?? (it.ah ? null : summary)
  const [tick, setTick] = useState(0)
  const listRef = useRef<HTMLDivElement>(null)
  const src = source()
  // watch keys as one string: stable while only prices/states change
  const keys = useMemo(() => [...new Set(items.map(wk))].sort().join(','), [items])
  // backend history (when collected) and item info (icon, name for items added by id)
  useEffect(() => {
    if (!keys) return
    let alive = true
    void (async () => {
      // per auction house: its items' backend history
      const list = keys.split(',').map((k) => {
        const [id, ah] = k.split('@')
        return { id: Number(id), ah: ah || undefined }
      })
      const ids = [...new Set(list.map((x) => x.id))]
      for (const ah of new Set(list.map((x) => x.ah))) {
        const hid = list.filter((x) => x.ah === ah).map((x) => x.id)
        await loadHistory(src, hid, false, null, true, ah || primaryKey()).catch(() => null)
        void seedHistory(hid, undefined, ah) // items the backend has no history for yet (live only, a few per visit)
      }
      await loadInfos(src, ids)
      if (!alive) return
      const w = useWatch.getState()
      const patched = w.items.map((x) => {
        const info = store.infos.get(x.id)
        if (!info?.found) return x
        const name = x.name.startsWith('Item #') && info.name ? info.name : x.name
        const icon = x.icon ?? info.icon
        const quality = info.quality ?? x.quality
        return name !== x.name || icon !== x.icon || quality !== x.quality ? { ...x, name, icon, quality } : x
      })
      if (patched.some((x, i) => x !== w.items[i])) w.set({ items: patched })
      setTick((t) => t + 1)
    })()
    return () => {
      alive = false
    }
  }, [keys, src])
  useEffect(() => {
    if (!summary) void (items.length ? checkWatch() : loadWatchSummary())
  }, [summary, items.length])
  // notification click: open the item's row (adjust state while rendering), then scroll to it
  const focusKey = focusId ? wkOf(focusId, focusAh && focusAh !== primaryKey() ? focusAh : undefined) : null
  if (focusKey && !open.has(focusKey)) setOpen(new Set([...open, focusKey]))
  useEffect(() => {
    if (!focusKey) return
    set({ focusId: null, focusAh: undefined })
    requestAnimationFrame(() =>
      document.getElementById(`watch-row-${focusKey}`)?.scrollIntoView({ block: 'center', behavior: 'smooth' }),
    )
  }, [focusKey, set])
  useSortable(listRef, [items, summary, tick])
  const defs = defaultRule(settings)
  const perm = notifyPermission()
  const notifyState = !settings.notify
    ? { cls: '', txt: 'Notifications off' }
    : perm !== 'granted'
      ? { cls: 'bad', txt: 'Notifications blocked' }
      : tabNotifies()
        ? { cls: 'good', txt: `Notifying from this tab${settings.deliver === 'both' ? ' + push' : ''}` }
        : { cls: 'good', txt: 'Notifying by Web Push' }
  const toggle = (id: string) =>
    setOpen((o) => {
      const n = new Set(o)
      if (n.has(id)) n.delete(id)
      else n.add(id)
      return n
    })
  // "24 h ago" is measured from the latest snapshot
  const now = lastSnapshot ? Date.parse(lastSnapshot) : 0
  return (
    <div>
      <section className="block panel-head">
        <div className="ph-top">
          <h2>
            Watchlist{' '}
            <span data-tip="watch" className="info" tabIndex={0}>
              ⓘ
            </span>
          </h2>
          <div className="ph-actions">
            <button
              type="button"
              className="secondary"
              disabled={checking || !items.length}
              onClick={() => void checkWatch()}
            >
              {checking ? 'Checking…' : 'Check now'}
            </button>
            <button
              type="button"
              className={showSettings ? '' : 'secondary'}
              aria-expanded={showSettings}
              onClick={() => setShowSettings((v) => !v)}
            >
              ⚙ Settings
            </button>
          </div>
        </div>
        <p className="ph-desc">
          Follow any AH item, gear included, and get notified when its price drops or hits your target.
        </p>
        <div className="chip-row status-chips">
          <span className={`tag ${notifyState.cls}`}>{notifyState.txt}</span>
          {lastSnapshot ? <span className="small muted">AH snapshot {fmtTime(lastSnapshot)}</span> : null}
          {lastCheck ? (
            <span className="small muted">checked {fmtTime(new Date(lastCheck * 1000).toISOString())}</span>
          ) : null}
          {queued.length ? <span className="tag warn">{queued.length} held for quiet hours</span> : null}
        </div>
        <Search sum={summary} />
        {error ? (
          <Insight tone="bad" title="Check failed">
            {error}
          </Insight>
        ) : null}
      </section>
      {showSettings ? <WatchSettingsPanel /> : null}
      {items.length ? (
        <div ref={listRef} key={`watch-${settings.basisUnits}`}>
          <section className="block">
            <h2>
              Following <span className="small muted">· {items.length} items</span>
            </h2>
            <div className="scroll">
              <table className="watch-table">
                <thead>
                  <tr>
                    <th>Item</th>
                    <th
                      className="num"
                      data-tip-text="Lowest buyout in the latest snapshot (or the cheapest-N average, see settings)"
                    >
                      Now
                    </th>
                    <th className="num">Listed</th>
                    <th className="num" data-tip-text="Change since you added the item">
                      Since added
                    </th>
                    <th className="num">24 h</th>
                    <th
                      className="num"
                      data-tip-text="14-day median (backend history, else what this browser saw, else the recent median)"
                    >
                      Usual
                    </th>
                    <th>Trend</th>
                    <th>Alert when</th>
                    <th>Status</th>
                    <th aria-label="Remove" />
                  </tr>
                </thead>
                <tbody>
                  {items.map((it) => {
                    const rule = resolveRule(it.rule, defs)
                    const hist = mergedHistory(it.id, it.ah)
                    const sum = sumFor(it)
                    const cur = it.state?.price ?? (sum?.items[it.id]?.quantity ? sum.items[it.id].price : null)
                    // unknown until the first check (no summary and no state yet)
                    const known = !!sum || !!it.state
                    const qty = sum ? (sum.items[it.id]?.quantity ?? 0) : (it.state?.qty ?? 0)
                    const usual = usualPrice(it.id, sum, it.ah)
                    const dayAgo = [...hist].reverse().find((h) => h[0] * 1000 <= now - 24 * HOUR)
                    const key = wk(it)
                    const isOpen = open.has(key)
                    const series = hist.map((h) => ({ t: h[0] * 1000, p: h[1] }))
                    return (
                      <Fragment key={key}>
                        <tr id={`watch-row-${key}`}>
                          <td>
                            <button
                              type="button"
                              className="tm-toggle"
                              aria-expanded={isOpen}
                              aria-label={`Details for ${it.name}`}
                              onClick={() => toggle(key)}
                            >
                              {isOpen ? '▾' : '▸'}
                            </button>{' '}
                            <ItemCell it={it} />
                          </td>
                          <td className="num">{cur != null ? <Money c={cur} /> : <span className="muted">—</span>}</td>
                          <td className="num" data-v={qty}>
                            {known ? qty : '…'}
                          </td>
                          <td className="num" data-v={pctOf(cur, it.addedPrice) ?? 0}>
                            <PctChip v={pctOf(cur, it.addedPrice)} />
                          </td>
                          <td className="num" data-v={pctOf(cur, dayAgo?.[1]) ?? 0}>
                            <PctChip v={pctOf(cur, dayAgo?.[1])} />
                          </td>
                          <td className="num">
                            {usual != null ? <Money c={usual} /> : <span className="muted">—</span>}
                          </td>
                          <td>
                            <Sparkline series={series} />
                          </td>
                          <td className="small">{ruleSummary(rule)}</td>
                          <td>{known ? <Status price={cur ?? 0} qty={qty} rule={rule} usual={usual} /> : null}</td>
                          <td>
                            <button
                              type="button"
                              className="icon-btn watch-remove"
                              aria-label={`Stop following ${it.name}`}
                              data-tip-text="Stop following"
                              onClick={() => remove(key)}
                            >
                              ✕
                            </button>
                          </td>
                        </tr>
                        {isOpen ? (
                          <tr className="legacy-detail-row">
                            <td colSpan={10}>
                              <Detail it={it} rule={rule} defaults={defs} />
                            </td>
                          </tr>
                        ) : null}
                      </Fragment>
                    )
                  })}
                </tbody>
              </table>
            </div>
            <Notes
              open
              items={[
                'Prices come from the hourly AH snapshot.',
                'Items with random enchantments (“…of the Bear”) share one price across all variants.',
              ]}
            />
          </section>
        </div>
      ) : (
        <section className="block empty-state">
          <Empty
            title="Nothing on your watchlist yet"
            hint="Search above, paste a Wowhead link, or click ☆ in an item’s details. Then turn on notifications in ⚙ Settings."
          />
        </section>
      )}
    </div>
  )
}
