// Alchemy planner tab: filters, presets, potion list (pick + quantity), shopping list, checklist, timing.
import { useEffect, useRef, useState } from 'react'
import { useHouseReload } from '../useHouseReload'
import {
  ALCH_DEFAULT_QTY,
  ALCH_SUBCLASS,
  alchExpand,
  alchPlan,
  alchVisible,
  craftVsBuy,
  DEFAULT_ALCH_OPTS,
  effSel,
  parseCheck,
  supersededBy,
  type AlchEntry,
  type AlchOpts,
  type Check,
} from '../../domain/alchemy'
import { FIRST_AID } from '../../domain/constants'
import { fmtQty } from '../../domain/names'
import { bulk, makeUnitCost, vendorPrice } from '../../domain/pricing'
import { learnInfo, learnSkill } from '../../domain/recipes'
import { store } from '../../domain/store'
import { loadBooks, loadInfos, loadSeries } from '../../services/loaders'
import { loadAlchemy, type AlchemyData } from '../../services/tabs'
import { normalizeForm, useApp } from '../../state/app'
import { ls } from '../../state/storage'
import { source } from '../../state/source'
import { companion } from '../Companion'
import { Money } from '../format'
import { ICON_URL, ItemLink, More, WIcon } from '../primitives'
import { useSortable } from '../useSortable'
import { IngrCard, PotionCard } from './cards'
import { learnedCell } from './learned'
import { applyCheckEdit, Shop, type CheckEdit } from './Shop'
import { NumberInput } from '../NumberInput'
import { Empty, Notes } from '../blocks'

const SEL_KEY = 'profcost.alchemySel'
const OPT_KEY = 'profcost.alchemyOpts'
const CHECK_KEY = 'profcost.alchemyCheck'
const PRESETS_KEY = 'profcost.alchemyPresets'
const ACTIVE_KEY = 'profcost.alchemyPreset'
const PROF_SHORT: Record<number, string> = { 171: 'Alchemy', [FIRST_AID]: 'First Aid' }

interface Preset {
  sel: Record<string, number>
  opts: AlchOpts
  saved: string
}

const loadSel = () => {
  const o = ls.json<Record<string, unknown>>(SEL_KEY, {})
  return new Map(Object.entries(o).map(([k, v]) => [Number(k), Math.max(1, Math.round(Number(v) || 1))]))
}
const loadOpts = (): AlchOpts => ({ ...DEFAULT_ALCH_OPTS, ...ls.json<Partial<AlchOpts>>(OPT_KEY, {}) })
const loadPresets = (): Record<string, Preset> => {
  const p = ls.json<Record<string, Preset>>(PRESETS_KEY, {})
  return p && typeof p === 'object' ? p : {}
}

function supTag(by: AlchEntry | undefined, on: boolean) {
  if (!by) return null
  return on ? (
    <>
      {' '}
      <span className="tag warn">higher tier selected too: {by.info.name}</span>
    </>
  ) : (
    <>
      {' '}
      <span className="tag">superseded by {by.info.name} (selected)</span>
    </>
  )
}

