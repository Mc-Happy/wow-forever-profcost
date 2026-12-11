// Enchant planner: load a WoW Forever character from the Blizzard armory, value every enchant that fits each equipped
// item with the build's stat weights, price it from the AH, and show what an enchanter needs to make it.
import { useEffect, useMemo, useRef, useState } from 'react'
import { useHouseReload } from '../useHouseReload'
import type { Copper } from '../../api/types'
import { auctionatorEntries } from '../../domain/auctionator'
import { findPreset, fullWeights, PRESETS, presetKey, type Preset, type Weights } from '../../domain/buildWeights'
import type { Character } from '../../domain/character'
import { statSheet, type StatChange } from '../../domain/charStats'
import { STAT_KEYS, STAT_LABEL, type StatKey } from '../../domain/enchantEffect'
import {
  afterHave,
  applyChoices,
  chatMoney,
  enchanterAsks,
  enchanterWhisper,
  nearMisses,
  planAll,
  recipeLines,
  shoppingList,
  tiers,
  type Choices,
  type ChosenPlan,
  type MatLine,
  type NearMiss,
  type Option,
  type PlanPick,
  type RecipeLine,
  type SlotPlan,
} from '../../domain/enchantPlan'
import { itemName } from '../../domain/names'
import { loadEnchantTab, type EnchantData } from '../../services/enchants'
import { useApp } from '../../state/app'
import { useCharacter } from '../../state/character'
import { partyChars, useParty } from '../../state/party'
import { partyCrafters } from '../../domain/party'
import { ENCHANTING } from '../../domain/enchantCatalog'
import { ByParty } from '../party/shared'
import { SheetHeader } from '../Band'
import { CharacterLanding } from '../character/Landing'
import { PaperDoll } from '../character/PaperDoll'
import { ProfessionStrip, SpecBand } from '../character/SpecBand'
import { source } from '../../state/source'
import { ls } from '../../state/storage'
import { fmtPts, Money, Pts } from '../format'
import { deviations, normName, parseLive, type LiveParse, type Planned } from '../../domain/ahPaste'
import { store } from '../../domain/store'
import { Dev } from '../priceCards'
import { AnomalyTag, copyText, ItemLink, Tip, WIcon } from '../primitives'
import { useSortable } from '../useSortable'
import { OptionDetail, Spark, StatList, statText, WIconFor } from './cards'
import { NumberInput } from '../NumberInput'
import { Notes } from '../blocks'

const OPTS_KEY = 'profcost.enchantOpts'
const weightsKey = (slug: string) => `profcost.enchantWeights.${slug}`
const manualKey = (slug: string) => `profcost.enchantManual.${slug}`
const haveKey = (slug: string) => `profcost.enchantHave.${slug}`

interface Opts {
  /** gold per enchant for the enchanter */
  tipG: number
  /** gold, 0 = no budget */
  budgetG: number
  showBlocked: boolean
  /** Enchanting skill of your enchanter, 0 = any enchanter */
  enchanterSkill: number
  /** add the formulas / patterns / schematics / plans the picks need to the shopping list */
  withRecipes: boolean
  /** least gain (weight points) per gold an enchant or a step up must give; 0 = any gain */
  minPerGold: number
}
const DEFAULT_OPTS: Opts = {
  tipG: 0,
  budgetG: 0,
  showBlocked: false,
  enchanterSkill: 0,
  withRecipes: false,
  minPerGold: 5,
}

interface SavedWeights {
  preset: string
  weights: Partial<Weights>
}

const QUALITY: Record<string, number> = { POOR: 0, COMMON: 1, UNCOMMON: 2, RARE: 3, EPIC: 4, LEGENDARY: 5 }

const fmtRateG = (v: number) => (v >= 10 ? v.toFixed(0) : v >= 1 ? v.toFixed(1) : v.toFixed(2))
const fmtPerGold = (v: number | null) =>
  v == null ? '—' : v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(1) : v.toFixed(2)

function fmtStat(v: number, pct?: boolean) {
  return pct
    ? `${v.toFixed(2)}%`
    : Math.abs(v) >= 100 || Number.isInteger(v)
      ? Math.round(v).toLocaleString('en-US')
      : v.toFixed(1)
}
const signed = (v: number, pct?: boolean) => `${v > 0 ? '+' : v < 0 ? '−' : '±'}${fmtStat(Math.abs(v), pct)}`

type SheetRow = ReturnType<typeof statSheet>[number]['rows'][number]

/** Hover card of one stat: where it comes from, what the plan changes and what that is worth to the build. */
function StatCard({ r, unit }: { r: SheetRow; unit: string }) {
  const pct = r.def.pct
  return (
    <>
      <div className="en-tip-head">
        <WIcon icon={r.def.icon} />
        <b>{r.def.label}</b>
        <span className="en-tip-val">
          {fmtStat(r.value, pct)}
          {r.delta ? (
            <>
              {' → '}
              <b className={r.delta > 0 ? 'good' : 'bad'}>{fmtStat(r.value + r.delta, pct)}</b>
            </>
          ) : null}
        </span>
      </div>
      <table className="cb en-tip-cb">
        <tbody>
          {r.base != null ? (
            <>
              <tr>
                <td>Base</td>
                <td className="num">{fmtStat(r.base, pct)}</td>
              </tr>
              <tr>
                <td>Gear, talents, buffs</td>
                <td className="num">{signed(r.value - r.base, pct)}</td>
              </tr>
            </>
          ) : null}
          <tr className={r.base != null ? 'cb-sum' : ''}>
            <td>Now</td>
            <td className="num">
              <b>{fmtStat(r.value, pct)}</b>
            </td>
          </tr>
          {r.sources.map((x, i) => (
            <tr key={i}>
              <td className="muted">
                {x.slot}: {x.text}
              </td>
              <td className={`num ${x.amount > 0 ? 'good' : 'bad'}`}>{signed(x.amount, pct)}</td>
            </tr>
          ))}
          {r.delta ? (
            <tr className="cb-sum">
              <td>After the plan</td>
              <td className="num">
                <b>{fmtStat(r.value + r.delta, pct)}</b>
              </td>
            </tr>
          ) : null}
        </tbody>
      </table>
      <div className="small muted">
        {r.weight > 0 ? (
          <>
            Your weights: 1 {r.def.label} = {r.weight} {unit}
            {r.worth ? ` · the plan: ${signed(r.worth)} ${unit}` : ''}
          </>
        ) : r.def.from?.length ? (
          'Not valued by your stat weights.'
        ) : (
          'No enchant adds this directly.'
        )}
        {r.delta && r.def.from?.some((k) => k === 'agi' || k === 'str' || k === 'int')
          ? ' Derived attack power / crit / mana are not recalculated.'
          : ''}
      </div>
    </>
  )
}

