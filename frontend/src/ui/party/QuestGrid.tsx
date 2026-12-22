// The quest log grid: one compact row per quest (icon, level, name) and one cell per member with a single state glyph;
// clicking a row (or ↑ / ↓) selects it for the detail panel.
import type { KeyboardEvent } from 'react'
import { showReq, type PartyQuestRow } from '../../domain/quests'
import { classColor } from '../character/classes'
import { LevelPill, ReqPill, STATE, nextText, type Ctx } from './Quests'
import { QuestIcon } from './questIcons'
import { MemberAvatar } from './shared'

export function QuestGrid({
  rows,
  ctx,
  selected,
  onSelect,
  focus,
  showZone,
}: {
  rows: PartyQuestRow[]
  ctx: Ctx
  selected: number | undefined
  onSelect: (id: number) => void
  /** perspective member slug ('' = whole party) */
  focus: string
  /** show each quest's zone under its name (when the list mixes zones) */
  showZone: boolean
}) {
  const { list, level, zones } = ctx
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    e.preventDefault()
    const i = rows.findIndex((r) => r.id === selected)
    const next = rows[Math.min(rows.length - 1, Math.max(0, i + (e.key === 'ArrowDown' ? 1 : -1)))]
    if (next) {
      onSelect(next.id)
      document.getElementById(`pq-r${next.id}`)?.scrollIntoView({ block: 'nearest' })
    }
  }
  return (
    <div className="pq-grid-wrap" tabIndex={0} onKeyDown={onKey} aria-label="Party quests – arrow keys select">
      <table className="pq-grid nosort">
        <thead>
          <tr>
            <th className="pq-g-quest">Quest</th>
            {list.map((c) => (
              <th
                key={c.slug}
                className={`pq-g-member${c.slug === focus ? ' focus' : ''}`}
                style={{ '--cls': classColor(c.classId) } as React.CSSProperties}
                data-tip-text={`${c.name} · level ${c.level}`}
              >
                <MemberAvatar c={c} size={22} />
                <span>{c.name.slice(0, 3)}</span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr
              key={r.id}
              id={`pq-r${r.id}`}
              className={r.id === selected ? 'on' : ''}
              onClick={() => onSelect(r.id)}
              aria-selected={r.id === selected}
            >
              <td className="pq-g-quest">
                <span className="pq-g-name">
                  <QuestIcon q={r.info} />
                  <LevelPill ql={r.info?.ql} level={level} />
                  <span className="pq-g-title">
                    {r.name}
                    {showZone && r.info?.z ? <small className="muted"> · {zones.get(r.info.z) ?? ''}</small> : null}
                  </span>
                  {showReq(r.info?.rl, level) ? <ReqPill rl={r.info?.rl} level={level} /> : null}
                </span>
              </td>
              {list.map((c, i) => {
                const s = r.status[i]
                return (
                  <td
                    key={c.slug}
                    className={`pq-cell st-${s.state}${c.slug === focus ? ' focus' : ''}`}
                    style={{ '--cls': classColor(c.classId) } as React.CSSProperties}
                    data-tip-text={nextText(c, s, r.id, r.info, ctx)}
                    aria-label={`${c.name}: ${STATE[s.state][1]}`}
                  >
                    {STATE[s.state][0]}
                  </td>
                )
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

/** The grid's glyph key. */
export function GridLegend() {
  return (
    <span className="pq-legend">
      {(['active', 'done', 'available', 'locked', 'low', 'na'] as const).map((k) => (
        <span key={k}>
          <i className={`pq-cell st-${k}`}>{STATE[k][0]}</i> {STATE[k][1]}
        </span>
      ))}
    </span>
  )
}
