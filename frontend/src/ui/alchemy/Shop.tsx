// Alchemy shopping list: selected potions, potions bought instead, ingredients, checklist, cost history & timing.
import { useRef, type ReactNode } from 'react'
import { HouseSplit } from '../HouseSplit'
import type { Catalog } from '../../api/types'
import {
  alchShopping,
  checklistLines,
  fmtMoneyPlain,
  mergeParts,
  parseMoney,
  type AlchOpts,
  type AlchShopping,
  type Check,
  type CheckLine,
} from '../../domain/alchemy'
import { auctionatorEntries } from '../../domain/auctionator'
import { fmtQty, itemName } from '../../domain/names'
import { walkBook } from '../../domain/pricing'
import { basketRiskItems } from '../../domain/risk'
import { PATTERN_DAYS, priceSeries, recentSeries, SUGGEST_DAYS } from '../../domain/stats'
import { store } from '../../domain/store'
import type { Ctx } from '../../domain/types'
import { useApp } from '../../state/app'
import { SeriesChart } from '../Chart'
import { Money, ordinal } from '../format'
import { copyText, ItemLink, More, RecipeLink, Sparkline, Tip, VerdictTag, WIcon } from '../primitives'
import { AlertCell } from '../priceCards'
import { CostBreakdown } from './cards'
import { learnedCell } from './learned'
import { ChartPanel, Empty, Insight, Notes } from '../blocks'

const icon = (id: number) => <WIcon icon={store.infos.get(id)?.icon} />
const ALERT_ORDER: Record<string, number> = { bargain: 0, normal: 1, anomaly: 2, spike: 3, nodata: 4 }

export function AucBox({
  name,
  rows,
  label,
}: {
  name: string
  rows: { name: string; qty: number; max: number }[]
  label: string
}) {
  const ta = useRef<HTMLTextAreaElement>(null)
  const btn = useRef<HTMLButtonElement>(null)
  const text = auctionatorEntries(name, rows, { maxPrice: useApp.getState().aucMaxPrice })
  return (
    <div className="auc-box">
      <div className="row auc-actions">
        <button type="button" className="secondary" ref={btn} onClick={() => copyText(text, ta.current, btn.current)}>
          {label} ({rows.length} items)
        </button>
      </div>
      <textarea readOnly rows={2} ref={ta} value={text} />
    </div>
  )
}