function StatSheet({ sheet, unit }: { sheet: ReturnType<typeof statSheet>; unit: string }) {
  const anyDelta = sheet.some((g) => g.rows.some((r) => Math.abs(r.delta) > 1e-9))
  return (
    <div className="en-sheet">
      {sheet.map((g) => (
        <div key={g.group} className={`en-sheet-group${g.group === 'Resistances' ? ' inline' : ''}`}>
          <div className="en-sheet-k">{g.group}</div>
          {g.rows.map((r) => (
            <div
              key={r.def.key}
              className={`en-sheet-row has-more${r.weight > 0 ? ' valued' : ''}`}
              tabIndex={0}
              aria-label={`${r.def.label} ${fmtStat(r.value, r.def.pct)}`}
            >
              <WIcon icon={r.def.icon} />
              <span className="en-sheet-label">{r.def.label}</span>
              <b className="en-sheet-val">{fmtStat(r.value, r.def.pct)}</b>
              <span className="en-sheet-delta">
                {r.delta ? <span className={r.delta > 0 ? 'good' : 'bad'}>{signed(r.delta, r.def.pct)}</span> : null}
              </span>
              <span className={r.sources.length ? 'more wide' : 'more'}>
                <StatCard r={r} unit={unit} />
              </span>
            </div>
          ))}
        </div>
      ))}
      <p className="small muted en-sheet-note">
        Bright = valued by your weights{anyDelta ? ' · green / red = change from the planned enchants' : ''} · hover a
        stat for details
      </p>
    </div>
  )
}

function WeightsEditor({
  preset,
  weights,
  onPreset,
  onWeight,
  onReset,
}: {
  preset: Preset | null
  weights: Weights
  onPreset: (key: string) => void
  onWeight: (k: StatKey, v: number) => void
  onReset: () => void
}) {
  return (
    <details className="adv en-weights">
      <summary>
        <span className="adv-title">Stat weights</span>{' '}
        <span className="adv-sum">
          {preset ? `${preset.className} – ${preset.spec}` : 'custom'} · 1 point = 1 {preset?.unit ?? 'point'}
        </span>
      </summary>
      <div>
        <div className="row">
          <label>
            Preset{' '}
            <select value={preset ? presetKey(preset) : ''} onChange={(e) => onPreset(e.target.value)}>
              {PRESETS.map((p) => (
                <option key={presetKey(p)} value={presetKey(p)}>
                  {p.className} – {p.spec}
                </option>
              ))}
            </select>
          </label>
          <button type="button" className="secondary" onClick={onReset}>
            Reset to preset
          </button>
        </div>
        {preset?.note ? <p className="small muted">{preset.note}</p> : null}
        <div className="en-weight-grid">
          {STAT_KEYS.map((k) => (
            <label key={k} className={weights[k] ? '' : 'muted'}>
              <span>{STAT_LABEL[k]}</span>
              <NumberInput
                size="sm"
                step={0.1}
                value={weights[k]}
                aria-label={`Weight of ${STAT_LABEL[k]}`}
                onChange={(e) => onWeight(k, Number(e.target.value))}
              />
            </label>
          ))}
        </div>
        <Notes
          open
          items={[
            'An enchant’s value = Σ weight × stat; percent stats (crit, hit, dodge …) count per 1%.',
            'Rankings update as you type; weights are saved for this character.',
          ]}
        />
      </div>
    </details>
  )
}

function OptionRow({
  o,
  d,
  open,
  toggle,
  manual,
  setManual,
  picked = false,
  onUse,
}: {
  o: Option
  d: EnchantData
  open: boolean
  toggle: () => void
  manual: number | undefined
  setManual: (v: number | null) => void
  /** this is the slot's enchant in the plan */
  picked?: boolean
  /** put this tier in the plan */
  onUse?: () => void
}) {
  const c = o.cand
  return (
    <>
      <tr className={`en-opt${o.blocked ? ' fv-off' : ''}${open ? ' open' : ''}`}>
        <td data-v={c.name.toLowerCase()}>
          <button type="button" className="linkish" aria-expanded={open} onClick={toggle}>
            {open ? '▾' : '▸'}
          </button>{' '}
          <WIconFor c={c} />
          {c.kind === 'item' ? (
            <ItemLink cat={d.items} id={c.id} ownIcon />
          ) : (
            <a href={`https://www.wowhead.com/forever/spell=${c.id}`} target="_blank" rel="noopener">
              {c.name}
            </a>
          )}
          {picked ? (
            <>
              {' '}
              <span className="tag">in plan</span>
            </>
          ) : onUse ? (
            <>
              {' '}
              <button type="button" className="linkish small" onClick={onUse}>
                use this
              </button>
            </>
          ) : null}
          {o.blocked ? (
            <>
              {' '}
              <span className="tag warn">{o.blocked}</span>
            </>
          ) : null}
          {c.effect.situational || c.effect.unparsed ? (
            <>
              {' '}
              <span
                className="tag"
                data-tip-text="A proc or a special effect – it has no fixed stats. Type how many points it is worth to you in its details."
              >
                {manual != null ? 'your value' : 'special'}
              </span>
            </>
          ) : null}
        </td>
        <td>
          <StatList stats={c.effect.stats} fallback={c.effect.text} />
        </td>
        <td className="num" data-v={o.gain}>
          {o.gain > 0 ? (
            <Pts v={o.gain} bold />
          ) : (
            <span className="muted">
              <Pts v={o.gain} />
            </span>
          )}
        </td>
        <td className="num" data-v={o.cost.total ?? 1e15}>
          <Money c={o.cost.total} />
          <div className="small muted">
            {o.cost.how === 'enchanter'
              ? 'reagents' + (o.cost.tip ? ' + tip' : '')
              : o.cost.how === 'buy'
                ? 'buy on AH'
                : o.cost.how === 'craft'
                  ? 'craft'
                  : 'no price'}
            {o.cost.byParty ? <ByParty who={o.cost.byParty} /> : null}
          </div>
        </td>
        <td className="num" data-v={o.perGold ?? -1}>
          {fmtPerGold(o.perGold)}
        </td>
      </tr>
      {open ? (
        <tr className="en-detail">
          <td colSpan={5}>
            <OptionDetail o={o} d={d} manual={manual} setManual={setManual} />
          </td>
        </tr>
      ) : null}
    </>
  )
}

