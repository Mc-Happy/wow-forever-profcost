// Character hub → Overview: the armory character at a glance – paper-doll, spec, professions and the detailed
// statistics sheet (bright = valued by the build's weights; green / red = what the Enchants tool's plan would change).
import { useMemo } from 'react'
import { statSheet } from '../../domain/charStats'
import { useApp } from '../../state/app'
import { buildFor, readSavedWeights, useCharPlan } from '../../state/charPlan'
import { useCharacter } from '../../state/character'
import { SheetHeader } from '../Band'
import { WIcon } from '../primitives'
import { CharacterLanding } from './Landing'
import { PaperDoll } from './PaperDoll'
import { ProfessionStrip, SpecBand } from './SpecBand'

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

export function OverviewTab() {
  const { char, loading } = useCharacter()
  const plan = useCharPlan()
  const slug = char?.slug ?? null
  const build = useMemo(
    () => (char ? buildFor(char, readSavedWeights(char.slug)) : null),
    // savedVersion: the weights were edited in the Enchants tool
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [char, slug, plan.savedVersion],
  )
  if (!char || !build) return <CharacterLanding loading={loading} />
  const changes = plan.slug === char.slug ? plan.changes : []
  const { preset, weights } = build
  return (
    <div className="char-hub">
      <PaperDoll char={char} itemLevels={null} center={null} />
      <SpecBand char={char} preset={preset} />
      <ProfessionStrip char={char} />
      <section className="sheet" id="charSheet">
        <SheetHeader kicker="Character sheet" title="Detailed statistics" />
        <StatSheet sheet={statSheet(char, weights, changes)} unit={preset?.unit ?? 'point'} />
        <p className="small sheet-foot">
          Armory data from {new Date(char.fetchedAt * 1000).toLocaleString()} (updates after logging out)
          {loading ? ' · loading…' : ''}
          {' · '}
          <button type="button" className="linkish" onClick={() => useApp.getState().set({ tab: 'enchants' })}>
            {changes.length ? 'changes from your enchant plan →' : 'plan enchant upgrades →'}
          </button>
        </p>
      </section>
    </div>
  )
}
