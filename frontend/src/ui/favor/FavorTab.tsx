// Merchant favor planner: cost per favor for every Waylaid Crate, the cheapest plan for a favor target, shopping list.
import { useRef, useState } from 'react'
import { useHouseReload } from '../useHouseReload'
import { auctionatorEntries } from '../../domain/auctionator'
import {
  curveNext,
  FAVOR_CAT,
  FAVOR_CRATES,
  FAVOR_REPORTED,
  FAVOR_SILVER,
  FAVOR_TIERS,
  favorCurve,
  favorCurves,
  favorOpts,
  favorPlan,
  favorRanking,
  favorValues,
  PERF_BONUS_PER_RANK,
  type FavorOpts,
  type FavorPlan,
  type FavorTier,
  type FavorValues,
} from '../../domain/favor'
import { fmtQty, itemName } from '../../domain/names'
import { priceSeries, priceStats, recentSeries } from '../../domain/stats'
import { store } from '../../domain/store'
import { loadFavor } from '../../services/tabs'
import { useApp } from '../../state/app'
import { ls } from '../../state/storage'
import { source } from '../../state/source'
import { companion } from '../Companion'
import { Money } from '../format'
import { copyText, ItemLink, More, WIcon } from '../primitives'
import { ItemPriceChart, PriceSection } from '../priceCards'
import { useSortable } from '../useSortable'
import { NumberInput } from '../NumberInput'
import { Empty, Insight, Notes } from '../blocks'

const FAVOR_KEY = 'profcost.favorValues'
const FAVOR_OPTS_KEY = 'profcost.favorOpts'
const icon = (id: number) => <WIcon icon={store.infos.get(id)?.icon} />

/** Price card (hover a Crate or Fill / item price): this buy from the order book + 14-day lowest-listing chart. */
function FavorPriceCard({ id, qty }: { id: number; qty: number }) {
  const cv = favorCurve(id)
  const buy = curveNext(cv, 0, qty)
  const name = itemName(FAVOR_CAT, id)
  const isCrate = FAVOR_CRATES.some((c) => c.id === id)
  const avg = buy.noPrice ? null : buy.cost / qty
  const series = recentSeries(priceSeries(store.rawHist.get(id)?.hourly), 14)
  const st = priceStats(series)
  return (
    <>
      <h4>
        {icon(id)}
        {name}
      </h4>
      <div className="small muted pc-sub">
        {isCrate ? 'Empty crate' : `Fill ingredient · ${qty} per crate`} · AH order book now
      </div>
      <table className="it-kv">
        <tbody>
          {buy.noPrice ? (
            <tr>
              <td>Listed</td>
              <td className="muted">not enough listed ({cv.depth})</td>
            </tr>
          ) : (
            <>
              <tr>
                <td>Per item</td>
                <td>
                  <b>
                    <Money c={avg} />
                  </b>
                  {qty > 1 ? (
                    <>
                      {' '}
                      <span className="small muted">avg of the {qty} cheapest</span>
                    </>
                  ) : null}
                </td>
              </tr>
              {qty > 1 ? (
                <tr>
                  <td>{isCrate ? 'Total' : 'One crate'}</td>
                  <td>
                    <Money c={buy.cost} />{' '}
                    <span className="small muted">
                      {qty}× · <Money c={cv.lv[0].p} /> → <Money c={buy.maxUnit} />
                    </span>
                  </td>
                </tr>
              ) : null}
              <tr>
                <td>Listed</td>
                <td>
                  {cv.depth.toLocaleString('en-US')}{' '}
                  <span className="small muted">
                    in {cv.lv.length} auction{cv.lv.length === 1 ? '' : 's'}
                    {cv.lv.length ? (
                      <>
                        , up to <Money c={cv.lv[cv.lv.length - 1].p} />
                      </>
                    ) : null}
                  </span>
                </td>
              </tr>
            </>
          )}
        </tbody>
      </table>
      <div className="it-sec">
        <div className="it-k">Lowest listing · last 14 days{st ? ' · band = usual range (P10–P90)' : ''}</div>
        {series.length > 1 ? (
          <ItemPriceChart series={series} st={st} name={name} avg={avg} />
        ) : (
          <p className="small muted">No price history yet – the market collector is still gathering it.</p>
        )}
      </div>
      <div className="it-sec">
        <PriceSection cat={FAVOR_CAT} id={id} />
      </div>
    </>
  )
}