/** One cell chip per reagent: icon, qty × AH price, source, anomaly and the live deviation when a paste exists. */
function MatChips({ o, d, live }: { o: Option; d: EnchantData; live: LiveParse | null }) {
  const c = o.cost
  if (c.how === 'buy' && c.buy && !c.buy.noPrice)
    return (
      <span className="en-mats-inline">
        <span className="en-mat">
          <WIcon icon={store.infos.get(o.cand.id)?.icon} />
          <span>
            AH <Money c={c.buy.cost} /> <AnomalyTag id={o.cand.id} side="buy" />
            <LiveDev id={o.cand.id} unit={c.buy.cost} d={d} live={live} />
          </span>
        </span>
      </span>
    )
  if (!c.mats.length) return <span className="small muted">—</span>
  return (
    <span className="en-mats-inline">
      {c.mats.map((l) => (
        <span key={l.id} className="en-mat" data-tip-text={`${itemName(d.items, l.id)} · ${SRC[l.source]}`}>
          <WIcon icon={store.infos.get(l.id)?.icon} />
          <span>
            {Number.isInteger(l.qty) ? l.qty : l.qty.toFixed(2)}× <Money c={l.unit} />
            <span className="small muted"> {SRC[l.source]}</span> <AnomalyTag id={l.id} side="buy" />
            {l.source === 'ah' && l.unit != null ? <LiveDev id={l.id} unit={l.unit} d={d} live={live} /> : null}
          </span>
        </span>
      ))}
      {c.tip ? (
        <span className="en-mat small muted">
          + tip <Money c={c.tip} />
        </span>
      ) : null}
    </span>
  )
}

const SRC: Record<MatLine['source'], string> = { vendor: 'vendor', ah: 'AH', craft: 'crafted', none: 'no price' }

function LiveDev({ id, unit, d, live }: { id: number; unit: Copper; d: EnchantData; live: LiveParse | null }) {
  const row = live?.rows.get(normName(itemName(d.items, id)))
  if (!row || unit <= 0) return null
  return (
    <span data-tip-text={`live lowest ${chatMoney(row.price)}`}>
      {' '}
      <Dev vs={row.price / unit - 1} />
    </span>
  )
}

const stepTitle = (to: Option | null, from: Option | null, left: Copper | null) => {
  if (!to) return 'No enchant in this slot'
  const extra = (to.cost.total ?? 0) - (from?.cost.total ?? 0)
  const over = left == null ? 0 : extra - Math.max(0, left)
  return `${to.cand.name}: ${to.gain >= 0 ? '+' : ''}${fmtPts(to.gain)} pts for ${chatMoney(to.cost.total ?? 0)} (${
    extra >= 0 ? '+' : '−'
  }${chatMoney(Math.abs(extra))}${over > 0 ? `, ${chatMoney(over)} over budget` : ''})`
}