function PotionTable({ cat, sh }: { cat: Catalog; sh: AlchShopping }) {
  if (!sh.potions.length) return null
  const sum = sh.potions.reduce((a, x) => a + x.cost, 0)
  const ck = sh.check
  const done = (x: (typeof sh.potions)[number]) =>
    (x.mode === 'buy' ? (ck.items[x.out]?.got ?? 0) : (ck.potions[x.r.id]?.crafted ?? 0)) >= x.qty ? (
      <>
        {' '}
        <span className="tag good">✓ done</span>
      </>
    ) : null
  const planTag = (x: (typeof sh.potions)[number]) => (
    <>
      {x.mode === 'buy' ? (
        <span className="tag warn">buy on AH</span>
      ) : x.short ? (
        <>
          <span className="tag good">craft</span>{' '}
          <span
            className="small muted"
            data-tip-text={`The AH is cheaper per potion, but only ${x.w?.available ?? 0} are listed at a normal price`}
          >
            only {x.w?.available ?? 0} listed
          </span>
        </>
      ) : x.cheaper ? (
        <>
          <span className="tag good">craft</span> <span className="small muted">(AH cheaper – buying is off)</span>
        </>
      ) : (
        <span className="tag good">craft</span>
      )}
      {done(x)}
    </>
  )
  return (
    <>
      <h3>
        Selected potions <span className="small muted">· most expensive first</span>
      </h3>
      <div className="scroll">
        <table className="alch-sum">
          <thead>
            <tr>
              <th>Potion</th>
              <th>Plan</th>
              <th className="num">Qty</th>
              <th className="num">Crafts</th>
              <th className="num">Cost / potion</th>
              <th className="num" data-dir="desc">
                Total cost
              </th>
              <th className="num">Share</th>
              <th className="num">
                Craft vs buy
                <br />
                per potion
              </th>
            </tr>
          </thead>
          <tbody>
            {sh.potions.map((x) => {
              const diff = x.cvb.diff
              return (
                <tr key={x.r.id}>
                  <td>
                    {icon(x.out)}
                    <ItemLink cat={cat} id={x.out} ownIcon />
                    {x.missing ? (
                      <>
                        {' '}
                        <span className="tag warn" data-tip-text="An ingredient has no price – not included">
                          incomplete
                        </span>
                      </>
                    ) : null}
                  </td>
                  <td data-v={x.mode === 'buy' ? 1 : 0}>{planTag(x)}</td>
                  <td className="num">{x.qty}</td>
                  <td className="num">{x.mode === 'buy' ? <span className="muted">—</span> : x.crafts}</td>
                  <td className="num">
                    <Money c={x.qty ? x.cost / x.qty : 0} />
                  </td>
                  <td className="num">
                    <More
                      wide
                      detail={
                        <CostBreakdown
                          cat={cat}
                          title={`${x.qty}× ${itemName(cat, x.out)}${x.mode === 'buy' ? ' – bought on the AH' : ''}`}
                          parts={x.parts}
                        />
                      }
                    >
                      <b>
                        <Money c={x.cost} />
                      </b>
                    </More>
                  </td>
                  <td className="num" data-v={sum ? x.cost / sum : 0}>
                    {sum ? Math.round((x.cost / sum) * 100) : 0}%
                  </td>
                  <td className="num" data-v={diff ?? -1e12}>
                    {diff == null ? (
                      '—'
                    ) : diff >= 0 ? (
                      <>
                        <span className="tag good">craft</span> <Money c={diff} />
                      </>
                    ) : (
                      <>
                        <span className="tag warn">buy</span> <Money c={-diff} />
                      </>
                    )}
                  </td>
                </tr>
              )
            })}
            <tr className="sumrow">
              <td>
                <b>Total</b>
              </td>
              <td />
              <td className="num">{sh.potions.reduce((a, x) => a + x.qty, 0)}</td>
              <td className="num">{sh.potions.reduce((a, x) => a + x.crafts, 0)}</td>
              <td />
              <td className="num">
                <More
                  wide
                  detail={
                    <CostBreakdown
                      cat={cat}
                      title="All selected potions"
                      parts={mergeParts(sh.potions.flatMap((p) => p.parts))}
                    />
                  }
                >
                  <b>
                    <Money c={sum} />
                  </b>
                </More>
              </td>
              <td className="num">100%</td>
              <td />
            </tr>
          </tbody>
        </table>
      </div>
    </>
  )
}

/** Checklist edits: tick got / crafted, have it, price paid. */
export type CheckEdit =
  | { kind: 'got'; id: number; need: number; on: boolean }
  | { kind: 'crafted'; rid: number; need: number; on: boolean }
  | { kind: 'skipItem'; id: number; on: boolean }
  | { kind: 'skipPotion'; rid: number; on: boolean }
  | { kind: 'unit'; id: number; value: number | '' }
  | { kind: 'reset' }

