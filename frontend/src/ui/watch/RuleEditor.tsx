// Per-item alert rule: a target price plus overrides of the default thresholds ("default" = follow the settings).
import { useState } from 'react'
import { parseMoney } from '../../domain/ahPaste'
import { coinText, type ItemRule, type Rule } from '../../domain/watch'
import { NumberInput } from '../NumberInput'

type Tri = 'default' | 'on' | 'off'
const tri = (v: boolean | undefined): Tri => (v === undefined ? 'default' : v ? 'on' : 'off')
const fromTri = (t: Tri) => (t === 'default' ? undefined : t === 'on')

/** "≤ 15g · ▼10% · 20% under usual · restock" */
export function ruleSummary(r: Rule): string {
  const parts: string[] = []
  if (r.target != null) parts.push(`≤ ${coinText(r.target)}`)
  if (r.dropPct != null) parts.push(`▼${r.dropPct}%${r.rise ? ` / ▲${r.dropPct}%` : ''}`)
  if (r.belowUsualPct != null) parts.push(`${r.belowUsualPct}% under usual`)
  if (r.restock) parts.push('restock')
  if (r.anyChange) parts.push('any change')
  return parts.join(' · ') || 'no alerts'
}

export function RuleEditor({
  rule,
  defaults,
  onChange,
}: {
  rule: ItemRule
  defaults: Omit<Rule, 'target'>
  onChange: (r: ItemRule) => void
}) {
  const [targetTxt, setTargetTxt] = useState(rule.target != null ? coinText(rule.target) : '')
  const bad = targetTxt.trim() !== '' && parseMoney(targetTxt) == null
  const set = (patch: ItemRule) => {
    const next: ItemRule = { ...rule, ...patch }
    for (const k of Object.keys(next) as (keyof ItemRule)[]) if (next[k] === undefined) delete next[k]
    onChange(next)
  }
  const pctField = (key: 'dropPct' | 'belowUsualPct', label: string, tip: string) => (
    <label data-tip-text={tip}>
      {label}{' '}
      <NumberInput
        min={1}
        max={95}
        step={1}
        className="w-num"
        placeholder={defaults[key] != null ? String(defaults[key]) : 'off'}
        value={rule[key] ?? ''}
        onChange={(e) => {
          const v = e.target.value
          set({ [key]: v === '' ? undefined : Math.max(1, Math.min(95, Number(v))) })
        }}
      />
      %
    </label>
  )
  const triField = (key: 'rise' | 'restock' | 'anyChange', label: string) => (
    <label>
      {label}{' '}
      <select value={tri(rule[key])} onChange={(e) => set({ [key]: fromTri(e.target.value as Tri) })}>
        <option value="default">default ({defaults[key] ? 'on' : 'off'})</option>
        <option value="on">on</option>
        <option value="off">off</option>
      </select>
    </label>
  )
  return (
    <div className="ph-fields watch-rule">
      <label data-tip-text="Notify when the price is at or below this. Type it like 12g 50s, 75s or 1.5g">
        Target ≤{' '}
        <input
          type="text"
          className={`w-money${bad ? ' invalid' : ''}`}
          placeholder="e.g. 12g 50s"
          value={targetTxt}
          aria-invalid={bad}
          onChange={(e) => {
            setTargetTxt(e.target.value)
            const v = e.target.value.trim() === '' ? null : parseMoney(e.target.value)
            if (e.target.value.trim() === '') set({ target: undefined })
            else if (v != null && v > 0) set({ target: v })
          }}
        />
      </label>
      {pctField(
        'dropPct',
        'Drop',
        'Notify when the price falls this much from its high since the last alert (empty = default)',
      )}
      {pctField(
        'belowUsualPct',
        'Under usual',
        'Notify when the price is this far below its 14-day median (empty = default)',
      )}
      {triField('rise', 'Rises')}
      {triField('restock', 'Restock')}
      {triField('anyChange', 'Any change')}
      {Object.keys(rule).length ? (
        <button
          type="button"
          className="secondary small-btn"
          onClick={() => {
            setTargetTxt('')
            onChange({})
          }}
        >
          Reset to defaults
        </button>
      ) : null}
    </div>
  )
}