function SlotPlanRow({
  s,
  d,
  opts,
  pick,
  basePick,
  chosen,
  included,
  near,
  left,
  live,
  minPerGold,
  onInclude,
  onChoose,
  manual,
  setManual,
}: {
  s: SlotPlan
  d: EnchantData
  opts: Opts
  /** the enchant in the plan for this slot (after the user's choices) */
  pick: Option | null
  /** the optimiser's pick */
  basePick: Option | null
  /** the user stepped this slot */
  chosen: boolean
  included: boolean
  near: NearMiss | null
  /** budget left after the plan (negative = over), null = no budget */
  left: Copper | null
  live: LiveParse | null
  /** the efficiency limit (points per gold) */
  minPerGold: number
  onInclude: (v: boolean) => void
  onChoose: (key: string | null) => void
  manual: Record<string, number>
  setManual: (key: string, v: number | null) => void
}) {
  const [open, setOpen] = useState(false)
  const [openOpt, setOpenOpt] = useState<string | null>(null)
  const g = s.gear
  const steps: (Option | null)[] = [null, ...tiers(s)]
  const idx = Math.max(0, pick ? steps.findIndex((o) => o?.cand.key === pick.cand.key) : 0)
  const usable = steps.length > 1
  const skill = pick ? enchanterAsks([{ slot: s, option: pick }])[0] : undefined
  const list = s.options.filter((o) => opts.showBlocked || !o.blocked)
  const tierKeys = new Set(steps.map((o) => o?.cand.key))
  const step = (i: number) => onChoose(steps[i]?.cand.key ?? null)
  const expand = () => {
    if (!open && pick) setOpenOpt(pick.cand.key)
    setOpen(!open)
  }
  return (
    <>
      <tr id={`en-slot-${g.slot}`} className={`en-slot${open ? ' open' : ''}${included ? '' : ' fv-off'}`}>
        <td>
          <input
            type="checkbox"
            aria-label={`Include ${g.slotName}`}
            data-tip-text={
              pick ? 'Untick to leave this slot out of the plan' : "Tick to add this slot's cheapest enchant"
            }
            checked={included && pick != null}
            disabled={!usable}
            onChange={(e) => onInclude(e.target.checked)}
          />
        </td>
        <td>
          <button type="button" className="linkish" aria-expanded={open} onClick={expand}>
            {open ? '▾' : '▸'} {g.slotName}
          </button>
          <div className="small">
            <a
              href={`https://www.wowhead.com/forever/item=${g.id}`}
              target="_blank"
              rel="noopener"
              className={`q${QUALITY[g.quality] ?? 1}`}
              data-item={g.id}
            >
              {g.name}
            </a>
          </div>
          <div className="small muted">
            {g.sub}
            {d.itemLevels.get(g.id) != null ? ` · ilvl ${d.itemLevels.get(g.id)}` : ''}
          </div>
        </td>
        <td>
          {g.enchant ? (
            <>
              {g.enchant.display.replace(/^Enchanted:\s*/, '')}
              <div className="small muted">
                worth <Pts v={s.current} sign={false} />
              </div>
            </>
          ) : (
            <span className="muted">none</span>
          )}
        </td>
        <td>
          {!included ? (
            <span className="muted">left out</span>
          ) : !usable ? (
            <span className="muted">{s.options.length ? 'no upgrade' : 'no enchant fits'}</span>
          ) : (
            <>
              <span className="en-step">
                <button
                  type="button"
                  className="secondary"
                  disabled={idx <= 0}
                  data-tip-text={idx > 0 ? `Lower tier – ${stepTitle(steps[idx - 1], pick, left)}` : undefined}
                  aria-label="Lower tier"
                  onClick={() => step(idx - 1)}
                >
                  ◀
                </button>
                <span className="en-step-name">
                  {pick ? (
                    <>
                      <WIconFor c={pick.cand} />
                      {pick.cand.kind === 'item' ? (
                        <ItemLink cat={d.items} id={pick.cand.id} ownIcon />
                      ) : (
                        <a
                          href={`https://www.wowhead.com/forever/spell=${pick.cand.id}`}
                          target="_blank"
                          rel="noopener"
                        >
                          {shortName(pick.cand.name)}
                        </a>
                      )}
                    </>
                  ) : (
                    <span className="muted">no enchant</span>
                  )}
                </span>
                <button
                  type="button"
                  className="secondary"
                  disabled={idx >= steps.length - 1}
                  data-tip-text={
                    idx < steps.length - 1 ? `Higher tier – ${stepTitle(steps[idx + 1], pick, left)}` : undefined
                  }
                  aria-label="Higher tier"
                  onClick={() => step(idx + 1)}
                >
                  ▶
                </button>
              </span>
              <div className="small muted">
                {pick ? <StatList stats={pick.cand.effect.stats} fallback={pick.cand.effect.text} /> : null}
                {skill && skill.skill > 1 ? ` · Enchanting ${skill.guessed ? '~' : ''}${skill.skill}` : ''}
                {chosen && pick?.cand.key !== basePick?.cand.key ? (
                  <>
                    {' '}
                    <span
                      className="tag"
                      data-tip-text={`Planner's pick: ${basePick ? basePick.cand.name : 'none'} – click to go back`}
                      onClick={() => onChoose(basePick?.cand.key ?? null)}
                    >
                      your pick ↺
                    </span>
                  </>
                ) : null}
              </div>
              {near ? (
                <div className="small muted en-near">
                  next: {shortName(near.option.cand.name)} gives{' '}
                  {statText(near.option.cand.effect.stats, near.option.cand.effect.text)}, worth{' '}
                  <Pts v={near.extraGain} />, for {near.extraCost < 0 ? '−' : ''}
                  <Money c={Math.abs(near.extraCost)} /> more ·{' '}
                  {near.kind === 'budget' ? (
                    <>
                      <Money c={near.over} /> over budget
                    </>
                  ) : near.kind === 'efficiency' ? (
                    <span
                      data-tip-text={`This step gives ${fmtRateG(near.over)} points per gold – below your "Min gain / g" limit of ${minPerGold}. Lower the limit (or use ▶) to take it anyway.`}
                    >
                      {fmtRateG(near.over)}/g, below your {minPerGold}/g limit
                    </span>
                  ) : near.kind === 'level' ? (
                    `${near.over} more level${near.over > 1 ? 's' : ''}`
                  ) : (
                    `enchanter +${near.over} skill`
                  )}
                </div>
              ) : null}
            </>
          )}
        </td>
        <td className="num">{pick && included ? <Pts v={pick.gain} bold /> : null}</td>
        <td>{pick && included ? <MatChips o={pick} d={d} live={live} /> : null}</td>
        <td className="num">
          {pick && included ? (
            <>
              <Money c={pick.cost.total} />
              <div className="small muted">
                {pick.cost.byParty && pick.cost.how !== 'buy'
                  ? `${pick.cost.byParty.split(' ')[0]} ${pick.cost.how === 'enchanter' ? 'casts it, no tip' : 'crafts it'}`
                  : pick.cost.how === 'enchanter'
                    ? 'enchanter, your mats'
                    : pick.cost.how === 'buy'
                      ? 'buy on AH'
                      : 'have it crafted'}
              </div>
            </>
          ) : null}
        </td>
      </tr>
      {open ? (
        <tr className="en-slot-detail">
          <td colSpan={7}>
            {list.length ? (
              <table className="en-opts">
                <thead>
                  <tr>
                    <th>Enchant</th>
                    <th>Gives</th>
                    <th className="num" data-dir="desc">
                      Gain
                    </th>
                    <th className="num">Cost</th>
                    <th
                      className="num"
                      data-tip-text="Gain per gold: points of value for every gold spent. Higher = better deal."
                    >
                      Gain / g
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {list.map((o) => (
                    <OptionRow
                      key={o.cand.key}
                      o={o}
                      d={d}
                      open={openOpt === o.cand.key}
                      toggle={() => setOpenOpt(openOpt === o.cand.key ? null : o.cand.key)}
                      manual={manual[o.cand.key]}
                      setManual={(v) => setManual(o.cand.key, v)}
                      picked={included && pick?.cand.key === o.cand.key}
                      onUse={included && tierKeys.has(o.cand.key) ? () => onChoose(o.cand.key) : undefined}
                    />
                  ))}
                </tbody>
              </table>
            ) : (
              <p className="muted">
                No enchant fits this item
                {s.options.length ? ' that you can use now (tick "Show blocked enchants")' : ''}.
              </p>
            )}
            {s.temporary.length ? (
              <details className="en-temp">
                <summary>Temporary (30 min): {s.temporary.length} oil(s) / stone(s)</summary>
                <table className="en-opts">
                  <tbody>
                    {s.temporary
                      .filter((o) => opts.showBlocked || !o.blocked)
                      .map((o) => (
                        <OptionRow
                          key={o.cand.key}
                          o={o}
                          d={d}
                          open={openOpt === o.cand.key}
                          toggle={() => setOpenOpt(openOpt === o.cand.key ? null : o.cand.key)}
                          manual={manual[o.cand.key]}
                          setManual={(v) => setManual(o.cand.key, v)}
                        />
                      ))}
                  </tbody>
                </table>
              </details>
            ) : null}
          </td>
        </tr>
      ) : null}
    </>
  )
}

function WhisperBox({ picks, tip }: { picks: PlanPick[]; tip: Copper }) {
  const ta = useRef<HTMLTextAreaElement>(null)
  const btns = useRef<(HTMLButtonElement | null)[]>([])
  const lines = enchanterWhisper(enchanterAsks(picks), tip)
  if (!lines.length) return null
  return (
    <div className="auc-box">
      <h3>Whisper an enchanter</h3>
      <p className="ph-hint flush">Check their Enchanting level; untick the slots they can&apos;t do.</p>
      <div className="row auc-actions">
        {lines.map((l, i) => (
          <button
            key={i}
            type="button"
            className="secondary"
            ref={(el) => {
              btns.current[i] = el
            }}
            data-tip-text="Answer their chat offer. They use your reagents: put them in the trade window with the item."
            onClick={() => copyText(l, ta.current, btns.current[i])}
          >
            Copy whisper{lines.length > 1 ? ` (${i + 1}/${lines.length})` : ''}
          </button>
        ))}
      </div>
      <textarea readOnly rows={lines.length * 3} ref={ta} value={lines.join('\n')} />
    </div>
  )
}