export function applyCheckEdit(c: Check, e: CheckEdit): Check {
  if (e.kind === 'reset') return { items: {}, potions: {}, started: null }
  const next: Check = {
    items: { ...c.items },
    potions: { ...c.potions },
    started: c.started ?? new Date().toISOString(),
  }
  const item = (id: number) => (next.items[id] = { ...(next.items[id] ?? {}) })
  const pot = (rid: number) => (next.potions[rid] = { ...(next.potions[rid] ?? {}) })
  if (e.kind === 'got') {
    const it = item(e.id)
    if (e.on) {
      it.got = e.need
      if (it.unit == null) {
        const w = walkBook(e.id, e.need)
        if (!w.noPrice) it.unit = Math.round(w.unit) // lock today's price
      }
    } else {
      it.got = 0
      if (!it.manual) delete it.unit
    }
  } else if (e.kind === 'crafted') pot(e.rid).crafted = e.on ? e.need : 0
  else if (e.kind === 'skipItem') item(e.id).skip = e.on
  else if (e.kind === 'skipPotion')
    pot(e.rid).skip = e.on // the selection stays; only planning leaves the potion out
  else if (e.kind === 'unit') {
    const it = item(e.id)
    if (e.value === '') {
      delete it.unit
      it.manual = false
    } else {
      it.unit = e.value
      it.manual = true
    }
  }
  return next
}