export function AlchemyTab() {
  const { form, busy, dataVersion, setStatus } = useApp()
  const ctx = normalizeForm(form)
  const [A, setA] = useState<AlchemyData | null>(null)
  const [sel, setSel] = useState(loadSel)
  const [o, setO] = useState(loadOpts)
  const [check, setCheck] = useState<Check>(() => parseCheck(ls.json(CHECK_KEY, {})))
  const [shopVersion, setShopVersion] = useState(0)
  const [presets, setPresets] = useState(loadPresets)
  const [active, setActive] = useState(() => ls.get(ACTIVE_KEY) ?? '')
  const [presetName, setPresetName] = useState('')
  const token = useRef(0)
  const listRef = useRef<HTMLDivElement>(null)
  const shopRef = useRef<HTMLDivElement>(null)

  const saveSel = (s: Map<number, number>) => {
    ls.set(SEL_KEY, JSON.stringify(Object.fromEntries(s)))
    setSel(new Map(s))
  }
  const saveOpts = (next: AlchOpts) => {
    ls.set(OPT_KEY, JSON.stringify(next))
    setO(next)
  }
  const flash = (msg: string, error = false) => {
    setStatus(msg, error)
    setTimeout(() => {
      if (useApp.getState().status.msg === msg) useApp.getState().setStatus('')
    }, 3000)
  }

  const load = async () => {
    useApp.getState().set({ busy: true })
    try {
      setA(await loadAlchemy(source(), ctx, (m) => setStatus(m)))
      setStatus('')
    } catch (e) {
      console.error(e)
      setStatus((e as Error).message, true)
    } finally {
      useApp.getState().set({ busy: false })
    }
  }
  useHouseReload(() => load(), !!A)

  // order books for the shopping list: the potions first (whether enough is listed decides buy vs craft), then the
  // ingredients of the crafted potions; a newer selection cancels an older load
  useEffect(() => {
    if (!A || A.oldProxy || !sel.size) return
    const my = ++token.current
    const timer = setTimeout(async () => {
      const src = source()
      const loadIds = async (ids: number[]) => {
        const todo = [...new Set(ids)].filter((id) => !store.books.has(id))
        if (!todo.length) return true
        setStatus(`Loading ${todo.length} order book(s)…`)
        try {
          await loadBooks(src, todo, false)
          setStatus('')
        } catch (e) {
          setStatus((e as Error).message, true)
        }
        if (my !== token.current) return false
        try {
          await loadSeries(src, todo)
        } catch {
          /* history is optional */
        }
        return my === token.current
      }
      const outs = [...sel.keys()]
        .map((rid) => A.cat.byId.get(rid)?.creates?.[0])
        .filter((out): out is number => !!out && !!bulk(out))
      if (!(await loadIds(outs))) return
      const { craftSel } = alchPlan(A.cat, ctx, effSel(sel, check), o)
      const { need } = alchExpand(A.cat, ctx, craftSel)
      const infoTodo = [...need.keys()].filter((id) => !store.infos.has(id))
      if (infoTodo.length) {
        await loadInfos(src, infoTodo)
        if (my !== token.current) return
      }
      if (!(await loadIds([...need.keys()].filter((id) => vendorPrice(A.cat, id) == null && !!bulk(id))))) return
      setShopVersion((v) => v + 1)
    }, 300)
    return () => clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [A, sel, o, check, ctx.level, ctx.faction, ctx.travel])

  useSortable(listRef, [A, sel, o, ctx.level, dataVersion])
  useSortable(shopRef, [shopVersion, check])

  const onEdit = (e: CheckEdit) => {
    const next = applyCheckEdit(check, e)
    if (e.kind === 'reset') ls.remove(CHECK_KEY)
    else ls.set(CHECK_KEY, JSON.stringify(next))
    setCheck(next)
  }

  // presets
  const savePreset = () => {
    const name = (presetName.trim() || active).slice(0, 40)
    if (!name) {
      flash('Type a name for the preset first.', true)
      return
    }
    if (!sel.size && !confirm('No potions are selected – save the filters only?')) return
    if (presets[name] && name !== active && !confirm(`Replace the existing preset "${name}"?`)) return
    const next = { ...presets, [name]: { sel: Object.fromEntries(sel), opts: o, saved: new Date().toISOString() } }
    ls.set(PRESETS_KEY, JSON.stringify(next))
    ls.set(ACTIVE_KEY, name)
    setPresets(next)
    setActive(name)
    setPresetName('')
    flash(`Preset "${name}" saved (${sel.size} potion${sel.size === 1 ? '' : 's'}).`)
  }
  const applyPreset = (name: string) => {
    const pr = presets[name]
    ls.set(ACTIVE_KEY, pr ? name : '')
    setActive(pr ? name : '')
    if (!pr) return
    saveOpts({ ...DEFAULT_ALCH_OPTS, ...pr.opts })
    saveSel(new Map(Object.entries(pr.sel ?? {}).map(([k, v]) => [Number(k), Math.max(1, Math.round(Number(v) || 1))])))
    if (A) flash(`Preset "${name}" loaded.`)
    else void load()
  }
  const deletePreset = () => {
    if (!active || !confirm(`Delete the preset "${active}"? (Your current selection stays.)`)) return
    const next = { ...presets }
    delete next[active]
    ls.set(PRESETS_KEY, JSON.stringify(next))
    ls.remove(ACTIVE_KEY)
    setPresets(next)
    setActive('')
    flash(`Preset "${active}" deleted.`)
  }

  // companion tooltip for ingredient / potion links
  const linkOf = (t: EventTarget | null) => {
    const a = (t as Element)?.closest?.('a[data-item]') as HTMLElement | null
    const id = a ? Number(a.dataset.item) : null
    return a && id && A && (A.usedIn.has(id) || A.potionByOut.has(id)) ? { a, id } : null
  }
  const showCard = (id: number, at: { x: number; y: number }) => {
    if (!A) return
    const potion = A.potionByOut.has(id)
    companion.show(
      `al:${id}`,
      () =>
        potion ? (
          <PotionCard A={A} sel={sel} ctx={ctx} o={o} out={id} />
        ) : (
          <IngrCard A={A} sel={sel} ctx={ctx} o={o} id={id} />
        ),
      potion ? 'potion' : '',
      at,
    )
  }

  const vis = A ? alchVisible(A.list, ctx, o) : []
  const unitCost = A ? makeUnitCost(A.cat, ctx) : null
  const sup = A ? supersededBy(A.list, sel) : new Map()
  const hiddenSel = [...sel.keys()].filter((id) => !vis.some((x) => x.r.id === id)).length
  const names = Object.keys(presets).sort((a, b) => a.localeCompare(b))
  const filter = (k: keyof AlchOpts) => ({
    checked: !!o[k],
    onChange: (e: React.ChangeEvent<HTMLInputElement>) => saveOpts({ ...o, [k]: e.target.checked }),
  })

  return (
    <div
      onMouseMove={(e) => companion.move(e.clientX, e.clientY)}
      onMouseOver={(e) => {
        const l = linkOf(e.target)
        if (l) showCard(l.id, { x: e.clientX, y: e.clientY })
      }}
      onMouseOut={(e) => {
        const l = linkOf(e.target)
        if (l && !l.a.contains(e.relatedTarget as Node)) companion.hide()
      }}
      onFocus={(e) => {
        const l = linkOf(e.target)
        if (l) {
          const r = l.a.getBoundingClientRect()
          showCard(l.id, { x: r.left, y: r.bottom - 16 })
        }
      }}
      onBlur={(e) => {
        if (linkOf(e.target)) companion.hide()
      }}
    >
      <section className="block panel-head">
        <div className="ph-top">
          <h2>
            Alchemy planner{' '}
            <span data-tip="alchemyPlanner" className="info" tabIndex={0}>
              ⓘ
            </span>
          </h2>
          <div className="ph-actions">
            <button type="button" disabled={busy} onClick={load}>
              Load potions
            </button>
          </div>
        </div>
        <p className="ph-desc">
          Potions &amp; elixirs you can use at your level: tick them, set how many, and get the shopping list.
        </p>
        <div className="ph-row">
          <span className="ph-label">Show</span>
          <div className="ph-fields">
            <label className="fchip">
              <input type="checkbox" {...filter('pot')} />
              Potions
            </label>
            <label className="fchip">
              <input type="checkbox" {...filter('elix')} />
              Elixirs
            </label>
            <label className="fchip" data-tip-text="Also list the healing potions First Aid makes in WoW Forever">
              <input type="checkbox" {...filter('fa')} />
              First Aid potions
            </label>
          </div>
        </div>
        <div className="ph-row">
          <span className="ph-label">Skill</span>
          <div className="ph-fields">
            <label>
              Alchemy{' '}
              <NumberInput
                min={1}
                max={300}
                value={o.skill}
                onChange={(e) =>
                  saveOpts({ ...o, skill: Math.max(1, Math.min(300, Math.round(Number(e.target.value) || 1))) })
                }
              />
            </label>
            <label>
              First Aid{' '}
              <NumberInput
                min={1}
                max={300}
                value={o.faSkill}
                onChange={(e) =>
                  saveOpts({ ...o, faSkill: Math.max(1, Math.min(300, Math.round(Number(e.target.value) || 1))) })
                }
              />
            </label>
            <label className="switch">
              <input type="checkbox" {...filter('skillOn')} />
              <span className="sw" />
              Only craftable at my skill
            </label>
          </div>
        </div>
        <div className="ph-row">
          <span className="ph-label">Cost</span>
          <div className="ph-fields">
            <label
              className="switch"
              data-tip-text="On: selected potions that are cheaper to buy (Craft vs buy) are bought on the AH instead of crafted, so their ingredients drop out of the list. Off: everything is crafted (e.g. when leveling)."
            >
              <input type="checkbox" {...filter('buyCheaper')} />
              <span className="sw" />
              Buy potions on the AH when cheaper
            </label>
            <label className="switch">
              <input type="checkbox" {...filter('learn')} />
              <span className="sw" />
              Include recipe learn cost in total
            </label>
          </div>
        </div>
        <div className="ph-row ph-divided">
          <span className="ph-label">Presets</span>
          <div className="ph-fields">
            <label data-tip="alchemyPreset">
              Preset{' '}
              <select value={presets[active] ? active : ''} onChange={(e) => applyPreset(e.target.value)}>
                <option value="">— choose a preset —</option>
                {names.map((n) => {
                  const k = Object.keys(presets[n].sel ?? {}).length
                  return (
                    <option key={n} value={n}>
                      {n} ({k} potion{k === 1 ? '' : 's'})
                    </option>
                  )
                })}
              </select>
            </label>
            <label>
              Save as{' '}
              <input
                type="text"
                maxLength={40}
                placeholder={active || 'e.g. Raid night'}
                value={presetName}
                onChange={(e) => setPresetName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    savePreset()
                  }
                }}
              />
            </label>
            <button type="button" className="secondary" onClick={savePreset}>
              Save preset
            </button>
            <button type="button" className="secondary" disabled={!active} onClick={deletePreset}>
              Delete
            </button>
          </div>
        </div>
      </section>
      <div id="alchList" ref={listRef} key={`list-${dataVersion}-${A ? 1 : 0}`}>
        {A?.oldProxy ? (
          <section className="block">
            <p className="error">
              The backend is an older version without item levels and icons – update and restart it, then reload this
              page.
            </p>
          </section>
        ) : A && unitCost ? (
          <section className="block">
            <h2>
              Potions &amp; elixirs for level {ctx.level}{' '}
              <span className="small muted">
                · {vis.length} of {A.list.length}
                {hiddenSel ? ` · ${hiddenSel} selected item(s) hidden by the filters (still in the shopping list)` : ''}
              </span>
            </h2>
            {vis.length ? (
              <>
                <div className="alch-legend">
                  <span>
                    <b>Skill needed</b>: Alchemy or First Aid skill to learn, then{' '}
                    <span style={{ color: '#ff8040' }}>orange</span> / <span style={{ color: '#ffff00' }}>yellow</span>{' '}
                    / <span style={{ color: '#40bf40' }}>green</span> / <span style={{ color: '#808080' }}>grey</span>{' '}
                    from
                  </span>
                  <span>
                    <b>Ingredients</b>: per craft, cost at the lowest listing
                  </span>
                  <span>
                    <b>Craft vs buy</b>: which is cheaper per potion, and by how much
                  </span>
                  <span>
                    <b>Greyed out</b>: a higher tier of the same potion is selected
                  </span>
                </div>
                <div className="scroll">
                  <table className="alch-table">
                    <thead>
                      <tr>
                        <th />
                        <th>Potion / effect</th>
                        <th className="num" data-dir="desc">
                          Req. level
                        </th>
                        <th>Ingredients (per craft)</th>
                        <th className="num">Skill needed</th>
                        <th>Recipe from</th>
                        <th className="num">
                          Craft cost
                          <br />
                          per potion
                        </th>
                        <th className="num">
                          AH price
                          <br />
                          per potion
                        </th>
                        <th className="num">Craft vs buy</th>
                        <th>How many</th>
                      </tr>
                    </thead>
                    <tbody>
                      {vis.map((x) => {
                        const { r, out, info, yld } = x
                        const on = sel.has(r.id)
                        const qty = sel.get(r.id) ?? ALCH_DEFAULT_QTY
                        const by = sup.get(r.id)
                        const cvb = craftVsBuy(A.cat, r, unitCost)
                        const { per, buy, diff } = cvb
                        const b = bulk(out)
                        const mat = per == null ? null : per * yld
                        const li = learnInfo(A.cat, r, ctx.faction, ctx.travel === true)
                        const lsk = learnSkill(r)
                        const [co, cy, cg, cgr] = r.colors
                        return (
                          <tr
                            key={r.id}
                            className={[on ? 'alch-on' : '', by ? (on ? 'alch-superseded-on' : 'alch-superseded') : '']
                              .filter(Boolean)
                              .join(' ')}
                            data-rid={r.id}
                          >
                            <td data-v={on ? 1 : 0}>
                              <input
                                type="checkbox"
                                checked={on}
                                aria-label={`Select ${info.name}`}
                                onChange={(e) => {
                                  const next = new Map(sel)
                                  if (e.target.checked) next.set(r.id, qty)
                                  else next.delete(r.id)
                                  saveSel(next)
                                }}
                              />
                            </td>
                            <td data-v={(info.name ?? '').toLowerCase()}>
                              <div className="alch-name">
                                {info.icon ? (
                                  <img
                                    className="wicon big"
                                    src={ICON_URL(info.icon).replace('/small/', '/medium/')}
                                    alt=""
                                    loading="lazy"
                                    width={30}
                                    height={30}
                                  />
                                ) : null}
                                <div>
                                  <ItemLink cat={A.cat} id={out} ownIcon />{' '}
                                  <span className="tag">{ALCH_SUBCLASS[info.subclass as number]}</span>
                                  {x.prof === FIRST_AID ? (
                                    <>
                                      {' '}
                                      <span className="tag good">First Aid</span>
                                    </>
                                  ) : null}
                                  <span className="sup-tag">{supTag(by, on)}</span>
                                  {yld !== 1 ? (
                                    <>
                                      {' '}
                                      <span className="small muted">×{fmtQty(yld)} per craft</span>
                                    </>
                                  ) : null}
                                  {info.use ? <div className="alch-effect">{info.use}</div> : null}
                                </div>
                              </div>
                            </td>
                            <td className="num" data-v={info.reqLevel ?? 1}>
                              {info.reqLevel ?? <span data-tip-text="No level requirement">1</span>}
                            </td>
                            <td data-v={mat ?? 1e12}>
                              <ul className="ingr">
                                {r.reagents.map(([id, q]) => {
                                  const u = unitCost(id)
                                  const src =
                                    u?.source === 'vendor' ? ' · vendor' : u?.source === 'craft' ? ' · crafted' : ''
                                  return (
                                    <li key={id}>
                                      <WIcon icon={store.infos.get(id)?.icon} />
                                      <span className="q">{fmtQty(q)}×</span>
                                      <ItemLink cat={A.cat} id={id} ownIcon />
                                      <span className="p">
                                        {u ? <Money c={u.price * q} /> : <span className="muted">no price</span>}
                                        {src}
                                      </span>
                                    </li>
                                  )
                                })}
                              </ul>
                            </td>
                            <td className="num" data-v={lsk.skill}>
                              <span className="small muted">{PROF_SHORT[x.prof] ?? ''}</span>{' '}
                              <b>
                                {lsk.guessed ? '~' : ''}
                                {lsk.skill}
                              </b>
                              <br />
                              <span className="small">
                                <span style={{ color: '#ff8040' }}>{co}</span>{' '}
                                <span style={{ color: '#ffff00' }}>{cy}</span>{' '}
                                <span style={{ color: '#40bf40' }}>{cg}</span>{' '}
                                <span style={{ color: '#808080' }}>{cgr}</span>
                              </span>
                            </td>
                            <td>{learnedCell(A.cat, li)}</td>
                            <td className="num">
                              <Money c={per} />
                            </td>
                            <td className="num">
                              <Money c={buy} />
                              {b?.stale ? (
                                <>
                                  <br />
                                  <span className="tag">not listed</span>
                                </>
                              ) : null}
                            </td>
                            <td className="num" data-v={diff ?? -1e12}>
                              {diff == null ? (
                                <span className="small muted">—</span>
                              ) : diff >= 0 ? (
                                <More
                                  detail={
                                    <>
                                      Crafting saves <Money c={diff} /> per potion vs buying the cheapest listing
                                      {b?.stale ? ' (no listing now – recent median)' : ''}.
                                    </>
                                  }
                                >
                                  <span className="tag good">craft</span> <Money c={diff} />
                                </More>
                              ) : (
                                <More
                                  detail={
                                    <>
                                      Buying the cheapest listing is <Money c={-diff} /> cheaper per potion than
                                      crafting it{b?.stale ? ' (no listing now – recent median)' : ''}.
                                    </>
                                  }
                                >
                                  <span className="tag warn">buy</span> <Money c={-diff} />
                                </More>
                              )}
                            </td>
                            <td data-v={on ? qty : 0}>
                              <NumberInput
                                size="sm"
                                className="alch-qty"
                                min={1}
                                step={1}
                                defaultValue={qty}
                                disabled={!on}
                                aria-label={`How many ${info.name}`}
                                onChange={(e) => {
                                  const v = Math.max(1, Math.round(Number(e.target.value) || 1))
                                  if (sel.has(r.id)) {
                                    const next = new Map(sel)
                                    next.set(r.id, v)
                                    saveSel(next)
                                  }
                                }}
                              />
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
                <Notes
                  items={[
                    'Craft cost uses each ingredient’s lowest listing (vendor items at vendor price).',
                    'The shopping list below walks the real order books.',
                    'AH price = the potion’s cheapest listing.',
                  ]}
                />
              </>
            ) : (
              <Empty title="Nothing matches" hint="Raise the character level or loosen the filters." />
            )}
          </section>
        ) : null}
      </div>
      <div id="alchShop" ref={shopRef} key={`shop-${shopVersion}`}>
        {A && !A.oldProxy ? (
          sel.size ? (
            shopVersion > 0 ? (
              <Shop
                cat={A.cat}
                ctx={ctx}
                o={o}
                sel={sel}
                check={check}
                onEdit={onEdit}
                onClear={() => saveSel(new Map())}
              />
            ) : (
              <section className="block">
                <Empty title="Loading the shopping list…" />
              </section>
            )
          ) : (
            <section className="block">
              <Empty title="No potions picked yet" hint="Tick potions above to get the shopping list." />
            </section>
          )
        ) : null}
      </div>
    </div>
  )
}