/** The paste is kept for the session only (survives tab switches, not a reload). */
let sessionPaste = ''

const shortName = (n: string) => n.replace(/^Enchant [^-]+ - /, '')

function PlanCard({
  slots,
  d,
  opts,
  budget,
  tip,
  enchanterSkill,
  withRecipes,
  choices,
  setChoices,
  manual,
  setManual,
  preset,
  plan,
}: {
  plan: ChosenPlan
  slots: SlotPlan[]
  d: EnchantData
  opts: Opts
  budget: Copper | null
  /** copper per enchant for the enchanter */
  tip: Copper
  enchanterSkill: number | null
  withRecipes: boolean
  choices: Choices
  setChoices: (c: Choices) => void
  manual: Record<string, number>
  setManual: (key: string, v: number | null) => void
  preset: Preset | null
}) {
  const included = slots.filter((s) => !choices.excluded.has(s.gear.slot))
  const near = nearMisses(included, plan, budget, 1, opts.minPerGold)
  const nearOf = new Map<SlotPlan, NearMiss>()
  for (const m of near) if (!nearOf.has(m.slot)) nearOf.set(m.slot, m)
  const pickOf = new Map(plan.picks.map((p) => [p.slot, p.option]))
  const baseOf = new Map(plan.base.picks.map((p) => [p.slot, p.option]))
  const left = budget == null ? null : budget - plan.cost
  const [paste, setPaste] = useState(sessionPaste)
  const [pasteOpen, setPasteOpen] = useState(!!sessionPaste)
  const live = useMemo(() => (paste.trim() ? parseLive(paste) : null), [paste])
  const ta = useRef<HTMLTextAreaElement>(null)
  const btn = useRef<HTMLButtonElement>(null)
  const shop = shoppingList(plan.picks)
  const recipes = withRecipes ? recipeLines(plan.picks, d.cats, d.char.faction) : []
  const recipeGold = recipes.reduce((a, r) => a + (r.total ?? 0), 0)
  const unpriced = recipes.filter((r) => r.source === 'none').length
  const ahRecipes = recipes.filter((r) => r.source === 'ah')
  const [have, setHaveState] = useState<Record<number, number>>(() =>
    ls.json<Record<number, number>>(haveKey(d.char.slug), {}),
  )
  const setHave = (id: number, n: number | null) => {
    const next = { ...have }
    if (n == null || !isFinite(n) || n <= 0) delete next[id]
    else next[id] = Math.floor(n)
    if (Object.keys(next).length) ls.set(haveKey(d.char.slug), JSON.stringify(next))
    else ls.remove(haveKey(d.char.slug))
    setHaveState(next)
  }
  const lines = afterHave(
    [...shop, ...ahRecipes.map((r) => ({ id: r.id, qty: 1, total: r.total ?? 0, max: r.max }))],
    have,
  )
  const owned = lines.some((l) => l.have > 0)
  const clearHave = () => {
    ls.remove(haveKey(d.char.slug))
    setHaveState({})
  }
  const buyTotal = lines.reduce((a, l) => a + l.total, 0)
  const fullTotal = shop.reduce((a, x) => a + x.total, 0) + ahRecipes.reduce((a, r) => a + (r.total ?? 0), 0)
  const toBuy = lines.filter((l) => l.buy > 0)
  const aucRows = toBuy.map((l) => ({ name: itemName(d.items, l.id), qty: l.buy, max: l.max }))
  const liveItems: Planned[] = toBuy.map((l) => ({
    id: l.id,
    name: itemName(d.items, l.id),
    qty: l.buy,
    total: l.total,
  }))
  const rep = live ? deviations(liveItems, live) : null
  const devOf = new Map(rep?.lines.map((l) => [l.item.id, l]) ?? [])
  const aucText = auctionatorEntries(`Enchants ${d.char.name}`, aucRows, { maxPrice: useApp.getState().aucMaxPrice })
  const touched = choices.excluded.size > 0 || choices.chosen.size > 0
  const choose = (slot: string, key: string | null) => {
    const chosen = new Map(choices.chosen)
    chosen.set(slot, key)
    setChoices({ ...choices, chosen })
  }
  /** untick = out of the plan; tick = back in, and if the planner still leaves it empty, its cheapest enchant */
  const include = (slot: string, v: boolean) => {
    const excluded = new Set(choices.excluded)
    const chosen = new Map(choices.chosen)
    if (!v) {
      excluded.add(slot)
      setChoices({ excluded, chosen })
      return
    }
    excluded.delete(slot)
    if (chosen.get(slot) === null) chosen.delete(slot)
    const s = slots.find((x) => x.gear.slot === slot)
    const next = { excluded, chosen }
    if (s && !applyChoices(slots, budget, next, opts.minPerGold).picks.some((p) => p.slot === s)) {
      const cheapest = [...tiers(s)].sort((a, b) => (a.cost.total ?? 0) - (b.cost.total ?? 0) || b.gain - a.gain)[0]
      if (cheapest) chosen.set(slot, cheapest.cand.key)
    }
    setChoices(next)
  }
  const onPaste = (t: string) => {
    sessionPaste = t
    setPaste(t)
  }
  return (
    <section className="block">
      <h2>Plan</h2>
      <div className="chip-row">
        <span className="tag">{budget == null ? 'Best upgrade in every slot' : 'Most gain within your budget'}</span>
        {opts.minPerGold > 0 ? <span className="tag">each step ≥ {opts.minPerGold} pts/g</span> : null}
        {enchanterSkill != null ? <span className="tag">enchanter skill ≤ {enchanterSkill}</span> : null}
        <span className="small muted">◀ ▶ switches a slot&apos;s tier</span>
      </div>
      <div className="fv-sum">
        <div>
          <span className="muted small">Total cost</span>
          <b>
            <Money c={plan.cost + recipeGold} />
          </b>
        </div>
        {owned ? (
          <div>
            <span className="muted small">Still to buy (AH)</span>
            <b>
              <Money c={buyTotal} />
            </b>
          </div>
        ) : null}
        {withRecipes ? (
          <div>
            <span className="muted small">of which recipes</span>
            <b>
              <Money c={recipeGold} />
            </b>
            {unpriced ? <span className="small muted"> + {unpriced} without a price</span> : null}
          </div>
        ) : null}
        <div>
          <span className="muted small">
            Total gain <Tip k="totalGain" />
          </span>
          <Pts v={plan.gain} bold />
        </div>
        <div>
          <span className="muted small">Enchants</span>
          <b>{plan.picks.length}</b>
        </div>
        {plan.overBudget > 0 ? (
          <div className="en-over">
            <span className="small">Over budget</span>
            <b>
              <Money c={plan.overBudget} />
            </b>
          </div>
        ) : budget != null ? (
          <div>
            <span className="muted small">Budget left</span>
            <b>
              <Money c={budget - plan.cost} />
            </b>
          </div>
        ) : null}
        {touched ? (
          <div>
            <button
              type="button"
              className="linkish"
              onClick={() => setChoices({ excluded: new Set(), chosen: new Map() })}
            >
              ↺ reset my choices
            </button>
          </div>
        ) : null}
      </div>
      <div className="en-scroll">
        <table className="en-table nosort">
          <thead>
            <tr>
              <th data-tip-text="Include the slot in the plan, shopping list and whisper">✓</th>
              <th>Slot / item</th>
              <th>Current</th>
              <th>Enchant</th>
              <th className="num">
                Gain <Tip k="totalGain" />
              </th>
              <th>Materials</th>
              <th className="num">Cost</th>
            </tr>
          </thead>
          <tbody>
            {slots.map((s) => (
              <SlotPlanRow
                key={s.gear.slot}
                s={s}
                d={d}
                opts={opts}
                pick={pickOf.get(s) ?? null}
                basePick={baseOf.get(s) ?? null}
                chosen={choices.chosen.has(s.gear.slot)}
                included={!choices.excluded.has(s.gear.slot)}
                near={nearOf.get(s) ?? null}
                left={left}
                live={live}
                minPerGold={opts.minPerGold}
                onInclude={(v) => include(s.gear.slot, v)}
                onChoose={(k) => choose(s.gear.slot, k)}
                manual={manual}
                setManual={setManual}
              />
            ))}
          </tbody>
        </table>
      </div>
      <Notes
        items={[
          `Values are points of your weights (1 = 1 ${preset?.unit ?? 'point'}).`,
          'Gain = value − the enchant already on the item.',
          'Click a slot for every enchant that fits, its price and how to get it.',
          'Rings, trinkets and the shirt can’t be enchanted here.',
        ]}
      />
      {plan.picks.length ? (
        <div className="fv-grid">
          <div>
            <h3>Shopping list (AH)</h3>
            <div className="live-check">
              <button
                type="button"
                className="linkish"
                aria-expanded={pasteOpen}
                onClick={() => setPasteOpen(!pasteOpen)}
              >
                {pasteOpen ? '▾' : '▸'} Check against the live AH (paste Auctionator &quot;Export Results&quot;)
              </button>
              {pasteOpen ? (
                <>
                  <textarea
                    rows={3}
                    value={paste}
                    placeholder={'Name,Price,Available\nStrange Dust,1500,240'}
                    onChange={(e) => onPaste(e.target.value)}
                  />
                  {rep && live ? (
                    <p className="small muted">
                      {rep.lines.length - rep.missing.length} of {rep.lines.length} items found · planner{' '}
                      <Money c={rep.planned} /> vs live <Money c={rep.live} />{' '}
                      {rep.planned > 0 ? <Dev vs={rep.live / rep.planned - 1} /> : null}
                      {live.bad.length ? ` · ${live.bad.length} line(s) not understood` : ''}. Live = lowest price ×
                      quantity (a floor if the cheapest listing is small).
                    </p>
                  ) : null}
                </>
              ) : null}
            </div>
            <table className="nosort">
              <thead>
                <tr>
                  <th>Item</th>
                  <th className="num">Need</th>
                  <th
                    className="num"
                    data-tip-text="How many you already have (bags, bank, alts) – saved for this character"
                  >
                    Have
                  </th>
                  <th className="num">To buy</th>
                  <th className="num">Up to</th>
                  <th className="num">Total</th>
                  {rep ? (
                    <>
                      <th className="num">Live lowest</th>
                      <th className="num">Listed</th>
                    </>
                  ) : null}
                </tr>
              </thead>
              <tbody>
                {lines.map((x) => {
                  const dv = devOf.get(x.id)
                  return (
                    <tr key={x.id} className={x.buy === 0 ? 'fv-off' : ''}>
                      <td>
                        <WIcon icon={store.infos.get(x.id)?.icon} />
                        <ItemLink cat={d.items} id={x.id} ownIcon /> <AnomalyTag id={x.id} side="buy" />
                      </td>
                      <td className="num">{x.need}</td>
                      <td className="num">
                        <NumberInput
                          size="sm"
                          className="en-have"
                          min={0}
                          step={1}
                          aria-label={`${itemName(d.items, x.id)} you already have`}
                          value={x.have || ''}
                          placeholder="0"
                          onChange={(e) => setHave(x.id, e.target.value === '' ? null : Number(e.target.value))}
                        />
                      </td>
                      <td className="num">{x.buy ? x.buy : '✓'}</td>
                      <td className="num">{x.buy ? <Money c={x.max} /> : null}</td>
                      <td className="num">{x.buy ? <Money c={x.total} /> : null}</td>
                      {rep ? (
                        <>
                          <td className="num">
                            {dv?.live ? (
                              <>
                                <Money c={dv.live.price} /> {dv.vs != null ? <Dev vs={dv.vs} /> : null}
                              </>
                            ) : (
                              <span className="small muted">not in the paste</span>
                            )}
                          </td>
                          <td className="num">
                            {dv?.live?.qty != null ? (
                              <span className={dv.short ? 'tag warn' : ''}>
                                {dv.live.qty}
                                {dv.short ? ' – not enough' : ''}
                              </span>
                            ) : (
                              '—'
                            )}
                          </td>
                        </>
                      ) : null}
                    </tr>
                  )
                })}
              </tbody>
              <tfoot>
                <tr>
                  <td colSpan={5}>
                    <b>Still to buy</b>
                    {owned ? (
                      <span className="small muted">
                        {' '}
                        · you save <Money c={fullTotal - buyTotal} />{' '}
                        <button type="button" className="linkish small" onClick={clearHave}>
                          clear &quot;have&quot;
                        </button>
                      </span>
                    ) : null}
                  </td>
                  <td className="num">
                    <b>
                      <Money c={buyTotal} />
                    </b>
                  </td>
                  {rep ? <td colSpan={2} /> : null}
                </tr>
              </tfoot>
            </table>
            {aucRows.length ? (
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
            ) : null}
          </div>
          <div>
            <WhisperBox picks={plan.picks} tip={tip} />
            {withRecipes ? <RecipesBox recipes={recipes} d={d} /> : null}
          </div>
        </div>
      ) : (
        <p className="muted">No priced upgrade found{budget != null ? ' within the budget' : ''}.</p>
      )}
    </section>
  )
}

