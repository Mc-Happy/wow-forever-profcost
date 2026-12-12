// Armory-style paper-doll: equipped items in two columns around a medallion, weapons below. Each slot shows its item
// level, the enchant on it now and – when the enchant plan has one – the planned upgrade (click: jump to its plan row).
// Other tools can put their own line under each slot (`badges`) and their own note in the centre (`center`).
import type { ReactNode } from 'react'
import { WH_URL } from '../../domain/constants'
import type { Character, Gear } from '../../domain/character'
import type { Option } from '../../domain/enchantPlan'
import { store } from '../../domain/store'
import { Emblem } from '../Band'
import { Money } from '../format'
import { ICON_URL } from '../primitives'
import { classColor, classIcon, LARGE_ICON } from './classes'

const LEFT = ['HEAD', 'NECK', 'SHOULDER', 'BACK', 'CHEST', 'SHIRT', 'TABARD', 'WRIST']
const RIGHT = ['HANDS', 'WAIST', 'LEGS', 'FEET', 'FINGER_1', 'FINGER_2', 'TRINKET_1', 'TRINKET_2']
const BOTTOM = ['MAIN_HAND', 'OFF_HAND', 'RANGED']
const EMPTY_NAME: Record<string, string> = {
  HEAD: 'Head',
  NECK: 'Neck',
  SHOULDER: 'Shoulder',
  BACK: 'Back',
  CHEST: 'Chest',
  SHIRT: 'Shirt',
  TABARD: 'Tabard',
  WRIST: 'Wrist',
  HANDS: 'Hands',
  WAIST: 'Waist',
  LEGS: 'Legs',
  FEET: 'Feet',
  FINGER_1: 'Finger',
  FINGER_2: 'Finger',
  TRINKET_1: 'Trinket',
  TRINKET_2: 'Trinket',
  MAIN_HAND: 'Main hand',
  OFF_HAND: 'Off hand',
  RANGED: 'Ranged',
}
const QUALITY: Record<string, number> = { POOR: 0, COMMON: 1, UNCOMMON: 2, RARE: 3, EPIC: 4, LEGENDARY: 5 }
const shortName = (n: string) => n.replace(/^Enchant [^-]+ - /, '')
const enchText = (g: Gear) => g.enchant?.display.replace(/^Enchanted:\s*/, '') ?? null
const fmtPts = (v: number) => (Math.abs(v) >= 10 ? v.toFixed(0) : v.toFixed(1))

function jumpTo(slot: string) {
  const row = document.getElementById(`en-slot-${slot}`)
  if (!row) return
  row.scrollIntoView({ behavior: 'smooth', block: 'center' })
  row.classList.remove('flash')
  void row.offsetWidth // restart the animation
  row.classList.add('flash')
}

