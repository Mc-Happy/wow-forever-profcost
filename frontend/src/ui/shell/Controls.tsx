// Character bar and the Estimator / Legacy settings form (collapses to a one-line summary after a calculation).
import { useEffect, useState } from 'react'
import type { Guide } from '../../api/types'
import { ALCHEMY, PROFESSIONS, SELL_MODES, type SellMode } from '../../domain/constants'
import { allHouses, houseLabel, missingFactionHouse, pctText, usableHouses } from '../../domain/houses'
import { profName } from '../../domain/names'
import { loadProfession } from '../../services/loaders'
import { useApp, type Tab } from '../../state/app'
import { source } from '../../state/source'
import { calculate } from '../estimator/actions'
import { NumberInput } from '../NumberInput'

const PROF_ORDER = [...PROFESSIONS.filter((p) => p.id !== ALCHEMY), ...PROFESSIONS.filter((p) => p.id === ALCHEMY)]
const HEAD: Partial<Record<Tab, [string, string]>> = {
  estimator: ['Estimator', 'Cheapest way to level a profession in your Alchemy slot (Herbalism is kept).'],
  legacy: ['Legacy planner settings', 'Professions and skill ranges come from the milestones grid below.'],
}

/** Auction house picker + "use all my houses" (only when the backend collects more than one house). */
function HousePicker() {
  const { form, setForm } = useApp()
  useApp((s) => s.housesInfo) // re-render once the house list has loaded
  if (allHouses().length < 2) return null
  const usable = usableHouses(form.faction)
  const value = usable.some((h) => h.key === form.ah) ? (form.ah as string) : usable[0].key
  return (
    <>
      <label className="cb-field" data-tip="auctionHouse">
        Auction house{' '}
        <select
          id="auctionHouse"
          value={value}
          onChange={(e) => setForm({ ah: e.target.value === allHouses()[0].key ? undefined : e.target.value })}
        >
          {usable.map((h) => (
            <option key={h.key} value={h.key}>
              {houseLabel(h)} – {pctText(h.cut)} cut
            </option>
          ))}
        </select>
      </label>
      {usable.length > 1 ? (
        <label className="switch" data-tip="ahBest">
          <input
            id="ahBest"
            type="checkbox"
            checked={form.ahMode === 'best'}
            onChange={(e) => setForm({ ahMode: e.target.checked ? 'best' : undefined })}
          />
          <span className="sw" />
          Buy at all my houses
        </label>
      ) : null}
      {missingFactionHouse(form.faction) ? (
        <span className="small muted" id="houseNote">
          {form.faction === 'H' ? 'Horde' : 'Alliance'} AH not collected – enable it under <code>houses</code> in
          config.json
        </span>
      ) : null}
    </>
  )
}

export function CharBar() {
  const { form, setForm, tab } = useApp()
  return (
    <div className="charbar" id="charbar" aria-label="Character">
      <span className="cb-title">Character</span>
      <label className="cb-field">
        Level{' '}
        <NumberInput
          id="level"
          min={1}
          max={60}
          value={form.level}
          onChange={(e) => setForm({ level: Number(e.target.value) })}
        />
      </label>
      <label className="cb-field">
        Faction{' '}
        <select id="faction" value={form.faction} onChange={(e) => setForm({ faction: e.target.value })}>
          <option value="A">Alliance</option>
          <option value="H">Horde</option>
        </select>
      </label>
      <HousePicker />
      {tab !== 'favor' && tab !== 'overview' && tab !== 'enchants' && tab !== 'watch' && !tab.startsWith('party') ? (
        <label className="switch" data-tip="travel">
          <input
            id="travel"
            type="checkbox"
            checked={form.travel}
            onChange={(e) => setForm({ travel: e.target.checked })}
          />
          <span className="sw" />
          Vendor-recipe trips
        </label>
      ) : null}
    </div>
  )
}

function useGuides(prof: number) {
  const [guides, setGuides] = useState<Guide[]>([])
  useEffect(() => {
    let alive = true
    loadProfession(source(), prof)
      .then(({ guides: g }) => alive && setGuides(g))
      .catch((e) => useApp.getState().setStatus(`Could not load guides: ${(e as Error).message}`, true))
    return () => {
      alive = false
    }
  }, [prof])
  return guides
}

export function InputsSummary() {
  const { form, set } = useApp()
  const guides = useGuides(form.prof)
  const g =
    form.guide === 'cheapest'
      ? 'Cheapest (AH-optimized)'
      : form.guide === 'official'
        ? 'Wowhead official guide'
        : (guides.find((x) => String(x.id) === form.guide)?.name ?? form.guide)
  return (
    <div className="inputs-summary" id="inputsSummary">
      <span>
        <b>
          {profName(form.prof)} {form.from}→{form.to}
        </b>{' '}
        · {g} · {SELL_MODES[form.sellMode]}
        {form.sellMode === 'ahFirst' ? ` ${form.window} h` : ''}
        {form.relevel ? ' · re-level Alchemy' : ''}
        {form.overtime ? ` · Overtime ${form.overtime}/5` : ''}
      </span>
      <button type="button" className="secondary small-btn" onClick={() => set({ inputsCollapsed: false })}>
        Edit settings
      </button>
    </div>
  )
}