function RecipesBox({ recipes, d }: { recipes: RecipeLine[]; d: EnchantData }) {
  return (
    <>
      <h3>Recipes</h3>
      {recipes.length ? (
        <table className="nosort">
          <thead>
            <tr>
              <th>Recipe</th>
              <th>From</th>
              <th className="num">Price</th>
              <th>14 days</th>
            </tr>
          </thead>
          <tbody>
            {recipes.map((r) => (
              <tr key={r.id}>
                <td>
                  <ItemLink cat={d.items} id={r.id} /> <AnomalyTag id={r.id} side="buy" />
                  <div className="small muted">for {r.forNames.join(', ')}</div>
                </td>
                <td>
                  {r.source === 'ah'
                    ? 'AH'
                    : r.source === 'vendor'
                      ? `vendor: ${r.vendor}`
                      : r.source === 'favor'
                        ? `${r.favor} Merchant's Favor`
                        : 'not on the AH'}
                </td>
                <td className="num">
                  <Money c={r.total} />
                </td>
                <td>{r.source === 'ah' || r.source === 'none' ? <Spark id={r.id} /> : null}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="small muted">None of these enchants needs a recipe item (trainer recipes only).</p>
      )}
      <Notes
        open
        items={[
          'Only what the picks need: recipes for enchants and for items crafted rather than bought.',
          'Skip the ones your enchanter already knows.',
          recipes.some((r) => r.source === 'favor')
            ? 'Merchant’s Favor recipes are not in the gold total (see Market → Favor crates).'
            : null,
        ]}
      />
    </>
  )
}

export function EnchantTab() {
  const { busy, dataVersion } = useApp()
  const src = source()
  const { char, version, loading } = useCharacter()
  const [d, setD] = useState<EnchantData | null>(null)
  const [opts, setOpts] = useState<Opts>(() => ({ ...DEFAULT_OPTS, ...ls.json<Partial<Opts>>(OPTS_KEY, {}) }))
  const [saved, setSaved] = useState<SavedWeights | null>(null)
  const [manual, setManualState] = useState<Record<string, number>>({})
  const [choices, setChoices] = useState<Choices>(() => ({ excluded: new Set(), chosen: new Map() }))
  const root = useRef<HTMLDivElement>(null)
  useSortable(root, [d, opts, saved, manual, dataVersion, choices])

  const preset = useMemo<Preset | null>(() => {
    if (!d) return null
    if (saved?.preset) return PRESETS.find((p) => presetKey(p) === saved.preset) ?? null
    return findPreset(d.char.className, d.char.spec)
  }, [d, saved])
  const weights = useMemo(() => fullWeights({ ...(preset?.weights ?? {}), ...(saved?.weights ?? {}) }), [preset, saved])

  const myEnchanting = d?.char.professions.find((p) => p.name === 'Enchanting')?.skill ?? null
  // party crafters (and the character's own professions): no tip, kits and stones they craft
  const partyState = useParty()
  const crafters = useMemo(
    () => partyCrafters(d ? [d.char, ...partyChars(partyState).filter((c) => c.slug !== d.char.slug)] : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [d, partyState.version, partyState.members],
  )
  const partyEnchanter = crafters.find((c) => c.prof === ENCHANTING && c.slug !== d?.char.slug) ?? null
  const saveOpts = (o: Opts) => {
    const clean = {
      tipG: Math.max(0, Number(o.tipG) || 0),
      budgetG: Math.max(0, Number(o.budgetG) || 0),
      showBlocked: o.showBlocked,
      enchanterSkill: Math.max(0, Math.min(300, Math.round(Number(o.enchanterSkill) || 0))),
      minPerGold: Math.max(0, Number(o.minPerGold) || 0),
      withRecipes: o.withRecipes,
    }
    ls.set(OPTS_KEY, JSON.stringify(clean))
    setOpts(clean)
  }
  const saveWeights = (next: SavedWeights | null) => {
    if (!d) return
    if (next) ls.set(weightsKey(d.char.slug), JSON.stringify(next))
    else ls.remove(weightsKey(d.char.slug))
    setSaved(next)
  }
  const setManual = (key: string, v: number | null) => {
    if (!d) return
    const next = { ...manual }
    if (v == null || !isFinite(v)) delete next[key]
    else next[key] = v
    ls.set(manualKey(d.char.slug), JSON.stringify(next))
    setManualState(next)
  }

  // enchant catalogs, effects and prices for the hero's character (reloaded when it is (re)loaded)
  const load = async (c: Character, refresh = false) => {
    useApp.getState().set({ busy: true })
    try {
      const data = await loadEnchantTab(src, c, refresh, (m) => useApp.getState().setStatus(m))
      setSaved(ls.json<SavedWeights | null>(weightsKey(c.slug), null))
      setManualState(ls.json<Record<string, number>>(manualKey(c.slug), {}))
      if (c.slug !== d?.char.slug) setChoices({ excluded: new Set(), chosen: new Map() })
      setD(data)
      useApp.getState().setStatus('')
      useApp.getState().bump()
    } catch (e) {
      console.error(e)
      useApp.getState().setStatus((e as Error).message, true)
    } finally {
      useApp.getState().set({ busy: false })
    }
  }
  useEffect(() => {
    // async fetch: state is only set after it resolves
    // oxlint-disable-next-line react/set-state-in-effect
    if (char) void load(char, useCharacter.getState().refreshed)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [char, version])
  useHouseReload(() => (char ? load(char) : undefined), !!d)

  const slots = useMemo(
    () =>
      d
        ? planAll(d.char, d.cands, d.cats, {
            weights,
            tip: opts.tipG * 10000,
            itemLevels: d.itemLevels,
            manual,
            faction: d.char.faction,
            enchanterSkill: opts.enchanterSkill || null,
            party: crafters,
          })
        : [],
    // dataVersion: prices changed in the store
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [d, weights, opts.tipG, opts.enchanterSkill, manual, dataVersion, crafters],
  )

  const budget = opts.budgetG > 0 ? opts.budgetG * 10000 : null
  const plan = useMemo(
    () => applyChoices(slots, budget, choices, opts.minPerGold),
    [slots, budget, choices, opts.minPerGold],
  )

  if (!char) return <CharacterLanding loading={loading} />
  const c = d?.char.slug === char.slug ? d : null
  const changes: StatChange[] = plan.picks.map((p) => {
    const cur = p.option.cand.effect.temporary ? null : p.slot.gear.enchant
    return {
      slot: p.slot.gear.slotName,
      name: shortName(p.option.cand.name),
      stats: p.option.cand.effect.stats,
      replaced: cur?.effect.stats ?? null,
      replacedName: cur ? cur.display.replace(/^Enchanted:\s*/, '') : null,
    }
  })
  const pickBySlot = new Map(plan.picks.map((p) => [p.slot.gear.slot, p.option]))

  return (
    <div className="char-hub" ref={root} key={`${dataVersion}-${char.slug}`}>
      <PaperDoll char={char} itemLevels={d?.itemLevels ?? null} picks={pickBySlot} />
      <SpecBand char={char} preset={preset} />
      <ProfessionStrip char={char} />
      <section className="block panel-head en-options" id="enchantPlan">
        <div className="ph-top">
          <h2>
            <span className="kicker">Character · upgrades</span>
            Enchant plan{' '}
            <span data-tip="enchantPlanner" className="info" tabIndex={0}>
              ⓘ
            </span>
          </h2>
        </div>
        <p className="ph-desc">
          Ranks the enchants that fit each item by your build&apos;s stat weights, and prices them from the AH: reagents
          for an enchanter, or armor kits, scopes and stones bought or crafted.
        </p>
        <div className="ph-row">
          <span className="ph-label">Options</span>
          <div className="ph-fields">
            <label data-tip-text="Gold you give the enchanter per enchant, on top of the reagents (0 if you enchant yourself)">
              Enchanter tip (g){' '}
              <NumberInput
                min={0}
                step={1}
                value={opts.tipG}
                onChange={(e) => saveOpts({ ...opts, tipG: Number(e.target.value) })}
              />
            </label>
            <label data-tip-text="Enchanting skill of the enchanter you use (yourself, a guildmate …). Enchants needing more skill are left out of the suggestions and the plan. Leave empty for any enchanter.">
              Enchanter skill{' '}
              <NumberInput
                min={0}
                max={300}
                step={5}
                placeholder="any"
                value={opts.enchanterSkill || ''}
                aria-label="Enchanting skill of your enchanter"
                onChange={(e) => saveOpts({ ...opts, enchanterSkill: Number(e.target.value) })}
              />
            </label>
            {myEnchanting != null && myEnchanting !== opts.enchanterSkill ? (
              <button
                type="button"
                className="fchip-btn"
                onClick={() => saveOpts({ ...opts, enchanterSkill: myEnchanting })}
              >
                use mine ({myEnchanting})
              </button>
            ) : null}
            {partyEnchanter && partyEnchanter.skill !== opts.enchanterSkill ? (
              <button
                type="button"
                className="fchip-btn"
                data-tip-text="Your party's enchanter: no tip for what they can cast"
                onClick={() => saveOpts({ ...opts, enchanterSkill: partyEnchanter.skill })}
              >
                party: {partyEnchanter.who.split(' ')[0]} ({partyEnchanter.skill})
              </button>
            ) : null}
            <label
              data-tip-text={`Least gain per gold an enchant – or a step to a higher tier – must give to be planned, in points of your weights (1 point = 1 ${preset?.unit ?? 'point'}). Stops buying +2 for 1 gold. 0 = any gain counts.`}
            >
              Min gain / g{' '}
              <NumberInput
                min={0}
                step={1}
                value={opts.minPerGold}
                onChange={(e) => saveOpts({ ...opts, minPerGold: Number(e.target.value) })}
              />
            </label>
            <label data-tip-text="Leave at 0 for no limit: the plan then takes the best upgrade in every slot">
              Budget (g){' '}
              <NumberInput
                min={0}
                step={1}
                value={opts.budgetG}
                onChange={(e) => saveOpts({ ...opts, budgetG: Number(e.target.value) })}
              />
            </label>
            <label
              className="switch"
              data-tip-text="Add the formulas / patterns / schematics / plans the plan needs (AH or vendor price) to the shopping list and the total"
            >
              <input
                type="checkbox"
                checked={opts.withRecipes}
                onChange={(e) => saveOpts({ ...opts, withRecipes: e.target.checked })}
              />
              <span className="sw" />
              Include recipes in the shopping list
            </label>
            <label className="switch">
              <input
                type="checkbox"
                checked={opts.showBlocked}
                onChange={(e) => saveOpts({ ...opts, showBlocked: e.target.checked })}
              />
              <span className="sw" />
              Show blocked enchants
            </label>
          </div>
        </div>
        {c ? (
          <WeightsEditor
            preset={preset}
            weights={weights}
            onPreset={(k) => saveWeights({ preset: k, weights: {} })}
            onWeight={(k, v) =>
              saveWeights({ preset: preset ? presetKey(preset) : '', weights: { ...(saved?.weights ?? {}), [k]: v } })
            }
            onReset={() => saveWeights(saved?.preset ? { preset: saved.preset, weights: {} } : null)}
          />
        ) : null}
      </section>
      {c ? (
        <>
          <PlanCard
            slots={slots}
            d={c}
            opts={opts}
            budget={opts.budgetG > 0 ? opts.budgetG * 10000 : null}
            tip={opts.tipG * 10000}
            enchanterSkill={opts.enchanterSkill || null}
            withRecipes={opts.withRecipes}
            choices={choices}
            setChoices={setChoices}
            manual={manual}
            setManual={setManual}
            preset={preset}
            plan={plan}
          />
          <section className="sheet" id="charSheet">
            <SheetHeader kicker="Character sheet" title="Detailed statistics" />
            <StatSheet sheet={statSheet(c.char, weights, changes)} unit={preset?.unit ?? 'point'} />
            <p className="small sheet-foot">
              Armory data from {new Date(c.char.fetchedAt * 1000).toLocaleString()} (updates after logging out)
              {busy ? ' · loading…' : ''}
            </p>
          </section>
        </>
      ) : (
        <p className="muted empty-state">Loading enchants, effects and prices…</p>
      )}
    </div>
  )
}