function Slot({
  slot,
  g,
  ilvl,
  pick,
  badge,
  side,
  onSlot,
  active,
}: {
  slot: string
  g: Gear | undefined
  ilvl: number | null
  pick: Option | undefined
  badge: ReactNode
  side: 'l' | 'r' | 'b'
  /** set: the slot opens something of the host tool (click / Enter / Space; the item name still goes to Wowhead) */
  onSlot?: (slot: string, el: HTMLElement) => void
  active?: boolean
}) {
  const click = onSlot
    ? {
        role: 'button',
        tabIndex: 0,
        'aria-expanded': !!active,
        'aria-haspopup': 'dialog' as const,
        'aria-label': `${EMPTY_NAME[slot] ?? slot}${g ? `: ${g.name}` : ''} – upgrades`,
        onClick: (e: React.MouseEvent<HTMLDivElement>) => {
          const t = e.target as Element
          if (t.closest('.pd-name, .pd-up')) return
          if (t.closest('a')) e.preventDefault()
          onSlot(slot, e.currentTarget)
        },
        onKeyDown: (e: React.KeyboardEvent<HTMLDivElement>) => {
          if (e.target !== e.currentTarget || (e.key !== 'Enter' && e.key !== ' ')) return
          e.preventDefault()
          onSlot(slot, e.currentTarget)
        },
      }
    : {}
  const cls = onSlot ? ` pd-clickable${active ? ' pd-active' : ''}` : ''
  if (!g)
    return (
      <div className={`pd-slot pd-${side} pd-empty${cls}`} data-slot={slot} {...click}>
        <span className="pd-icon" aria-hidden="true" />
        <span className="pd-text">
          <span className="pd-name muted">{EMPTY_NAME[slot] ?? slot}</span>
          {badge}
        </span>
      </div>
    )
  const q = QUALITY[g.quality] ?? 1
  const icon = store.infos.get(g.id)?.icon
  const ench = enchText(g)
  return (
    <div className={`pd-slot pd-${side}${cls}`} data-slot={slot} {...click}>
      <a
        className={`pd-icon q${q}`}
        href={`${WH_URL}/item=${g.id}`}
        data-item={g.id}
        data-wh-iconize-link="false"
        target="_blank"
        rel="noopener"
        aria-label={g.name}
      >
        {icon ? <img src={LARGE_ICON(icon)} alt="" loading="lazy" width={52} height={52} /> : null}
        {ilvl ? <span className="pd-ilvl">{ilvl}</span> : null}
      </a>
      <span className="pd-text">
        <a
          className={`pd-name q${q}`}
          href={`${WH_URL}/item=${g.id}`}
          data-item={g.id}
          data-wh-iconize-link="false"
          target="_blank"
          rel="noopener"
        >
          {g.name}
        </a>
        <span className="pd-sub">
          {ilvl ? `iLvl ${ilvl}` : g.slotName}
          {ench ? <span className="pd-ench"> · {ench}</span> : null}
        </span>
        {pick ? (
          <button
            type="button"
            className="pd-up"
            onClick={() => jumpTo(slot)}
            data-tip-text="Planned upgrade – click to see it in the enchant plan"
          >
            ↑ {shortName(pick.cand.name)} <b>+{fmtPts(pick.gain)}</b> · <Money c={pick.cost.total} />
          </button>
        ) : null}
        {badge}
      </span>
    </div>
  )
}

export function PaperDoll({
  char,
  itemLevels,
  picks = new Map(),
  badges,
  center,
  onSlot,
  activeSlot = null,
  clickable,
}: {
  char: Character
  itemLevels: Map<number, number | null> | null
  picks?: Map<string, Option>
  /** slot → a line under the item */
  badges?: Map<string, ReactNode>
  /** replaces the enchant-plan note in the centre */
  center?: ReactNode
  /** slots in `clickable` call this when clicked (the Gear tab's upgrade card) */
  onSlot?: (slot: string, el: HTMLElement) => void
  activeSlot?: string | null
  clickable?: Set<string>
}) {
  const bySlot = new Map(char.gear.map((g) => [g.slot, g]))
  const cell = (slot: string, side: 'l' | 'r' | 'b') => {
    const g = bySlot.get(slot)
    return (
      <Slot
        key={slot}
        slot={slot}
        g={g}
        ilvl={g ? (itemLevels?.get(g.id) ?? null) : null}
        pick={picks.get(slot)}
        badge={badges?.get(slot) ?? null}
        side={side}
        onSlot={onSlot && clickable?.has(slot) ? onSlot : undefined}
        active={activeSlot === slot}
      />
    )
  }
  const upgrades = picks.size
  return (
    <section className="band band-ocean paperdoll" aria-label="Equipment">
      <div className="pd-grid">
        <div className="pd-col">{LEFT.map((s) => cell(s, 'l'))}</div>
        <div className="pd-center">
          {char.renderUrl ? (
            <img className="pd-render" src={char.renderUrl} alt="" />
          ) : (
            <div className="pd-medal" style={{ '--cls': classColor(char.classId) } as React.CSSProperties}>
              <img src={char.avatarUrl ?? ICON_URL(classIcon(char.className)).replace('/small/', '/large/')} alt="" />
            </div>
          )}
          <Emblem size={34} />
          <div className="pd-center-note">
            {center !== undefined ? (
              center
            ) : upgrades ? (
              <>
                <b>{upgrades}</b> planned enchant upgrade{upgrades === 1 ? '' : 's'}
                <br />
                <a href="#enchantPlan" className="small">
                  see the plan ↓
                </a>
              </>
            ) : (
              <span className="muted small">Enchant upgrades appear here once prices are loaded</span>
            )}
          </div>
        </div>
        <div className="pd-col">{RIGHT.map((s) => cell(s, 'r'))}</div>
      </div>
      <div className="pd-bottom">{BOTTOM.map((s) => cell(s, 'b'))}</div>
    </section>
  )
}