/** Cells with data-fv-tip="id:qty" show the price card in the companion tooltip. */
const tipHandlers = {
  onMouseMove: (e: React.MouseEvent) => companion.move(e.clientX, e.clientY),
  onMouseOver: (e: React.MouseEvent) => {
    const c = (e.target as Element).closest?.('[data-fv-tip]') as HTMLElement | null
    if (!c) return
    const [id, q] = (c.dataset.fvTip as string).split(':').map(Number)
    companion.show(`fv:${c.dataset.fvTip}`, () => <FavorPriceCard id={id} qty={q} />, 'fv-card', {
      x: e.clientX,
      y: e.clientY,
    })
  },
  onMouseOut: (e: React.MouseEvent) => {
    const c = (e.target as Element).closest?.('[data-fv-tip]')
    if (c && !c.contains(e.relatedTarget as Node)) companion.hide()
  },
  onFocus: (e: React.FocusEvent) => {
    const c = (e.target as Element).closest?.('[data-fv-tip]') as HTMLElement | null
    if (!c) return
    const r = c.getBoundingClientRect()
    const [id, q] = (c.dataset.fvTip as string).split(':').map(Number)
    companion.show(`fv:${c.dataset.fvTip}`, () => <FavorPriceCard id={id} qty={q} />, 'fv-card', {
      x: r.left,
      y: r.bottom - 16,
    })
  },
  onBlur: (e: React.FocusEvent) => {
    if ((e.target as Element).closest?.('[data-fv-tip]')) companion.hide()
  },
}