export function Controls() {
  const { form, setForm, tab, busy } = useApp()
  const guides = useGuides(form.prof)
  const head = HEAD[tab]
  const src = source()
  if (!head) return null
  const est = tab === 'estimator'
  const advSummary = [
    `${{ vendor: 'Vendor only', ahFirst: 'AH first', ahOnly: 'AH only' }[form.sellMode]}${form.sellMode === 'ahFirst' ? ` ${form.window} h` : ''}`,
    form.timeValue ? `${form.timeValue} g/h` : 'time free',
    form.overtime ? `Overtime ${form.overtime}/5` : '',
    form.relevel ? 're-level on' : 're-level off',
  ]
    .filter(Boolean)
    .join(' · ')
  return (
    <form
      className="panel-head"
      id="controls"
      autoComplete="off"
      onSubmit={(e) => {
        e.preventDefault()
        void calculate(false)
      }}
    >
      <div className="ph-top">
        <h2>{head[0]}</h2>
        {est ? (
          <div className="ph-actions">
            {src.isStatic ? null : (
              <button
                type="button"
                id="refresh"
                className="secondary"
                disabled={busy}
                data-tip-text="Re-download AH prices (uses API points)"
                onClick={() => void calculate(true)}
              >
                Refresh prices
              </button>
            )}
            <button type="submit" id="calc" disabled={busy}>
              Calculate
            </button>
          </div>
        ) : null}
      </div>
      <p className="ph-desc">{head[1]}</p>
      <div className="ph-row">
        {est ? <span className="ph-label">Level up</span> : <span className="ph-label">Route</span>}
        <div className="ph-fields">
          {est ? (
            <>
              <label>
                Profession{' '}
                <select
                  id="profession"
                  value={form.prof}
                  onChange={(e) =>
                    setForm({
                      prof: Number(e.target.value),
                      guide: form.guide === 'cheapest' || form.guide === 'official' ? form.guide : 'cheapest',
                    })
                  }
                >
                  {PROF_ORDER.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Skill range{' '}
                <span className="range">
                  <NumberInput
                    id="skillFrom"
                    min={1}
                    max={299}
                    value={form.from}
                    data-tip-text="From"
                    onChange={(e) => setForm({ from: Number(e.target.value) })}
                  />
                  <span className="muted">–</span>
                  <NumberInput
                    id="skillTo"
                    min={2}
                    max={300}
                    value={form.to}
                    data-tip-text="To"
                    onChange={(e) => setForm({ to: Number(e.target.value) })}
                  />
                </span>
              </label>
            </>
          ) : null}
          <label>
            Plan{' '}
            <select id="guide" value={form.guide} onChange={(e) => setForm({ guide: e.target.value })}>
              <option value="cheapest">Cheapest (AH-optimized)</option>
              <option value="official">Wowhead official guide</option>
              {est
                ? guides.map((g) => (
                    <option key={g.id} value={String(g.id)}>
                      {g.name}
                      {g.official ? ' (official)' : ` – by ${g.owner ?? 'community'}`}
                    </option>
                  ))
                : null}
            </select>
          </label>
        </div>
      </div>
      <details
        className="adv"
        id="advSettings"
        open={localStorage.getItem('profcost.advOpen') === '1'}
        onToggle={(e) =>
          localStorage.setItem('profcost.advOpen', (e.currentTarget as HTMLDetailsElement).open ? '1' : '0')
        }
      >
        <summary>
          <span className="adv-title">Advanced</span> <span className="adv-sum">{advSummary}</span>
        </summary>
        <div className="ph-row">
          <span className="ph-label">Selling</span>
          <div className="ph-fields">
            <label
              data-tip-text={
                'Where leftover crafted items are sold:\n• Vendor only – guaranteed vendor price, no AH risk\n• AH first, unsold to vendor – what is expected to sell on the AH within the sell window counts at AH price, the rest at vendor price\n• AH only – everything at AH price (you relist until it sells); the sell-in-window % is shown as risk info'
              }
            >
              Sell leftovers{' '}
              <select
                id="sellMode"
                value={form.sellMode}
                onChange={(e) => setForm({ sellMode: e.target.value as SellMode })}
              >
                <option value="vendor">Vendor only (guaranteed)</option>
                <option value="ahFirst">AH first, unsold to vendor</option>
                <option value="ahOnly">AH only (relist until sold)</option>
              </select>
            </label>
            {form.sellMode === 'ahFirst' ? (
              <label data-tip-text='Only used by "AH first, unsold to vendor": leftovers expected to sell on the AH within this window count at AH price, the rest at vendor price'>
                Sell window{' '}
                <select id="window" value={form.window} onChange={(e) => setForm({ window: Number(e.target.value) })}>
                  <option value={12}>12 h</option>
                  <option value={24}>24 h</option>
                  <option value={48}>48 h</option>
                </select>
              </label>
            ) : null}
          </div>
        </div>
        <div className="ph-row">
          <span className="ph-label">Extras</span>
          <div className="ph-fields">
            <label data-tip="timeValue">
              My time (gold / hour){' '}
              <NumberInput
                id="timeValue"
                min={0}
                step={0.5}
                value={form.timeValue}
                onChange={(e) => setForm({ timeValue: Number(e.target.value) })}
              />
            </label>
            <label data-tip="overtime">
              Working Overtime (legacy pts){' '}
              <NumberInput
                id="overtime"
                min={0}
                max={5}
                step={1}
                value={form.overtime}
                onChange={(e) => setForm({ overtime: Number(e.target.value) })}
              />
            </label>
            <label className="switch">
              <input
                id="relevel"
                type="checkbox"
                checked={form.relevel}
                onChange={(e) => setForm({ relevel: e.target.checked })}
              />
              <span className="sw" />
              Include Alchemy re-level 1→225
            </label>
          </div>
        </div>
      </details>
    </form>
  )
}