function Checklist({
  cat,
  ctx,
  o,
  sel,
  sh,
  onEdit,
}: {
  cat: Catalog
  ctx: Ctx
  o: AlchOpts
  sel: Map<number, number>
  sh: AlchShopping
  onEdit: (e: CheckEdit) => void
}) {
  const lines = checklistLines(cat, ctx, o, sel, sh)
  if (!lines.length) return null
  const done = lines.filter((l) => l.done).length
  const skipped = lines.filter((l) => l.skip).length
  const spent = lines.reduce((a, l) => a + l.spent, 0)
  const left = lines.reduce((a, l) => a + l.leftCost, 0)
  const pct = Math.round((done / lines.length) * 100)
  const qtyTxt = (l: CheckLine) =>
    l.skip ? (
      fmtQty(l.need)
    ) : l.got >= l.need ? (
      <>
        {fmtQty(l.need)} <span className="ck-ok">✓</span>
        {l.viaCraft ? (
          <>
            {' '}
            <span className="small muted">used in crafting</span>
          </>
        ) : null}
      </>
    ) : l.got > 0 ? (
      <>
        {fmtQty(l.got)} of {fmtQty(l.need)} <span className="tag warn">{fmtQty(l.left)} left</span>
      </>
    ) : (
      fmtQty(l.need)
    )
  const cls = (l: CheckLine) => (l.skip ? 'ck-skip' : l.got >= l.need ? 'ck-done' : l.got > 0 ? 'ck-part' : '')
  const name = (l: CheckLine) => (
    <>
      {icon(l.id)}
      <ItemLink cat={cat} id={l.id} ownIcon />
      {l.skip ? (
        <>
          {' '}
          <span className="tag good">in inventory</span>
        </>
      ) : null}
    </>
  )
  const costTxt = (l: CheckLine) =>
    l.skip ? (
      <span className="muted">—</span>
    ) : (
      <>
        {l.got > 0 ? (
          <>
            <Money c={l.spent} /> <span className="small muted">paid</span>
          </>
        ) : null}
        {l.got > 0 && l.left > 0 ? <br /> : null}
        {l.left > 0 ? (
          <>
            <Money c={l.leftCost} /> <span className="small muted">left</span>
          </>
        ) : null}
      </>
    )
  const priceCell = (l: CheckLine) =>
    l.group === 'vendor' ? (
      <>
        <Money c={l.unit} /> <span className="small muted">vendor</span>
      </>
    ) : (
      <>
        <input
          type="text"
          className="ck-unit"
          defaultValue={l.unit != null ? fmtMoneyPlain(l.unit) : ''}
          placeholder={fmtMoneyPlain(l.cur)}
          size={9}
          aria-label={`Price paid per unit for ${itemName(cat, l.id)}`}
          disabled={l.skip}
          onBlur={(e) => {
            const v = parseMoney(e.target.value)
            if (v === null) {
              e.target.classList.add('invalid')
              return
            }
            e.target.classList.remove('invalid')
            onEdit({ kind: 'unit', id: l.id, value: v })
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
          }}
        />
        {l.unit != null && !l.skip ? (
          <>
            {' '}
            <span
              className="tag"
              data-tip-text={l.manual ? 'Entered by you' : 'Locked at the AH price when you ticked it'}
            >
              {l.manual ? 'edited' : 'locked'}
            </span>
          </>
        ) : null}
      </>
    )
  const buyRow = (l: CheckLine) => (
    <tr key={`${l.group}-${l.id}`} className={cls(l)}>
      <td>
        <input
          type="checkbox"
          checked={l.got >= l.need}
          disabled={l.skip}
          aria-label={`Got ${itemName(cat, l.id)}`}
          onChange={(e) => onEdit({ kind: 'got', id: l.id, need: l.need, on: e.target.checked })}
        />
      </td>
      <td>{name(l)}</td>
      <td className="num">{qtyTxt(l)}</td>
      <td className="num ck-price">{priceCell(l)}</td>
      <td className="num">{costTxt(l)}</td>
      <td>
        <label className="inline ck-have">
          <input
            type="checkbox"
            checked={l.skip}
            onChange={(e) =>
              onEdit(
                l.group === 'potionBuy'
                  ? { kind: 'skipPotion', rid: l.rid as number, on: e.target.checked }
                  : { kind: 'skipItem', id: l.id, on: e.target.checked },
              )
            }
          />{' '}
          have it
        </label>
      </td>
    </tr>
  )
  const craftRow = (l: CheckLine) => (
    <tr key={`craft-${l.rid}`} className={cls(l)}>
      <td>
        <input
          type="checkbox"
          checked={l.got >= l.need}
          disabled={l.skip}
          aria-label={`Crafted ${itemName(cat, l.id)}`}
          onChange={(e) => onEdit({ kind: 'crafted', rid: l.rid as number, need: l.need, on: e.target.checked })}
        />
      </td>
      <td>{name(l)}</td>
      <td className="num">{qtyTxt(l)}</td>
      <td className="num">
        {l.skip ? <span className="muted">—</span> : <Money c={l.matCost} />}{' '}
        <span className="small muted">materials</span>
      </td>
      <td />
      <td>
        <label className="inline ck-have">
          <input
            type="checkbox"
            checked={l.skip}
            onChange={(e) => onEdit({ kind: 'skipPotion', rid: l.rid as number, on: e.target.checked })}
          />{' '}
          have it
        </label>
      </td>
    </tr>
  )
  const buyHead = (price = 'Paid / unit') => (
    <tr>
      <th>Got</th>
      <th>Item</th>
      <th className="num">Qty</th>
      <th className="num">{price}</th>
      <th className="num">Cost</th>
      <th>Skip</th>
    </tr>
  )
  const group = (key: CheckLine['group'], title: string, head: ReactNode, row: (l: CheckLine) => ReactNode) => {
    const ls = lines.filter((l) => l.group === key)
    if (!ls.length) return null
    const d = ls.filter((l) => l.done).length
    return (
      <>
        <h3>
          {title}{' '}
          <span className="small muted">
            · {d} of {ls.length} done
          </span>
        </h3>
        <div className="scroll">
          <table className="ck-table nosort">
            <thead>{head}</thead>
            <tbody>{ls.map(row)}</tbody>
          </table>
        </div>
      </>
    )
  }
  const leftRows = lines
    .filter((l) => (l.group === 'ah' || l.group === 'potionBuy') && l.left > 0)
    .map((l) => {
      const w = walkBook(l.id, l.left)
      return { name: itemName(cat, l.id), qty: Math.ceil(l.left), max: w.noPrice ? 0 : w.maxUnit }
    })
  const started = sh.check.started
    ? new Date(sh.check.started).toLocaleString([], {
        day: 'numeric',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit',
      })
    : null
  return (
    <section className="block checklist">
      <h2>
        Checklist <Tip k="alchemyChecklist" />{' '}
        <span className="small muted">
          · tick what you've bought or crafted{started ? ` · started ${started}` : ''}
        </span>{' '}
        <button
          type="button"
          className="secondary small-btn"
          onClick={() => {
            if (confirm('Reset the checklist? Ticks, locked prices and "have it" marks are cleared.'))
              onEdit({ kind: 'reset' })
          }}
        >
          Reset checklist
        </button>
      </h2>
      <div className="ck-progress">
        <div className="ck-bar">
          <i style={{ width: `${pct}%` }} />
        </div>
        <span>
          <b>
            {done} of {lines.length}
          </b>{' '}
          done
          {skipped ? (
            <>
              {' '}
              <span className="small muted">({skipped} in inventory)</span>
            </>
          ) : null}
        </span>
        <span>
          Spent{' '}
          <b>
            <Money c={spent} />
          </b>{' '}
          <span
            className="small muted"
            data-tip-text="Ticked lines at their locked price; ingredients counted as used in crafting at today's price"
          >
            (locked where ticked)
          </span>
        </span>
        <span>
          Left to get{' '}
          <b>
            <Money c={left} />
          </b>{' '}
          <span className="small muted">(current prices)</span>
        </span>
        <span>
          Expected total{' '}
          <b>
            <Money c={spent + left} />
          </b>
        </span>
      </div>
      {group('potionBuy', 'Potions to buy on the AH', buyHead(), buyRow)}
      {group('ah', 'Ingredients to buy on the AH', buyHead(), buyRow)}
      {group('vendor', 'Vendor ingredients', buyHead('Price'), buyRow)}
      {group(
        'craft',
        'Potions to craft',
        <tr>
          <th>Crafted</th>
          <th>Potion</th>
          <th className="num">Qty</th>
          <th className="num">Cost</th>
          <th />
          <th>Skip</th>
        </tr>,
        craftRow,
      )}
      {leftRows.length ? (
        <AucBox name="Alchemy – left to buy" rows={leftRows} label="Copy what's left for Auctionator" />
      ) : (
        <Empty title="Nothing left to buy on the AH" />
      )}
      <Notes
        title="How the checklist works"
        items={[
          <>
            <i>Got</i> locks the line at today’s AH price; edit it to what you paid (e.g. <code>2s 50c</code>,{' '}
            <code>1.2g</code>).
          </>,
          <>
            <i>Have it</i> = already in your bags: the line (and a potion’s ingredients) drops out of the list.
          </>,
          'Saved in this browser until you reset.',
        ]}
      />
    </section>
  )
}