function Ranking({ o, vals, level }: { o: FavorOpts; vals: FavorValues; level: number }) {
  const curves = favorCurves()
  const rank = favorRanking({ level, bonus: o.bonus, locked: o.locked }, vals, curves)
  const cat = FAVOR_CAT
  return (
    <section className="block">
      <h2>
        Cost per favor{' '}
        <span className="small muted">
          · first crate of each type at today's lowest listings · Performance Bonus {o.bonus}/3 (×
          {(1 + PERF_BONUS_PER_RANK * o.bonus).toFixed(2)} expected favor)
        </span>
      </h2>
      <div className="scroll">
        <table className="fv-table">
          <thead>
            <tr>
              <th>Crate</th>
              <th>Cheapest fill</th>
              <th className="num">Favor</th>
              <th className="num">Crate</th>
              <th className="num">Fill</th>
              <th
                className="num"
                data-tip-text="AH price of one unit of the cheapest fill ingredient (average over the units one crate needs, cheapest listings first). Hover a price for its 14-day chart."
              >
                Fill / item
              </th>
              <th className="num">Silver back</th>
              <th className="num">Net</th>
              <th className="num" data-dir="asc">
                Cost / favor
              </th>
              <th
                className="num"
                data-tip-text="How many crates of this type you can do before the cost per favor gets 10% worse (the cheap listings run out)"
              >
                At this price
              </th>
            </tr>
          </thead>
          <tbody>
            {rank.map(({ c, f, s, depth, ok, locked }) => {
              const an = s && (curves.get(s.fill.id)?.anomaly || curves.get(c.id)?.anomaly)
              return (
                <tr key={c.id} className={ok ? '' : 'fv-off'}>
                  <td data-v={c.short.toLowerCase()}>
                    {icon(c.id)}
                    <ItemLink cat={cat} id={c.id} label={c.short} ownIcon />
                    {locked ? (
                      <>
                        {' '}
                        <span className="tag warn" data-tip-text={`Needs level ${c.reqLevel}`}>
                          level {c.reqLevel}
                        </span>
                      </>
                    ) : null}
                  </td>
                  <td data-v={s ? itemName(cat, s.fill.id).toLowerCase() : 'zzz'}>
                    {s ? (
                      <More
                        detail={
                          <>
                            <b>Fill options (one crate):</b>
                            {s.opts.map((x) => (
                              <span key={x.id}>
                                <br />
                                {x === s.fill ? (
                                  <b>
                                    {x.q}× {itemName(cat, x.id)}: <Money c={x.cost} />{' '}
                                    <span className="muted">
                                      (<Money c={x.cost / x.q} /> each)
                                    </span>
                                  </b>
                                ) : (
                                  <>
                                    {x.q}× {itemName(cat, x.id)}: <Money c={x.cost} />{' '}
                                    <span className="muted">
                                      (<Money c={x.cost / x.q} /> each)
                                    </span>
                                  </>
                                )}
                              </span>
                            ))}
                            {s.opts.length < c.options.length ? (
                              <>
                                <br />
                                <span className="muted">
                                  {c.options.length - s.opts.length} option(s) not listed in that quantity
                                </span>
                              </>
                            ) : null}
                          </>
                        }
                      >
                        {icon(s.fill.id)}
                        {s.fill.q}× <ItemLink cat={cat} id={s.fill.id} ownIcon />
                      </More>
                    ) : (
                      <span className="muted">not listed</span>
                    )}
                    {an ? (
                      <span
                        className="tag warn"
                        data-tip-text={
                          an.kind === 'low'
                            ? 'Listed far below its usual price – a bargain, or a few units that will be gone soon'
                            : an.kind === 'high'
                              ? 'Listed far above its usual price'
                              : 'Far fewer listed than usual'
                        }
                      >
                        unusual price
                      </span>
                    ) : null}
                  </td>
                  <td className="num" data-v={f.eff}>
                    {fmtQty(f.eff)}
                    {o.bonus ? (
                      <>
                        {' '}
                        <span className="small muted">({f.base})</span>
                      </>
                    ) : null}
                  </td>
                  <td
                    className={`num${s ? ' fv-tip' : ''}`}
                    {...(s ? { 'data-fv-tip': `${c.id}:1`, tabIndex: 0 } : {})}
                  >
                    <Money c={s ? s.crate.cost : null} />
                  </td>
                  <td className="num">
                    <Money c={s ? s.fill.cost : null} />
                  </td>
                  <td
                    className={`num${s ? ' fv-tip' : ''}`}
                    data-v={s ? s.fill.cost / s.fill.q : 1e15}
                    {...(s ? { 'data-fv-tip': `${s.fill.id}:${s.fill.q}`, tabIndex: 0 } : {})}
                  >
                    <Money c={s ? s.fill.cost / s.fill.q : null} />
                  </td>
                  <td className="num">
                    <Money c={f.silver} />
                  </td>
                  <td className="num">
                    <Money c={s ? s.net : null} />
                  </td>
                  <td className="num" data-v={s ? s.per : 1e15}>
                    <b>
                      <Money c={s ? s.per : null} />
                    </b>
                  </td>
                  <td className="num" data-v={depth}>
                    {s ? depth : '—'}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      <Notes
        items={[
          <>
            Net = crate + fill − silver back (≈ <Money c={FAVOR_SILVER} /> per favor point).
          </>,
          o.locked ? null : `Crates above level ${level} are greyed out and left out of the plan.`,
          'Favor in brackets = base value before the Performance Bonus.',
        ]}
      />
    </section>
  )
}

function PlanSection({ o, plan, faction }: { o: FavorOpts; plan: FavorPlan; faction: string }) {
  const ta = useRef<HTMLTextAreaElement>(null)
  const btn = useRef<HTMLButtonElement>(null)
  const cat = FAVOR_CAT
  const aucRows = plan.items
    .filter((x) => x.n > 0)
    .map((x) => ({ name: itemName(cat, x.id), qty: x.n, max: x.max }))
    .sort((a, z) => a.name.localeCompare(z.name))
  const aucText = auctionatorEntries(`Merchant favor ${o.target}`, aucRows, { maxPrice: useApp.getState().aucMaxPrice })
  const turnIn =
    faction === 'H'
      ? 'Dokimi (Durotar Supply and Logistics), The Barrens'
      : 'Marcy Baker (Azeroth Commerce Authority), Redridge Mountains'
  return (
    <section className="block">
      <h2>
        Plan for {o.target.toLocaleString('en-US')} favor{' '}
        <span className="small muted">· cheapest favor first, walking the order books</span>
      </h2>
      {plan.turnIns ? (
        <>
          <div className="fv-sum">
            <div>
              <span className="muted small">Buy for</span>
              <b>
                <Money c={plan.spend} />
              </b>
            </div>
            <div>
              <span className="muted small">Silver back</span>
              <b>
                <Money c={plan.silver} />
              </b>
            </div>
            <div>
              <span className="muted small">Net cost</span>
              <b>
                <Money c={plan.net} />
              </b>
            </div>
            <div>
              <span className="muted small">Per favor</span>
              <b>
                <Money c={plan.per} />
              </b>
            </div>
            <div>
              <span className="muted small">Turn-ins</span>
              <b>{plan.turnIns}</b>
            </div>
            <div>
              <span className="muted small">Expected favor</span>
              <b>{fmtQty(plan.favor)}</b>
            </div>
          </div>
          {plan.short > 0 ? (
            <Insight tone="bad" title={`${fmtQty(plan.short)} favor short`}>
              Only {fmtQty(plan.favor)} is buyable now: the crate or fill listings run out.
            </Insight>
          ) : null}
          <div className="fv-grid">
            <div>
              <h3>Crates to turn in</h3>
              <table className="nosort">
                <thead>
                  <tr>
                    <th>Crate</th>
                    <th className="num">Count</th>
                    <th>Filled with</th>
                    <th className="num">Favor</th>
                  </tr>
                </thead>
                <tbody>
                  {plan.crates.map((k) => (
                    <tr key={k.c.id}>
                      <td>
                        {icon(k.c.id)}
                        <ItemLink cat={cat} id={k.c.id} label={k.c.short} ownIcon />
                      </td>
                      <td className="num">{k.n}</td>
                      <td>
                        {[...k.fills]
                          .map(
                            ([id, n]) =>
                              `${n}× (${FAVOR_CRATES.find((x) => x.id === k.c.id)?.options.find(([i]) => i === id)?.[1]} ${itemName(cat, id)})`,
                          )
                          .join(', ')}
                      </td>
                      <td className="num">{fmtQty(k.favor)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div>
              <h3>Shopping list</h3>
              <table>
                <thead>
                  <tr>
                    <th>Item</th>
                    <th className="num">Qty</th>
                    <th className="num">Avg / unit</th>
                    <th className="num">Up to</th>
                    <th className="num">Total</th>
                  </tr>
                </thead>
                <tbody>
                  {[...plan.items]
                    .sort((a, z) => z.cost - a.cost)
                    .map((x) => (
                      <tr key={x.id}>
                        <td>
                          {icon(x.id)}
                          <ItemLink cat={cat} id={x.id} ownIcon />
                        </td>
                        <td className="num">{x.n}</td>
                        <td className="num">
                          <Money c={x.n ? x.cost / x.n : null} />
                        </td>
                        <td className="num">
                          <Money c={x.max} />
                        </td>
                        <td className="num">
                          <Money c={x.cost} />
                        </td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          </div>
          <div className="auc-box">
            <div className="row auc-actions">
              <button
                type="button"
                className="secondary"
                ref={btn}
                onClick={() => copyText(aucText, ta.current, btn.current)}
              >
                Copy for Auctionator ({aucRows.length} items)
              </button>
            </div>
            <textarea readOnly rows={2} ref={ta} value={aucText} />
          </div>
        </>
      ) : (
        <Empty title="No eligible crate has a price" hint="Load prices or include crates above your level." />
      )}
      <Insight icon="tip" tone="tip" title="Turn in at">
        {turnIn}
      </Insight>
      <Notes
        items={[
          `Expected favor counts the Performance Bonus as its average (${Math.round(PERF_BONUS_PER_RANK * o.bonus * 100)}% chance of double favor per turn-in).`,
          'The one-time +50 favor of your first turn-in is not counted.',
          'Expert and Artisan favor values are reported, not confirmed: edit them above if they differ.',
        ]}
      />
    </section>
  )
}

export function FavorTab() {
  const { form, busy, dataVersion } = useApp()
  const [o, setO] = useState(() => favorOpts(ls.json(FAVOR_OPTS_KEY, {})))
  const [vals, setVals] = useState(() => favorValues(ls.json(FAVOR_KEY, {})))
  const [loaded, setLoaded] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  useSortable(root, [loaded, o, vals, form.level, dataVersion])
  const saveOpts = (next: FavorOpts) => {
    const clean = {
      target: Math.max(1, Math.round(next.target || 1000)),
      bonus: Math.max(0, Math.min(3, Math.round(next.bonus || 0))),
      locked: next.locked,
    }
    ls.set(FAVOR_OPTS_KEY, JSON.stringify(clean))
    setO(clean)
  }
  const setVal = (tier: FavorTier, i: number, v: number) => {
    const next = { ...vals, [tier]: [...vals[tier]] as [number, number] }
    if (isFinite(v) && v > 0) next[tier][i] = v
    ls.set(FAVOR_KEY, JSON.stringify(next))
    setVals(next)
  }
  const load = async () => {
    useApp.getState().set({ busy: true })
    try {
      await loadFavor(source(), loaded, (m) => useApp.getState().setStatus(m))
      setLoaded(true)
      useApp.getState().setStatus('')
      useApp.getState().bump()
    } catch (e) {
      console.error(e)
      useApp.getState().setStatus((e as Error).message, true)
    } finally {
      useApp.getState().set({ busy: false })
    }
  }
  useHouseReload(
    () =>
      loadFavor(source(), false, (m) => useApp.getState().setStatus(m)).then(() => {
        useApp.getState().setStatus('')
        useApp.getState().bump()
      }),
    loaded,
  )
  const opt = { level: form.level, bonus: o.bonus, locked: o.locked }
  return (
    <div {...tipHandlers}>
      <section className="block panel-head">
        <div className="ph-top">
          <h2>
            Merchant favor planner{' '}
            <span data-tip="favorPlanner" className="info" tabIndex={0}>
              ⓘ
            </span>
          </h2>
          <div className="ph-actions">
            <button type="button" disabled={busy} onClick={load}>
              Load prices
            </button>
          </div>
        </div>
        <p className="ph-desc">
          The cheapest <span data-tip="merchantFavor">Merchant&apos;s Favor</span>: buy crates and their fill on the AH,
          then turn them in.
        </p>
        <p className="ph-hint">Order books from the hourly Blizzard snapshot (0 API points)</p>
        <div className="ph-row">
          <span className="ph-label">Target</span>
          <div className="ph-fields">
            <label>
              Target favor{' '}
              <NumberInput
                min={1}
                step={10}
                value={o.target}
                onChange={(e) => saveOpts({ ...o, target: Number(e.target.value) })}
              />
            </label>
            <span className="fchips">
              <button type="button" className="fchip-btn" onClick={() => saveOpts({ ...o, target: 1800 })}>
                1,800
              </button>
              <button
                type="button"
                className="fchip-btn"
                data-tip-text="Pack Kodo"
                onClick={() => saveOpts({ ...o, target: 6000 })}
              >
                6,000 · Pack Kodo
              </button>
            </span>
          </div>
        </div>
        <div className="ph-row">
          <span className="ph-label">Options</span>
          <div className="ph-fields">
            <label data-tip="perfBonus">
              Performance Bonus (legacy ranks){' '}
              <NumberInput
                min={0}
                max={3}
                step={1}
                value={o.bonus}
                onChange={(e) => saveOpts({ ...o, bonus: Number(e.target.value) })}
              />
            </label>
            <label className="switch">
              <input
                type="checkbox"
                checked={o.locked}
                onChange={(e) => saveOpts({ ...o, locked: e.target.checked })}
              />
              <span className="sw" />
              Include crates above my level
            </label>
          </div>
        </div>
        <details className="adv fv-edit">
          <summary>
            <span className="adv-title">Favor per crate</span> <span className="adv-sum">editable</span>
          </summary>
          <div>
            <table className="nosort fv-values">
              <thead>
                <tr>
                  <th>Tier</th>
                  <th>
                    White crate
                    <br />
                    <span className="small muted">raw materials</span>
                  </th>
                  <th>
                    Green crate
                    <br />
                    <span className="small muted">crafted goods</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {FAVOR_TIERS.map((t) => (
                  <tr key={t}>
                    <td>
                      {t}
                      {FAVOR_REPORTED.has(t) ? (
                        <>
                          {' '}
                          <span
                            className="tag"
                            data-tip-text="Reported by players, not confirmed – correct it if you see a different value in-game"
                          >
                            reported
                          </span>
                        </>
                      ) : null}
                    </td>
                    {[0, 1].map((i) => (
                      <td key={i}>
                        <NumberInput
                          size="sm"
                          className="fv-val"
                          min={1}
                          step={1}
                          value={vals[t][i]}
                          aria-label={`${t} ${i ? 'green' : 'white'} crate favor`}
                          onChange={(e) => setVal(t, i, Number(e.target.value))}
                        />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
            <button
              type="button"
              className="secondary"
              onClick={() => {
                ls.remove(FAVOR_KEY)
                setVals(favorValues({}))
              }}
            >
              Reset to defaults
            </button>
          </div>
        </details>
      </section>
      <div ref={root} key={`${dataVersion}-${loaded}`}>
        {loaded ? (
          <>
            <Ranking o={o} vals={vals} level={form.level} />
            <PlanSection o={o} plan={favorPlan(o.target, opt, vals)} faction={form.faction} />
          </>
        ) : null}
      </div>
    </div>
  )
}
