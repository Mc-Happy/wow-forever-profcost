// Legacy planner: milestones already earned, cheapest order of the remaining legacy points, skips, details.
import { Fragment, useRef, useState } from 'react'
import { useHouseReload } from '../useHouseReload'
import { auctionatorList } from '../../domain/auctionator'
import { RANKS, RELEVEL_TO, SELL_MODES } from '../../domain/constants'
import {
  LEGACY_PROFS,
  legacyStepKey,
  legacySteps,
  MILESTONES,
  toggleLegacySkip,
  type Segment,
} from '../../domain/legacy'
import { profName } from '../../domain/names'
import { basketRisk } from '../../domain/risk'
import type { PricedRun } from '../../domain/run'
import { planLegacy } from '../../services/estimate'
import { normalizeForm, useApp } from '../../state/app'
import { ls } from '../../state/storage'
import { source } from '../../state/source'
import { TurnBadge } from '../cards'
import { fmtDuration, Money, timeTxt } from '../format'
import { copyText, ItemLink, More, RecipeLink, Tip, VerdictTag, Warnings } from '../primitives'
import { calculate } from '../estimator/actions'
import { Empty, Notes } from '../blocks'

const SKIP_KEY = 'profcost.legacySkip'
const loadSkips = () => new Set(ls.json<string[]>(SKIP_KEY, []))
const saveSkips = (s: Set<string>) => ls.set(SKIP_KEY, JSON.stringify([...s]))