function Timing({ cat, sh }: { cat: Catalog; sh: AlchShopping }) {
  const items = new Map([...sh.ah, ...sh.bought].map((x) => [x.id, { n: x.n, cost: x.cost, cat }]))
  const risk = basketRiskItems(items, { days: SUGGEST_DAYS })
  const pctTxt = (v: number) => `${v >= 0 ? '+' : '−'}${Math.abs(Math.round(v * 100))}%`
  const all = [...sh.ah, ...sh.bought]
  const bargains = all.filter((x) => x.alert?.kind === 'bargain')
  const spikes = all.filter((x) => x.alert?.kind === 'spike')
  const names = (list: typeof all) => (
    <>
      {list.slice(0, 3).map((x, i) => (
        <span key={x.id}>
          {i ? ', ' : ''}
          <ItemLink cat={cat} id={x.id} />
        </span>
      ))}
      {list.length > 3 ? '…' : ''}
    </>
  )
  if (!risk) return <Empty title="Nothing to buy on the AH" />
  if (risk.noHistory || !risk.stats || !risk.series)
    return <Empty title="Not enough price history yet" hint="The market collector is still gathering it." />
  const st = risk.stats
  const advice =
    risk.verdict === 'good' ? (
      <Insight tone="good" icon="good" title="Good time to buy">
        Cheaper now than in {Math.round((1 - st.pct) * 100)}% of hours over {Math.round(st.days)} days: buy everything.
      </Insight>
    ) : risk.verdict === 'wait' ? (
      <Insight tone="warn" icon="warn" title="Expensive now – consider waiting">
        {spikes.length || bargains.length ? (
          <ul>
            {spikes.length ? <li>Spiking (usually falls back): {names(spikes)}</li> : null}
            {bargains.length ? <li>Buy the bargains anyway: {names(bargains)}</li> : null}
          </ul>
        ) : null}
      </Insight>
    ) : (
      <Insight title="Normal price level">
        {bargains.length || spikes.length ? (
          <ul>
            {bargains.length ? <li>Buy the bargains now: {names(bargains)}</li> : null}
            {spikes.length ? <li>Wait on (spiking): {names(spikes)}</li> : null}
          </ul>
        ) : (
          'No ingredient is unusually cheap or expensive.'
        )}
      </Insight>
    )
  const pattern = basketRiskItems(items, { days: PATTERN_DAYS })?.cheap ?? null
  const hour = (h: number) => `${String(h).padStart(2, '0')}:00`
  return (
    <ChartPanel
      title="AH part of the list"
      tag={<VerdictTag r={risk} />}
      facts={[
        {
          label: 'Now',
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
        { label: 'Price risk', value: `±${Math.round((risk.riskPct ?? 0) * 100)}%`, tip: 'priceRisk' },
      ]}
      insights={
        <>
          {advice}
          {pattern ? (
            <Insight
              tone="tip"
              icon="time"
              title={
                <>
                  Best time of day <Tip k="bestTime" />
                </>
              }
            >
              About <b>{Math.round((1 - pattern.avg) * 100)}% cheaper</b> between {hour(pattern.from)} and{' '}
              {hour(pattern.to)} (your time), on {Math.round(pattern.share * 100)}% of {pattern.days} days.
            </Insight>
          ) : (
            <Insight icon="time" title="No reliable cheap hours">
              No window is ≥ 2% cheaper on most days.
            </Insight>
          )}
        </>
      }
      notes={[
        'Lowest listing per hour, 3-hour rolling median, scaled to today’s order-book cost.',
        `${Math.round((risk.covered ?? 0) * 100)}% of the AH cost has price history.`,
        `Advice, chart and percentiles use the last ${SUGGEST_DAYS} days; the daily pattern uses ${PATTERN_DAYS} days.`,
        'They describe the past, not a forecast.',
      ]}
    >
      <SeriesChart series={risk.series} st={st} />
    </ChartPanel>
  )
}

export function Shop({
  cat,
  ctx,
  o,
  sel,
  check,
  onEdit,
  onClear,
}: {
  cat: Catalog
  ctx: Ctx
  o: AlchOpts
  sel: Map<number, number>
  check: Check
  onEdit: (e: CheckEdit) => void
  onClear: () => void
}) {
  const sh = alchShopping(cat, ctx, sel, o, check)
  const t = sh.totals
  const extraCrafts = [...sh.crafts.values()].filter((c) => !sel.has(c.r.id))
  const srcTxt = (x: (typeof sh.rows)[number]) =>
    x.source === 'vendor' ? (
      'Vendor'
    ) : x.source === 'have' ? (
      <span className="tag good">in inventory</span>
    ) : x.source === 'none' ? (
      <span className="muted">no price</span>
    ) : (
      <>
        AH
        {x.thin ? (
          <>
            {' '}
            <span className="tag warn">thin</span>
          </>
        ) : null}
        {x.tail ? (
          <>
            {' '}
            <span className="tag warn">unusual price</span>
          </>
        ) : null}
      </>
    )
  const learnRows = sh.learn.filter((c) => c.li.how !== 'Known')
  const forced = [...sh.plan.values()].filter((p) => p.mode === 'craft' && p.cheaper)
  const aucRows = [...sh.bought, ...sh.ah]
    .filter((x) => !x.noPrice && x.n > 0)
    .map((x) => ({ name: itemName(cat, x.id), qty: Math.ceil(x.n), max: x.maxUnit ?? 0 }))
  return (
    <>
      <section className="block">
        <h2>
          Shopping list{' '}
          <span className="small muted">
            ·{' '}
            {[...sel].map(([rid, q], i) => {
              const r = cat.byId.get(rid)
              return r ? (
                <span key={rid}>
                  {i ? ', ' : ''}
                  {q}× <ItemLink cat={cat} id={(r.creates as [number])[0]} />
                </span>
              ) : null
            })}
          </span>{' '}
          <button type="button" className="secondary small-btn" onClick={onClear}>
            Clear selection
          </button>
        </h2>
        <PotionTable cat={cat} sh={sh} />
        {sh.bought.length ? (
          <>
            <h3>
              Potions to buy on the AH{' '}
              <span className="small muted">
                · cheaper than crafting them – not crafted, so their ingredients are not in the list below
              </span>
            </h3>
            <div className="scroll">
              <table>
                <thead>
                  <tr>
                    <th>Potion</th>
                    <th className="num">Qty</th>
                    <th>Source</th>
                    <th className="num">Unit</th>
                    <th className="num">Cost</th>
                    <th className="num">Saved vs crafting</th>
                    <th>
                      Price alert <span className="small muted">(last {SUGGEST_DAYS} days)</span>
                    </th>
                    <th>Last {SUGGEST_DAYS} days</th>
                  </tr>
                </thead>
                <tbody>
                  {sh.bought.map((x) => {
                    const series = recentSeries(priceSeries(store.rawHist.get(x.id)?.hourly))
                    const saved = x.cvb.per != null ? x.cvb.per * x.n - x.cost : null
                    return (
                      <tr key={x.id}>
                        <td>
                          {icon(x.id)}
                          <ItemLink cat={cat} id={x.id} ownIcon />
                        </td>
                        <td className="num">{x.n}</td>
                        <td>
                          AH
                          {x.thin ? (
                            <>
                              {' '}
                              <span className="tag warn">thin</span>
                            </>
                          ) : null}
                        </td>
                        <td className="num">
                          <Money c={x.unit} />
                        </td>
                        <td className="num">
                          <Money c={x.cost} />
                        </td>
                        <td className="num">{saved != null && saved > 0 ? <Money c={saved} /> : '—'}</td>
                        <td data-v={ALERT_ORDER[x.alert?.kind ?? ''] ?? 5}>
                          <AlertCell cat={cat} id={x.id} a={x.alert} />
                        </td>
                        <td>{series.length > 1 ? <Sparkline series={series} /> : null}</td>
                      </tr>
                    )
                  })}
                  <tr className="sumrow">
                    <td colSpan={4}>Potions bought on the AH</td>
                    <td className="num">
                      <b>
                        <Money c={t.bought} />
                      </b>
                    </td>
                    <td colSpan={3} />
                  </tr>
                </tbody>
              </table>
            </div>
          </>
        ) : null}
        <h3>
          Ingredients <span className="small muted">· for the crafted potions only</span>
        </h3>
        {extraCrafts.length ? (
          <p className="small muted">
            Also crafted first (cheaper than buying):{' '}
            {extraCrafts.map((c, i) => (
              <span key={c.r.id}>
                {i ? ', ' : ''}
                {c.n}× <RecipeLink r={c.r} />
              </span>
            ))}
          </p>
        ) : null}
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th>Ingredient</th>
                <th className="num">Qty</th>
                <th>Source</th>
                <th className="num">Unit</th>
                <th className="num">Cost</th>
                <th>
                  Price alert <span className="small muted">(last {SUGGEST_DAYS} days)</span>
                </th>
                <th>Last {SUGGEST_DAYS} days</th>
              </tr>
            </thead>
            <tbody>
              {sh.rows.length ? (
                sh.rows.map((x) => {
                  const series = x.source === 'ah' ? recentSeries(priceSeries(store.rawHist.get(x.id)?.hourly)) : []
                  return (
                    <tr key={x.id}>
                      <td>
                        {icon(x.id)}
                        <ItemLink cat={cat} id={x.id} ownIcon />
                      </td>
                      <td className="num">{fmtQty(x.n)}</td>
                      <td>
                        {srcTxt(x)} <HouseSplit by={(x as { byHouse?: Record<string, number> }).byHouse} />
                      </td>
                      <td className="num">
                        <Money c={x.unit} />
                      </td>
                      <td className="num">
                        <Money c={x.cost} />
                      </td>
                      <td data-v={ALERT_ORDER[x.alert?.kind ?? ''] ?? 5}>
                        {x.alert ? (
                          <AlertCell cat={cat} id={x.id} a={x.alert} />
                        ) : x.source === 'have' ? (
                          <span className="small muted">skipped – you have it</span>
                        ) : (
                          <span className="small muted">vendor – fixed</span>
                        )}
                      </td>
                      <td>{series.length > 1 ? <Sparkline series={series} /> : null}</td>
                    </tr>
                  )
                })
              ) : (
                <tr>
                  <td colSpan={7} className="muted">
                    Nothing to craft – every selected potion is cheaper to buy on the AH.
                  </td>
                </tr>
              )}
              <tr className="sumrow">
                <td colSpan={4}>AH ingredients</td>
                <td className="num">
                  <Money c={t.ah} />
                </td>
                <td colSpan={2} />
              </tr>
              <tr className="sumrow">
                <td colSpan={4}>Vendor ingredients</td>
                <td className="num">
                  <Money c={t.vendor} />
                </td>
                <td colSpan={2} />
              </tr>
              {sh.bought.length ? (
                <tr className="sumrow">
                  <td colSpan={4}>Potions bought on the AH (table above)</td>
                  <td className="num">
                    <Money c={t.bought} />
                  </td>
                  <td colSpan={2} />
                </tr>
              ) : null}
              <tr className="sumrow">
                <td colSpan={4}>
                  Recipe learn cost{' '}
                  {o.learn ? null : (
                    <span className="small muted">(not included – tick "Include recipe learn cost")</span>
                  )}
                </td>
                <td className="num">
                  <Money c={t.learn} />
                </td>
                <td colSpan={2} className="small">
                  {learnRows.length
                    ? learnRows.map((c, i) => (
                        <span key={c.r.id}>
                          {i ? <br /> : null}
                          <RecipeLink r={c.r} />: {learnedCell(cat, c.li)}
                        </span>
                      ))
                    : 'all known'}
                </td>
              </tr>
              <tr className="sumrow">
                <td colSpan={4}>
                  <b>Total</b>
                </td>
                <td className="num">
                  <b>
                    <Money c={t.total} />
                  </b>
                </td>
                <td colSpan={2} />
              </tr>
            </tbody>
          </table>
        </div>
        {sh.noPrice.length ? (
          <p className="small warn">
            No price for{' '}
            {sh.noPrice.map((x, i) => (
              <span key={x.id}>
                {i ? ', ' : ''}
                <ItemLink cat={cat} id={x.id} />
              </span>
            ))}{' '}
            – not in the total.
          </p>
        ) : null}
        {forced.length ? (
          <p className="small muted">
            Crafted although the AH is cheaper per potion:{' '}
            {forced.map((p, i) => (
              <span key={p.r.id}>
                {i ? ', ' : ''}
                <ItemLink cat={cat} id={p.out} /> (
                {p.short ? `only ${p.w?.available ?? 0} of ${p.qty} listed at a normal price` : 'buying is turned off'})
              </span>
            ))}
            .
          </p>
        ) : null}
        {aucRows.length ? <AucBox name="Alchemy planner" rows={aucRows} label="Copy for Auctionator" /> : null}
      </section>
      <Checklist cat={cat} ctx={ctx} o={o} sel={sel} sh={sh} onEdit={onEdit} />
      <section className="block price-risk">
        <h2>
          Cost history &amp; when to buy <Tip k="verdict" />
        </h2>
        <Timing cat={cat} sh={sh} />
      </section>
    </>
  )
}