function EarnedGrid() {
  const { earned, set } = useApp()
  const toggle = (p: number, m: number, on: boolean) => {
    const s = new Set(earned[p] ?? [])
    if (on) s.add(m)
    else s.delete(m)
    const next = { ...earned, [p]: [...s].sort((a, b) => a - b) }
    ls.set('profcost.earned', JSON.stringify(next))
    set({ earned: next })
  }
  return (
    <table className="earned">
      <thead>
        <tr>
          <th>Already earned</th>
          {MILESTONES.map((m) => (
            <th className="num" key={m}>
              {m}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {LEGACY_PROFS.map((p) => (
          <tr key={p}>
            <td>{profName(p)}</td>
            {MILESTONES.map((m) => (
              <td className="num" key={m}>
                <input
                  type="checkbox"
                  checked={(earned[p] ?? []).includes(m)}
                  onChange={(e) => toggle(p, m, e.target.checked)}
                />
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  )
}

const CertNote = ({ e }: { e: Segment }) =>
  e.optimisticIncome > 0 ? (
    <>
      <br />
      income <Money c={e.income} /> · {Math.round((e.income / e.optimisticIncome) * 100)}% certain
    </>
  ) : null

function Details({ e, form }: { e: Segment; form: { guide: string } }) {
  const ta = useRef<HTMLTextAreaElement>(null)
  const btn = useRef<HTMLButtonElement>(null)
  const runs = e.runs as PricedRun[]
  const auc = runs.map((rn) => auctionatorList(rn, 'typical', { maxPrice: useApp.getState().aucMaxPrice })).join('\n')
  const open = async () => {
    const app = useApp.getState()
    app.setForm({
      prof: e.profId,
      from: e.from,
      to: e.to,
      guide: form.guide,
      ...(e.locked ? { level: Math.max(app.form.level, RANKS[3].level) } : {}),
    })
    app.set({ tab: 'estimator' })
    await calculate(false)
  }
  return (
    <>
      {runs.map((rn, i) => {
        const c = rn.cost.typical
        const r = rn.res.typical
        const cat = rn.cat
        const left = c.left.filter((l) => !l.kept && l.total > 0).slice(0, 5)
        return (
          <div className="legacy-detail" key={i}>
            <div>
              <b>
                {profName(rn.profId)} {rn.plan.from}→{rn.plan.to}
              </b>{' '}
              <span className="small muted">· {rn.plan.name}</span>
            </div>
            <div className="legacy-detail-grid">
              <div>
                <div className="muted small">Steps (typical crafts)</div>
                {r.steps.map((st, j) => (
                  <div key={j}>
                    {st.from}–{st.to} <RecipeLink r={st.recipe} /> × {st.n}
                    {st.warnings.length ? (
                      <>
                        {' '}
                        <span className="tag warn">{st.warnings.join('; ')}</span>
                      </>
                    ) : null}
                  </div>
                ))}
                {[...r.extraCrafts].map(([id, n]) => (
                  <div key={id}>
                    <RecipeLink r={cat.byId.get(id)} /> × {n} <span className="tag extra">intermediate</span>
                  </div>
                ))}
              </div>
              <div>
                <div className="muted small">Biggest AH buys</div>
                {c.ah.length ? (
                  c.ah.slice(0, 6).map((x) => (
                    <div key={x.id}>
                      {x.n} × <ItemLink cat={cat} id={x.id} />{' '}
                      <span className="muted">
                        <Money c={x.cost} />
                      </span>
                      {x.thin ? (
                        <>
                          {' '}
                          <span className="tag warn">thin</span>
                        </>
                      ) : null}
                    </div>
                  ))
                ) : (
                  <span className="muted">none</span>
                )}
                <div className="muted small" style={{ marginTop: 6 }}>
                  Leftovers (
                  {(rn.ctx.sellMode ?? 'ahFirst') === 'ahFirst'
                    ? `sells in ${rn.ctx.window ?? 24}h`
                    : SELL_MODES[rn.ctx.sellMode]}
                  )
                </div>
                {left.length ? (
                  left.map((l) => (
                    <div key={l.id}>
                      {l.qty} × <ItemLink cat={cat} id={l.id} />{' '}
                      {l.turn ? (
                        <TurnBadge t={l.turn} extra={{ ah: l.sv?.ah, vendor: l.sv?.vendor, price: l.price }} />
                      ) : (
                        <span className="tag">vendor</span>
                      )}{' '}
                      <span className="muted">
                        <Money c={l.total} />
                      </span>
                    </div>
                  ))
                ) : (
                  <span className="muted">none</span>
                )}
              </div>
              <div className="small">
                AH materials <Money c={c.totals.ah} />
                <br />
                Vendor materials <Money c={c.totals.vendor} />
                <br />
                Training &amp; recipes <Money c={c.totals.fixed} />
                <br />
                Leftover income <Money c={-c.totals.income} />
                <br />
                <b>
                  Net <Money c={c.totals.net} />
                </b>{' '}
                <span className="muted">
                  (safe <Money c={rn.cost.safe.totals.net} />)
                </span>
              </div>
            </div>
          </div>
        )
      })}
      <Warnings list={e.warnings} />
      <div className="row auc-actions">
        <button type="button" className="secondary" ref={btn} onClick={() => copyText(auc, ta.current, btn.current)}>
          Copy for Auctionator
        </button>
        <button type="button" className="secondary" onClick={open}>
          Open in estimator (full tables)
        </button>
      </div>
      <textarea readOnly rows={2} ref={ta} value={auc} />
    </>
  )
}

function Results() {
  const L = useApp((s) => s.legacy)
  const [skips, setSkips] = useState(loadSkips)
  const [openRows, setOpenRows] = useState<Set<string>>(new Set())
  if (!L) return null
  if (!L.entries.length && !L.locked.length)
    return <Empty title="No milestones left to earn" hint="Everything is ticked as earned." />
  const relevelNet = L.relevel ? L.relevel.cost.typical.totals.net : 0
  const steps = legacySteps(
    L.entries,
    L.relevel ? { net: relevelNet, timeSec: L.relevel.cost.typical.totals.timeSec } : null,
    skips,
  )
  const maxPerPt = Math.max(1, ...steps.map((st) => st.part.rankCost / st.part.pts))
  const kept = steps.filter((st) => !st.skipped)
  const nSkipped = steps.length - kept.length
  const total = kept.length ? kept[kept.length - 1].cum : null
  const setSkip = (key: string, on: boolean) => {
    const next = toggleLegacySkip(L.entries, skips, key, on)
    saveSkips(next)
    setSkips(next)
  }
  const toggleRow = (key: string) =>
    setOpenRows((s) => (s.has(key) ? new Set([...s].filter((k) => k !== key)) : new Set([...s, key])))
  const detailBtn = (key: string) => (
    <button type="button" className="secondary small-btn" onClick={() => toggleRow(key)}>
      {openRows.has(key) ? 'Hide' : 'Details'}
    </button>
  )
  const detailRow = (key: string, e: Segment) => (
    <tr className="legacy-detail-row" hidden={!openRows.has(key)}>
      <td colSpan={12}>{openRows.has(key) ? <Details e={e} form={L.form} /> : null}</td>
    </tr>
  )
  return (
    <>
      <div className="cards">
        <div className="card total">
          <h3>Points you'll earn (level {L.form.level})</h3>
          <div className="big">{total?.pts ?? 0}</div>
          <div className="sub">
            <Money c={total?.incl ?? 0} /> incl. Alchemy re-level
            {nSkipped ? ` · ${nSkipped} step${nSkipped > 1 ? 's' : ''} skipped` : ''}
          </div>
        </div>
        <div className="card">
          <h3>Average per point</h3>
          <div className="big">
            <Money c={total ? total.incl / total.pts : 0} />
          </div>
          <div className="sub">
            {total?.crafts ?? 0} crafts · {fmtDuration(total?.time ?? 0)} crafting in total
          </div>
        </div>
        <div className="card">
          <h3>Alchemy re-level 1→{RELEVEL_TO} (one-time)</h3>
          <div className="big">{L.relevel ? <Money c={relevelNet} /> : '—'}</div>
          <div className="sub">added once you swap out Alchemy</div>
        </div>
        <div className="card">
          <h3>Locked (level {RANKS[3].level}+)</h3>
          <div className="big">{L.locked.reduce((s, e) => s + (e.extraPts ?? 0), 0)} pts</div>
          <div className="sub">
            <Money c={L.locked.reduce((s, e) => s + (e.extraNet ?? 0), 0)} /> extra
          </div>
        </div>
      </div>
      {kept.length ? (
        <div className="order-strip">
          <span className="kicker">Cheapest order</span>
          <ol className="order-chips">
            {kept.slice(0, 6).map((st, i) => (
              <li key={i}>
                <b>{st.label}</b> {profName(st.part.profId)} {st.part.from}→{st.part.to}
                <span className="oc-sub">
                  +{st.part.pts} · <Money c={st.part.net} />
                </span>
              </li>
            ))}
            {kept.length > 6 ? <li className="oc-more">…</li> : null}
          </ol>
        </div>
      ) : null}
      <Notes
        open={false}
        title="How to use this table"
        items={[
          'Do the steps top to bottom and stop whenever you like: running totals show what you have spent so far.',
          <>A profession’s steps stay together (3a, 3b…): do them in one go.</>,
          'Learning another profession in the Alchemy slot wipes its progress (Herbalism is kept).',
          <>
            <b>Skip</b> a step and that profession’s later steps are skipped too; the sums update.
          </>,
          'Milestones are priced separately (items carried over between them are ignored).',
          <>
            <b>Net</b> = spend − income from leftovers; <b>spend</b> is the gold you need up front.
          </>,
          L.timeValue ? (
            <>
              Ranking adds <Money c={L.timeValue} /> per hour of crafting for your time.
            </>
          ) : null,
        ]}
      />
      {nSkipped ? (
        <div className="table-tools">
          <span className="small muted">
            {nSkipped} step{nSkipped > 1 ? 's' : ''} skipped
          </span>
          <button
            type="button"
            className="secondary small-btn"
            onClick={() => {
              saveSkips(new Set())
              setSkips(new Set())
            }}
          >
            Clear skips
          </button>
        </div>
      ) : null}
      <div className="scroll">
        <table className="legacy-table nosort">
          <thead>
            <tr>
              <th data-tip-text="Leave this step out of the running sums">Skip</th>
              <th className="num">#</th>
              <th>Profession</th>
              <th className="num">Range</th>
              <th className="num">Pts</th>
              <th className="num">
                Net cost <Tip k="net" />
              </th>
              <th className="num">
                Crafts / time <Tip k="craftTime" />
              </th>
              <th className="num">
                Cost / pt <Tip k="netPerPoint" />
              </th>
              <th className="num">Σ pts</th>
              <th className="num">Σ net</th>
              <th className="num">Σ incl. re-level</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {steps.map((st) => {
              const e = st.part
              const key = `${st.gi}-${st.pi}`
              const first = st.pi === 0
              const perPt = e.rankCost / e.pts
              return (
                <Fragment key={key}>
                  <tr className={`grp${first ? ' grp-first' : ''}${st.skipped ? ' skipped' : ''}`}>
                    <td>
                      <input
                        type="checkbox"
                        checked={st.skipped}
                        aria-label={`Skip ${profName(e.profId)} ${e.from}→${e.to}`}
                        onChange={(ev) => setSkip(legacyStepKey(e), ev.target.checked)}
                      />
                    </td>
                    <td className="num">{st.label}</td>
                    <td>
                      {first ? <b>{profName(e.profId)}</b> : <span className="muted">↳ continue</span>}{' '}
                      <VerdictTag r={basketRisk(e.runs as PricedRun[])} short />
                      {e.incomplete ? (
                        <>
                          {' '}
                          <span className="tag bad">plan incomplete</span>
                        </>
                      ) : null}
                    </td>
                    <td className="num">
                      {e.from}→{e.to}
                    </td>
                    <td className="num">{e.pts}</td>
                    <td className="num">
                      <More
                        detail={
                          <>
                            spend <Money c={e.spend} /> · safe <Money c={e.netSafe} />
                            <CertNote e={e} />
                          </>
                        }
                      >
                        <Money c={e.net} />
                      </More>
                    </td>
                    <td className="num" data-v={e.timeSec ?? 0}>
                      <More detail={`${timeTxt({ sec: e.timeSec ?? 0, known: e.timeKnown ?? 1 })} of crafting`}>
                        {String(e.crafts)}
                      </More>
                    </td>
                    <td className="num">
                      <Money c={perPt} />
                      <div className="bar">
                        <span
                          style={{ width: `${Math.max(2, Math.min(100, (perPt / maxPerPt) * 100)).toFixed(1)}%` }}
                        />
                      </div>
                    </td>
                    {st.skipped || !st.cum ? (
                      <td colSpan={3} className="muted small">
                        skipped – not in the sums
                      </td>
                    ) : (
                      <>
                        <td className="num">{st.cum.pts}</td>
                        <td className="num">
                          <Money c={st.cum.net} />
                        </td>
                        <td className="num">
                          <b>
                            <Money c={st.cum.incl} />
                          </b>
                          <br />
                          <span
                            className="small muted"
                            data-tip-text="Total crafting time up to this row, incl. the Alchemy re-level once you swap"
                          >
                            {fmtDuration(st.cum.time)}
                          </span>
                        </td>
                      </>
                    )}
                    <td>{detailBtn(key)}</td>
                  </tr>
                  {detailRow(key, e)}
                </Fragment>
              )
            })}
            {L.locked.map((e, i) => {
              const key = `L${i}`
              return (
                <Fragment key={key}>
                  <tr className="locked">
                    <td />
                    <td className="num">🔒</td>
                    <td>
                      <b>{profName(e.profId)}</b>
                    </td>
                    <td className="num">
                      {e.from}→{e.to}
                    </td>
                    <td className="num">{e.pts}</td>
                    <td className="num">
                      <More
                        detail={
                          <>
                            spend <Money c={e.spend} /> · safe <Money c={e.netSafe} />
                            <CertNote e={e} />
                          </>
                        }
                      >
                        <Money c={e.net} />
                      </More>
                    </td>
                    <td className="num">{e.crafts}</td>
                    <td className="num">
                      <Money c={e.rankCost / e.pts} />
                    </td>
                    <td colSpan={3} className="muted">
                      needs level {RANKS[3].level} (Artisan) – +{e.extraPts} pt for <Money c={e.extraNet ?? 0} /> more
                      {e.replaces
                        ? `; do ${e.from}→${e.to} in one run instead of step ${L.entries.indexOf(e.replaces) + 1}`
                        : ''}
                    </td>
                    <td>{detailBtn(key)}</td>
                  </tr>
                  {detailRow(key, e)}
                </Fragment>
              )
            })}
          </tbody>
        </table>
      </div>
    </>
  )
}

export function LegacyTab() {
  const busy = useApp((s) => s.busy)
  const run = async () => {
    const app = useApp.getState()
    const form = normalizeForm(app.form)
    app.set({ busy: true })
    try {
      const legacy = await planLegacy(source(), form, app.earned, { onStatus: (m) => useApp.getState().setStatus(m) })
      useApp.getState().set({ legacy })
      useApp.getState().setStatus('')
      useApp.getState().bump()
    } catch (e) {
      console.error(e)
      useApp.getState().setStatus((e as Error).message, true)
    } finally {
      useApp.getState().set({ busy: false })
    }
  }
  useHouseReload(() => useApp.getState().legacy && run(), true)
  return (
    <section className="block panel-head" id="legacy-panel">
      <div className="ph-top">
        <h2>
          Legacy points{' '}
          <span data-tip="legacyPoint" className="info" tabIndex={0}>
            ⓘ
          </span>
        </h2>
        <div className="ph-actions">
          <button type="button" disabled={busy} onClick={run}>
            Find cheapest legacy points
          </button>
        </div>
      </div>
      <p className="ph-desc">Tick the milestones you already have.</p>
      {source().isStatic ? null : <p className="ph-hint">First run: ~150–300 API points, then cached for 30 min</p>}
      <EarnedGrid />
      <div id="legacyResults">
        <Results />
      </div>
    </section>
  )
}
