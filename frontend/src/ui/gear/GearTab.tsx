// Gear: the character's worn gear scored with GearQuest Forever's ranked lists (class, spec, level, faction), the best
// pieces per slot with where they come from, and the upgrades on sale now. The addon's tables are loaded by this
// browser from the author's GitHub repository; nothing of them is stored on this site.
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { createPortal } from 'react-dom'
import type { ItemsLike } from '../../api/types'
import type { Character } from '../../domain/character'
import {
  ahUpgrades,
  gearScoreWord,
  GQ_CURSEFORGE,
  GQ_PINNED,
  GQ_REPO,
  GQ_SLOT,
  GQ_SLOT_LABEL,
  gqSpecChoices,
  slotUpgrades,
  SOURCE_LABEL,
  LONG_NEAR,
  type BarRow,
  type GqPick,
  type Staying,
  type GqData,
  type GqFact,
  type SlotUpgrades,
  type Upgrade,
} from '../../domain/gearquest'
import { store } from '../../domain/store'
import { dungeonCatalogue, dungeonOfQuest } from '../../domain/dungeons'
import {
  BLOCKER_LABEL,
  BLOCKER_TIP,
  BLOCKERS,
  blockersOf,
  DEFAULT_FILTER,
  isDefaultFilter,
  KIND_LABEL,
  reachOf,
  readFilter,
  SOURCE_KINDS,
  sourceKind,
  type BlockerHit,
  type GearFilter,
  type SourceKind,
} from '../../domain/gearSource'
import { loadInfos, loadPrices } from '../../services/loaders'
import { loadQuestLevels, questRec, questRows, type QuestLevels } from '../../services/questLevels'
import { useApp } from '../../state/app'
import { useCharacter } from '../../state/character'
import { useCharGq, useGq, type CharGq } from '../../state/gearquest'
import { source } from '../../state/source'
import { Empty, Facts, Insight, Notes } from '../blocks'
import { CharacterLanding } from '../character/Landing'
import { PaperDoll } from '../character/PaperDoll'
import { Money, shortPrice } from '../format'
import { houseLabel, multiHouse, pickedHouse } from '../../domain/houses'
import { NumberInput } from '../NumberInput'
import { ItemLink } from '../primitives'
import { LARGE_ICON } from '../character/classes'
import { ls } from '../../state/storage'
import { useSortable } from '../useSortable'
import { WatchStar } from '../watch/WatchStar'

/** Nothing switched off and nothing hidden: the lists as they are. */
const isDefaultFilterOff = (g: GearFilter) => !g.off.length && !g.hide.length

const SHOWN_KEY = 'profcost.gqShown'
const FILTER_KEY = 'profcost.gqFilter'
const slotName = (s: string) => GQ_SLOT_LABEL[s] ?? s
const pts = (v: number) => (Math.abs(v) >= 100 ? v.toFixed(0) : v.toFixed(1))
const tier = (i: number) => (i >= 76 ? 'legend' : i >= 51 ? 'great' : i >= 26 ? 'fair' : 'low')

/** Item names and qualities the addon knows, for item links. */
function factsCat(d: GqData): ItemsLike {
  const items: ItemsLike['items'] = {}
  for (const [id, f] of d.facts) items[id] = { name: f.name, quality: f.quality }
  return { items }
}

export function IndexBadge({ index, title }: { index: number; title?: string }) {
  return (
    <span className={`gq-idx gq-${tier(index)}`} data-tip-text={title ?? `GearQuest index ${index} / 100`}>
      {index}
    </span>
  )
}

// ---------------------------------------------------------------- auction house prices (whole tab)

type PriceItems = Record<string, { price: number; quantity: number }>
/** The picked auction house's newest price summary (loaded once by the tab, follows the house picker). */
const PricesCtx = createContext<PriceItems | null>(null)

function useAh(id: number) {
  const it = useContext(PricesCtx)?.[String(id)]
  return it && it.quantity > 0 && it.price > 0 ? it : null
}

const ahWhere = () => (multiHouse() ? ` at ${houseLabel(pickedHouse())}` : '')

/** "AH 45s" after an item that is listed now (nothing otherwise). */
function AhChip({ pick, star = false, cat }: { pick: GqPick; star?: boolean; cat?: ItemsLike }) {
  const it = useAh(pick.id)
  if (!it) return null
  return (
    <>
      {' '}
      <span
        className="gq-ah-chip"
        data-tip-text={`Cheapest listing${ahWhere()}, ${it.quantity} listed${pick.suffix ? ', any roll of this item' : ''}`}
      >
        AH <Money c={it.price} />
      </span>
      {star ? <WatchStar id={pick.id} cat={cat} /> : null}
    </>
  )
}

// ---------------------------------------------------------------- staying power

const range = (a: number, b: number) => (a === b ? `${a}` : `${a}–${b}`)
/** One sentence: where it is #1 and how long it stays near the top. */
function lifeText(l: Staying): string {
  if (!l.levels) return 'Not near the top of the list within 5 levels'
  const near = `within ${Math.round((1 - LONG_NEAR) * 100)}% of the best at levels ${range(l.from, l.to)}`
  return l.top ? `Top pick at levels ${range(l.top.from, l.top.to)}, ${near}` : `Near the top: ${near}`
}

function LifeChip({ life }: { life: Staying }) {
  return (
    <span className="gq-life" data-tip-text={lifeText(life)}>
      ⏳ {life.levels} lvl{life.levels === 1 ? '' : 's'}
    </span>
  )
}

/** Levels L…L+15 as thin cells: #1, near the top, below, not wearable yet. */
function Strip({ life, level }: { life: Staying; level: number }) {
  const end = level + life.strip.length - 1
  return (
    <span
      className="gq-strip"
      role="img"
      aria-label={lifeText(life)}
      data-tip-text={`${lifeText(life)} (levels ${level}–${end}: bright = #1, light = near the top, hollow = not wearable yet)`}
    >
      {life.strip.map((c, i) => (
        <i key={i} className={c} />
      ))}
    </span>
  )
}

const samePick = (a: { pick: GqPick } | null | undefined, b: { pick: GqPick } | null | undefined) =>
  !!a && !!b && a.pick.id === b.pick.id && (a.pick.suffix ?? '') === (b.pick.suffix ?? '')

// ---------------------------------------------------------------- sources: kind, blockers, level hints (whole tab)

interface SrcInfo {
  kind: (id: number, f: GqFact | null) => SourceKind
  blockers: (id: number, f: GqFact | null) => BlockerHit[]
  hint: (id: number, f: GqFact | null) => { text: string; tip: string } | null
}
const SrcCtx = createContext<SrcInfo | null>(null)

/** Where the item comes from, its required level, a higher recommended level and what blocks it. */
function Source({ f, id }: { f: GqFact | null; id: number }) {
  const info = useContext(SrcCtx)
  if (!f) return <span className="muted small">–</span>
  const where = [f.zone, f.npc ?? f.questName].filter(Boolean).join(' · ')
  const kind = info?.kind(id, f)
  const hint = info?.hint(id, f)
  const blocks = info?.blockers(id, f) ?? []
  return (
    <>
      <span className="gq-src" data-tip-text={f.instructions || undefined}>
        <span className={`gq-src-tag src-${f.sourceType}${kind ? ` kind-${kind}` : ''}`}>
          {kind ? KIND_LABEL[kind] : (SOURCE_LABEL[f.sourceType] ?? f.sourceType)}
        </span>
        {where ? <span className="small muted"> {where}</span> : null}
      </span>
      {f.reqLevel ? <span className="muted"> · req. {f.reqLevel}</span> : null}
      {hint ? (
        <>
          {' '}
          <span className="gq-rec" data-tip-text={hint.tip}>
            {hint.text}
          </span>
        </>
      ) : null}
      {blocks
        .filter((b) => b.kind !== 'raid')
        .map((b) => (
          <span key={b.kind}>
            {' '}
            <span className="gq-block" data-tip-text={BLOCKER_TIP[b.kind]}>
              {b.why}
            </span>
          </span>
        ))}
    </>
  )
}

function Status({ gq, char }: { gq: CharGq; char: Character }) {
  const latest = useGq((s) => s.latest)
  if (gq.error)
    return (
      <Insight
        tone="bad"
        title={
          gq.error.format ? 'GearQuest data unavailable: the addon changed its format' : 'GearQuest data unavailable'
        }
      >
        {gq.error.msg}. {gq.error.format && latest ? 'Switch back to the pinned revision above. ' : null}
        {gq.error.format && !latest ? 'Try the latest revision above. ' : null}
      </Insight>
    )
  return (
    <p className="muted gq-loading" role="status">
      Loading GearQuest data for {char.className} from GitHub (first time only)…
    </p>
  )
}

const QUALITY: Record<string, number> = { POOR: 0, COMMON: 1, UNCOMMON: 2, RARE: 3, EPIC: 4, LEGENDARY: 5 }

/** One weak slot: the worn item's icon, name, slot, index and what would lift it (hover ⓘ). */
function WeakSlot({ r, up, cat }: { r: BarRow; up: SlotUpgrades | undefined; cat: ItemsLike }) {
  const g = r.gear
  const icon = g ? store.infos.get(g.id)?.icon : null
  const best = up?.rows.find((u) => u.delta > 0.005 && !up.worn.some((w) => w.gear.id === u.pick.id))
  const bestAh = useAh(best?.pick.id ?? 0)
  const src = useContext(SrcCtx)
  const lt = up?.longTerm && !samePick(up.longTerm, best) ? up.longTerm : null
  const info = [
    g ? `${g.name}: index ${r.index}/100` : `${slotName(r.gqSlot)} is empty (counts 0)`,
    r.worn?.rank ? `rank #${r.worn.rank} for your level` : g ? 'not in the list for your level' : null,
    r.worn && g ? `${pts(r.worn.score)} pts` : null,
    r.worn?.source === 'tooltip' ? 'scored from Wowhead (estimate)' : null,
    best
      ? `best upgrade: ${cat.items[best.pick.id]?.name ?? '#' + best.pick.id} +${pts(best.delta)} (${src ? KIND_LABEL[src.kind(best.pick.id, best.fact)] : (SOURCE_LABEL[best.fact?.sourceType ?? ''] ?? 'unknown source')}${best.fact?.zone ? `, ${best.fact.zone}` : ''})`
      : up?.hidden
        ? `nothing reachable beats it (${up.hidden} hidden by the filters)`
        : 'nothing better in the list',
    best && bestAh ? `AH ${shortPrice(bestAh.price)}` : null,
    lt
      ? `long-term: ${cat.items[lt.pick.id]?.name ?? '#' + lt.pick.id}, ${lt.life.levels} levels from ${lt.life.from}`
      : null,
  ]
    .filter(Boolean)
    .join(' · ')
  return (
    <li className="gq-weak">
      {g ? (
        <a
          className={`gq-weak-icon q${QUALITY[g.quality] ?? 1}`}
          href={`https://www.wowhead.com/forever/item=${g.id}`}
          data-item={g.id}
          data-wh-iconize-link="false"
          target="_blank"
          rel="noopener"
          aria-label={g.name}
        >
          {icon ? <img src={LARGE_ICON(icon)} alt="" width={40} height={40} loading="lazy" /> : null}
        </a>
      ) : (
        <span className="gq-weak-icon empty" aria-hidden="true" />
      )}
      <span className="gq-weak-text">
        <span className={`gq-weak-name${g ? ` q${QUALITY[g.quality] ?? 1}` : ' muted'}`}>{g ? g.name : 'Empty'}</span>
        <span className="gq-weak-sub">
          {slotName(r.gqSlot)}{' '}
          <span className="info" tabIndex={0} data-tip-text={info}>
            ⓘ
          </span>
        </span>
      </span>
      <IndexBadge index={r.index} />
    </li>
  )
}

function ScoreSheet({ gq, char, slots, cat }: { gq: CharGq; char: Character; slots: SlotUpgrades[]; cat: ItemsLike }) {
  const s = gq.score!
  const n = Math.round(s.score)
  const top = s.rows.filter((r) => r.index >= 100).length
  const weakest = [...s.rows].sort((a, b) => a.index - b.index).slice(0, 3)
  return (
    <section className="sheet gq-sheet" aria-label="Gear score">
      <div className="gq-score">
        <div className="gq-big">
          {n}
          <small>/100</small>
        </div>
        <div className="gq-word">
          <b className={`gq-${tier(n)}`}>{gearScoreWord(n)}</b>
          <span className="muted small">
            {char.name} · {s.spec.label} · level {char.level}
          </span>
          <span className="gq-bar" aria-hidden="true">
            <i style={{ width: `${n}%` }} />
          </span>
        </div>
      </div>
      <div className="gq-weak-box">
        <span className="kicker">Weakest slots</span>
        <ul className="gq-weak-list">
          {weakest.map((r) => (
            <WeakSlot key={r.slot} r={r} up={slots.find((u) => u.gqSlot === r.gqSlot)} cat={cat} />
          ))}
        </ul>
      </div>
      <Facts
        items={[
          { label: 'Slots scored', value: s.rows.length, tip: 'gqScore' },
          { label: 'At the top (100)', value: top },
          s.estimated
            ? {
                label: 'Estimated',
                value: s.estimated,
                tone: 'warn',
                sub: 'not in the addon’s lists: scored from Wowhead',
              }
            : null,
        ]}
      />
    </section>
  )
}

function badgesOf(rows: BarRow[]): Map<string, ReactNode> {
  const m = new Map<string, ReactNode>()
  for (const r of rows) {
    const w = r.worn
    const rank = w?.rank ? ` · rank #${w.rank} for your level` : ''
    const how =
      w?.source === 'tooltip'
        ? ' · scored from Wowhead (estimate)'
        : w?.source === 'none'
          ? ' · not scored'
          : r.loadout
            ? ' · both hands scored as one weapon set'
            : ''
    m.set(
      r.slot,
      <span className="gq-pd">
        <IndexBadge index={r.index} title={`GearQuest index ${r.index} / 100${rank}${how}`} />
        {w?.rank ? <span className="small muted"> #{w.rank}</span> : null}
        {w?.source === 'tooltip' || w?.source === 'none' ? <span className="small muted"> est.</span> : null}
      </span>,
    )
  }
  return m
}

function UpgradeLine({ u, cat, longTerm }: { u: Upgrade; cat: ItemsLike; longTerm: boolean }) {
  return (
    <div className="gq-up">
      <ItemLink cat={cat} id={u.pick.id} />
      {u.pick.suffix ? <span className="small muted"> {u.pick.suffix}</span> : null}{' '}
      <b className="gain">+{pts(u.delta)}</b>
      <AhChip pick={u.pick} />
      {longTerm ? (
        <>
          {' '}
          <LifeChip life={u.life} />
        </>
      ) : null}
      {u.partner ? (
        <span className="small muted">
          {' '}
          with <ItemLink cat={cat} id={u.partner.id} />
        </span>
      ) : null}
      <div className="small">
        <Source f={u.fact} id={u.pick.id} />
      </div>
    </div>
  )
}

/** The slot's long-term pick when it is not the best upgrade now: one quiet line. */
function LongTermLine({ u, cat }: { u: Upgrade; cat: ItemsLike }) {
  return (
    <div className="gq-lt small">
      <span className="gq-lt-label" data-tip="gqLongTerm">
        ⏳ Long-term
      </span>{' '}
      <ItemLink cat={cat} id={u.pick.id} />
      {u.pick.suffix ? <span className="muted"> {u.pick.suffix}</span> : null}
      <span className="muted"> · lvl {u.life.from} · </span>
      <span className="gq-life-plain" data-tip-text={lifeText(u.life)}>
        {u.life.levels} lvls
      </span>{' '}
      <b className="gain">+{pts(u.delta)}</b>
      <AhChip pick={u.pick} />
    </div>
  )
}

/** Second line of a gain: how the upgrade moves the character's 0–100 gear score. */
function GsLine({ u, level }: { u: Upgrade; level: number }) {
  const g = u.gs
  if (!g || Math.abs(g.gain) < 0.005) return null
  const n = Math.abs(g.gain) < 0.05 ? '<0.1' : Math.abs(g.gain).toFixed(1)
  const sign = g.gain > 0 ? '+' : '−'
  const tip =
    `Gear score ${g.before.toFixed(1)} → ${g.after.toFixed(1)} with this item ` +
    `(${g.loadout ? 'weapon set' : slotName(u.pick.slot)} index ${Math.round(g.from)} → ${Math.round(g.to)})` +
    (g.at !== level ? ` at level ${g.at}` : '')
  return (
    <span className={`gq-gs small${g.gain > 0 ? '' : ' muted'}`} data-tip-text={tip}>
      GS {sign}
      {n}
    </span>
  )
}

type SortCol = 'slot' | 'index' | 'points' | 'gain'

/** The best upgrades not already worn, best first. */
const bestUps = (s: SlotUpgrades, n: number) =>
  s.rows.filter((u) => u.delta > 0.005 && !s.worn.some((w) => w.gear.id === u.pick.id)).slice(0, n)
/** The best upgrade not already worn (null: best in slot). */
const bestUp = (s: SlotUpgrades) => bestUps(s, 1)[0] ?? null

// ---------------------------------------------------------------- upgrade card on a paper-doll slot

/** One item of the card, everything shown: rank, index, gain and gear score, source, level, AH price, staying power. */
function PopItem({ u, cat, level, lt }: { u: Upgrade; cat: ItemsLike; level: number; lt: boolean }) {
  return (
    <li className={`gq-pop-item${lt ? ' lt' : ''}`}>
      <div className="gq-pop-main">
        <div className="gq-pop-name">
          <ItemLink cat={cat} id={u.pick.id} />
          {u.pick.suffix ? (
            <span
              className="small muted"
              data-tip-text={`Best roll scored (${u.pick.suffixRange ?? ''}); ${u.pick.suffixChance ?? '?'}% chance to get this suffix`}
            >
              {' '}
              {u.pick.suffix} ({u.pick.suffixChance ?? '?'}%)
            </span>
          ) : null}
        </div>
        <div className="gq-pop-meta small">
          <span className="muted">#{u.pick.rank}</span> <IndexBadge index={u.index} />
          {lt ? (
            <b className="gq-lt-tag" data-tip="gqLongTerm">
              ⏳ long-term
            </b>
          ) : null}
          <AhChip pick={u.pick} star cat={cat} />
        </div>
        {u.partner ? (
          <div className="small muted">
            with <ItemLink cat={cat} id={u.partner.id} /> in the other hand
          </div>
        ) : null}
        <div className="small">
          <Source f={u.fact} id={u.pick.id} />
        </div>
        {u.fact?.instructions ? <div className="small muted gq-pop-how">{u.fact.instructions}</div> : null}
        <div className="gq-pop-life small">
          <Strip life={u.life} level={level} />
          <span className="muted">{lifeText(u.life)}</span>
        </div>
      </div>
      <span className="gq-gain-cell gq-pop-gain">
        <b className="gain">+{pts(u.delta)}</b>
        <GsLine u={u} level={level} />
      </span>
    </li>
  )
}

const POP_W = 390
const POP_GAP = 12

/** The card next to a clicked paper-doll slot: its top 2 upgrades, a quiet line, then the long-term pick. */
function SlotPop({
  anchor,
  s,
  row,
  cat,
  level,
  onClose,
}: {
  anchor: HTMLElement
  s: SlotUpgrades
  row: BarRow | undefined
  cat: ItemsLike
  level: number
  onClose: () => void
}) {
  const box = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<{ left: number; top: number; width: number } | null>(null)

  // beside the slot: right of the left column, left of the right column, under (or over) the weapons
  useLayoutEffect(() => {
    const place = () => {
      const r = anchor.getBoundingClientRect()
      const h = box.current?.offsetHeight ?? 300
      const vw = document.documentElement.clientWidth
      const vh = window.innerHeight
      const m = 8
      const width = Math.min(POP_W, vw - 2 * m)
      let left: number
      let top: number
      if (vw < 720 || anchor.classList.contains('pd-b')) {
        left = vw < 720 ? m : r.left + r.width / 2 - width / 2
        top = r.bottom + POP_GAP
        if (vw >= 720 && top + h > vh - m && r.top - POP_GAP - h >= m) top = r.top - POP_GAP - h
      } else {
        // past the slot's icon and text (not over the item's own name)
        const parts = [...anchor.querySelectorAll('.pd-icon, .pd-text')].map((e) => e.getBoundingClientRect())
        const near = parts.length ? parts : [r]
        const lo = Math.min(...near.map((p) => p.left))
        const hi = Math.max(...near.map((p) => p.right))
        const right = anchor.classList.contains('pd-l')
        left = right ? hi + POP_GAP : lo - POP_GAP - width
        // no room on that side: go to the other one
        if (right && left + width > vw - m) left = lo - POP_GAP - width
        if (!right && left < m) left = hi + POP_GAP
        top = r.top + r.height / 2 - Math.min(h / 2, 60)
        top = Math.max(m, Math.min(top, vh - m - h))
      }
      left = Math.max(m, Math.min(left, vw - m - width))
      setPos({ left: left + window.scrollX, top: top + window.scrollY, width })
    }
    place()
    window.addEventListener('resize', place)
    return () => window.removeEventListener('resize', place)
  }, [anchor, s])

  // Escape or a click outside closes; focus moves in, and back to the slot on close
  useEffect(() => {
    const el = box.current
    el?.focus({ preventScroll: true })
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    const down = (e: MouseEvent) => {
      const t = e.target as Node
      if (!el?.contains(t) && !anchor.contains(t)) onClose()
    }
    document.addEventListener('keydown', key)
    document.addEventListener('mousedown', down)
    return () => {
      document.removeEventListener('keydown', key)
      document.removeEventListener('mousedown', down)
      if (document.activeElement === document.body || el?.contains(document.activeElement))
        anchor.focus({ preventScroll: true })
    }
  }, [anchor, onClose])

  const top = bestUps(s, 2)
  const lt = s.longTerm
  const ltAt = lt ? top.findIndex((u) => samePick(u, lt)) : -1
  const name = slotName(s.gqSlot)
  const pair = s.gqSlot === 'Finger' || s.gqSlot === 'Trinket'
  const g = row?.gear
  return createPortal(
    <div
      ref={box}
      className="gq-pop"
      role="dialog"
      aria-label={`${name} upgrades`}
      tabIndex={-1}
      style={pos ? { left: pos.left, top: pos.top, width: pos.width } : { visibility: 'hidden', left: 0, top: 0 }}
    >
      <div className="gq-pop-head">
        <div>
          <span className="kicker">
            {name} · level {level}
          </span>
          <div className="small">
            {g ? (
              <>
                Wearing{' '}
                <a
                  className={`q${QUALITY[g.quality] ?? 1}`}
                  href={`https://www.wowhead.com/forever/item=${g.id}`}
                  data-item={g.id}
                  target="_blank"
                  rel="noopener"
                >
                  {g.name}
                </a>{' '}
                {row ? <IndexBadge index={row.index} /> : null}
                {row?.worn ? <span className="muted"> {pts(row.worn.score)} pts</span> : null}
              </>
            ) : (
              <span className="muted">Empty slot</span>
            )}
          </div>
          {pair && s.worn.length > 1 ? (
            <div className="small muted">Gains are over the weaker of your two ({pts(s.baseline)} pts)</div>
          ) : null}
        </div>
        <button type="button" className="gq-pop-x" aria-label="Close" onClick={onClose}>
          ×
        </button>
      </div>
      {top.length ? (
        <ol className="gq-pop-list">
          {top.map((u, i) => (
            <PopItem key={`${u.pick.id}-${u.pick.suffix ?? ''}-${i}`} u={u} cat={cat} level={level} lt={i === ltAt} />
          ))}
        </ol>
      ) : (
        <p className="small muted gq-pop-none">
          {s.hidden
            ? `Nothing your filters allow beats it (${s.hidden} hidden by the filters).`
            : 'Best in slot for this level: nothing in the list beats it.'}
        </p>
      )}
      <div className="gq-pop-sep">
        <span data-tip="gqLongTerm">⏳ Long-term</span>
      </div>
      {!lt ? (
        <p className="small muted gq-pop-none">No piece stays near the top within 5 levels.</p>
      ) : ltAt >= 0 ? (
        <p className="small muted gq-pop-none">
          The long-term pick is #{ltAt + 1} above · lasts {lt.life.levels} level{lt.life.levels === 1 ? '' : 's'}.
        </p>
      ) : (
        <ol className="gq-pop-list">
          <PopItem u={lt} cat={cat} level={level} lt />
        </ol>
      )}
    </div>,
    document.body,
  )
}

function SlotDetail({ s, cat, shown, level }: { s: SlotUpgrades; cat: ItemsLike; shown: number; level: number }) {
  const list = s.rows.slice(0, shown)
  // the long-term pick may sit lower in today's list, or only arrive in a later level band
  const lt = s.longTerm && !list.some((u) => samePick(u, s.longTerm)) ? s.longTerm : null
  return (
    <div className="gq-detail">
      <div className="gq-detail-head">
        <b>{slotName(s.gqSlot)}</b>
        <span className="muted small">
          {' '}
          · top {list.length} of {s.rows.length} for this level
          {s.hidden ? ` (${s.hidden} hidden by the filters)` : ''} · gain over{' '}
          {s.worn.length ? `what you wear (${pts(s.baseline)} pts)` : 'an empty slot'}
        </span>
      </div>
      <ol className="gq-list">
        {list.map((u) => {
          const worn = s.worn.some((w) => w.gear.id === u.pick.id)
          const isLt = samePick(u, s.longTerm)
          return (
            <li
              key={`${u.pick.id}-${u.pick.suffix ?? ''}-${u.pick.rank}`}
              className={`${worn ? 'worn' : ''}${isLt ? ' lt' : ''}`}
            >
              <span className="gq-rank">#{u.pick.rank}</span>
              <IndexBadge index={u.index} />
              <div>
                <ItemLink cat={cat} id={u.pick.id} />
                {u.pick.suffix ? (
                  <span
                    className="small muted"
                    data-tip-text={`Best roll scored (${u.pick.suffixRange ?? ''}); ${u.pick.suffixChance ?? '?'}% chance to get this suffix`}
                  >
                    {' '}
                    {u.pick.suffix} ({u.pick.suffixChance ?? '?'}%)
                  </span>
                ) : null}
                {worn ? <b className="gq-wearing small">wearing</b> : null}
                {isLt ? (
                  <b className="gq-lt-tag small" data-tip="gqLongTerm">
                    ⏳ long-term
                  </b>
                ) : null}
                {worn ? null : <AhChip pick={u.pick} star cat={cat} />}
                {u.pick.guidePlace ? <span className="small muted"> · Wowhead guide #{u.pick.guidePlace}</span> : null}
                {u.partner ? (
                  <span className="small muted">
                    {' '}
                    · with <ItemLink cat={cat} id={u.partner.id} />
                  </span>
                ) : null}
                <div className="small">
                  <Source f={u.fact} id={u.pick.id} />
                  {u.fact?.instructions ? <span className="muted"> · {u.fact.instructions}</span> : null}
                </div>
              </div>
              <Strip life={u.life} level={level} />
              <span className="gq-gain-cell">
                <span className={u.delta > 0.005 ? 'gain' : 'muted'}>
                  {u.delta > 0.005 ? '+' : ''}
                  {pts(u.delta)}
                </span>
                <GsLine u={u} level={level} />
              </span>
            </li>
          )
        })}
        {lt ? (
          <li className="lt lt-extra">
            <span
              className="gq-rank"
              data-tip-text="Not in the top of the list yet: it can be worn or reaches the top a few levels on"
            >
              ⏳
            </span>
            <IndexBadge index={lt.index} />
            <div>
              <ItemLink cat={cat} id={lt.pick.id} />
              {lt.pick.suffix ? <span className="small muted"> {lt.pick.suffix}</span> : null}
              <b className="gq-lt-tag small" data-tip="gqLongTerm">
                ⏳ long-term · from lvl {lt.life.from}
              </b>
              <AhChip pick={lt.pick} star cat={cat} />
              <div className="small">
                <Source f={lt.fact} id={lt.pick.id} />
                {lt.fact?.instructions ? <span className="muted"> · {lt.fact.instructions}</span> : null}
              </div>
            </div>
            <Strip life={lt.life} level={level} />
            <span className="gq-gain-cell">
              <span className="gain">+{pts(lt.delta)}</span>
              <GsLine u={lt} level={level} />
            </span>
          </li>
        ) : null}
      </ol>
      {s.rows.length > shown ? (
        <p className="small muted gq-detail-more">
          {s.rows.length - shown} more in the list · raise “Options per slot” above to see them
        </p>
      ) : null}
    </div>
  )
}

function SlotTable({
  slots,
  rows,
  cat,
  level,
  shown,
}: {
  slots: SlotUpgrades[]
  /** the gear score rows (worn index per slot) */
  rows: BarRow[]
  cat: ItemsLike
  level: number
  /** options listed when a slot is expanded */
  shown: number
}) {
  const [open, setOpen] = useState<Set<string>>(new Set())
  const toggle = (slot: string) =>
    setOpen((prev) => {
      const next = new Set(prev)
      if (next.has(slot)) next.delete(slot)
      else next.add(slot)
      return next
    })
  // biggest gain first; a header click re-sorts (sorted here, not in the DOM, so expanded rows stay attached)
  const [sort, setSort] = useState<{ col: SortCol; dir: 1 | -1 }>({ col: 'gain', dir: -1 })
  const sorted = useMemo(() => {
    const key = (s: SlotUpgrades): number | string => {
      if (sort.col === 'slot') return slotName(s.gqSlot)
      if (sort.col === 'index') return Math.min(101, ...rows.filter((r) => r.gqSlot === s.gqSlot).map((r) => r.index))
      if (sort.col === 'points') return s.baseline
      return bestUp(s)?.delta ?? 0
    }
    return [...slots].sort((a, b) => {
      const x = key(a)
      const y = key(b)
      return (typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y))) * sort.dir
    })
  }, [slots, rows, sort])
  const th = (col: SortCol, label: string, tip?: string) => (
    <th
      className="sortable"
      tabIndex={0}
      data-dir={sort.col === col ? (sort.dir < 0 ? 'desc' : 'asc') : undefined}
      aria-sort={sort.col === col ? (sort.dir < 0 ? 'descending' : 'ascending') : 'none'}
      onClick={() => setSort({ col, dir: sort.col === col ? (-sort.dir as 1 | -1) : col === 'slot' ? 1 : -1 })}
      onKeyDown={(e) => {
        if (e.key === 'Enter') setSort({ col, dir: sort.col === col ? (-sort.dir as 1 | -1) : -1 })
      }}
    >
      {label}
      {tip ? (
        <>
          {' '}
          <span data-tip={tip} className="info" tabIndex={0}>
            ⓘ
          </span>
        </>
      ) : null}
    </th>
  )
  const allOpen = open.size === slots.length
  return (
    <div key={level}>
      <div className="gq-table-tools">
        <button
          type="button"
          className="fchip-btn"
          onClick={() => setOpen(allOpen ? new Set() : new Set(slots.map((s) => s.gqSlot)))}
        >
          {allOpen ? 'Collapse all' : 'Expand all'}
        </button>
      </div>
      <table className="gq-slots nosort">
        <thead>
          <tr>
            {th('slot', 'Slot')}
            <th>Wearing</th>
            {th('index', 'Index')}
            {th('points', 'Points')}
            <th>Best upgrade</th>
            {th('gain', 'Gain', 'gqGain')}
          </tr>
        </thead>
        <tbody>
          {sorted.map((s) => {
            const best = bestUp(s)
            const isOpen = open.has(s.gqSlot)
            const idx = rows.filter((r) => r.gqSlot === s.gqSlot).map((r) => r.index)
            const twoHand =
              s.gqSlot === 'SecondaryHand' && !s.worn.length && rows.some((r) => r.slot === 'OFF_HAND' && r.loadout)
            return [
              <tr
                key={s.gqSlot}
                className={`gq-row${isOpen ? ' gq-open' : ''}`}
                onClick={(e) => {
                  if (!(e.target as Element).closest('a, button, .info')) toggle(s.gqSlot)
                }}
              >
                <td>
                  <button
                    type="button"
                    className="gq-chev"
                    aria-expanded={isOpen}
                    aria-label={`${isOpen ? 'Hide' : 'Show'} the ${slotName(s.gqSlot)} list`}
                    onClick={() => toggle(s.gqSlot)}
                  >
                    ▸
                  </button>{' '}
                  {slotName(s.gqSlot)}
                </td>
                <td>
                  {s.worn.length ? (
                    s.worn.map((w) => {
                      const at = s.rows.find((u) => u.pick.id === w.gear.id)
                      return (
                        <div key={w.gear.slot}>
                          <a
                            href={`https://www.wowhead.com/forever/item=${w.gear.id}`}
                            data-item={w.gear.id}
                            target="_blank"
                            rel="noopener"
                          >
                            {w.gear.name}
                          </a>
                          {at ? <span className="small muted"> rank #{at.pick.rank}</span> : null}
                        </div>
                      )
                    })
                  ) : (
                    <span className="muted">{twoHand ? 'two-hander in the main hand' : 'empty'}</span>
                  )}
                </td>
                <td data-v={idx.length ? Math.min(...idx) : -1}>
                  {idx.map((i, k) => (
                    <span key={k}>
                      {k ? ' ' : null}
                      <IndexBadge index={i} />
                    </span>
                  ))}
                </td>
                <td data-v={s.baseline}>
                  {s.worn.length ? pts(s.baseline) : '–'}
                  <span className="small muted"> pts</span>
                </td>
                <td>
                  {best ? (
                    <UpgradeLine u={best} cat={cat} longTerm={samePick(best, s.longTerm)} />
                  ) : (
                    <span className="muted">
                      {s.hidden ? `nothing reachable beats it · ${s.hidden} hidden` : 'best in slot for this level'}
                    </span>
                  )}
                  {s.longTerm && !samePick(best, s.longTerm) ? <LongTermLine u={s.longTerm} cat={cat} /> : null}
                </td>
                <td data-v={best?.delta ?? 0}>
                  {best ? (
                    <span className="gq-gain-cell">
                      <b className="gain">+{pts(best.delta)}</b>
                      <GsLine u={best} level={level} />
                    </span>
                  ) : (
                    '–'
                  )}
                </td>
              </tr>,
              isOpen ? (
                <tr key={`${s.gqSlot}-list`} className="legacy-detail-row gq-detail-row">
                  <td colSpan={6}>
                    <SlotDetail s={s} cat={cat} shown={shown} level={level} />
                  </td>
                </tr>
              ) : null,
            ]
          })}
        </tbody>
      </table>
    </div>
  )
}

function AhTable({ slots, cat, level }: { slots: SlotUpgrades[]; cat: ItemsLike; level: number }) {
  const prices = useContext(PricesCtx)
  const rows = useMemo(
    () =>
      ahUpgrades(slots, prices, level)
        .sort((a, b) => b.perGold - a.perGold)
        .slice(0, 30),
    [slots, prices, level],
  )
  const root = useRef<HTMLDivElement>(null)
  useSortable(root, [rows])
  if (!prices) return <p className="muted">Loading auction house prices…</p>
  if (!rows.length)
    return (
      <Empty
        title="Nothing on sale beats your gear"
        hint="No item from the lists is listed on the auction house right now."
      />
    )
  return (
    <div ref={root} key={`${rows.map((r) => r.pick.id).join(',')}-${level}`}>
      <table className="gq-ah">
        <thead>
          <tr>
            <th>Item</th>
            <th>Slot</th>
            <th>
              Gain{' '}
              <span data-tip="gqGain" className="info" tabIndex={0}>
                ⓘ
              </span>
            </th>
            <th>Price</th>
            <th>Gain / g</th>
            <th>
              Lasts{' '}
              <span data-tip="gqLongTerm" className="info" tabIndex={0}>
                ⓘ
              </span>
            </th>
            <th>Listed</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {rows.map((u) => (
            <tr key={`${u.gqSlot}-${u.pick.id}-${u.pick.suffix ?? ''}`}>
              <td>
                <ItemLink cat={cat} id={u.pick.id} />
                {u.pick.suffix ? (
                  <span
                    className="small muted"
                    data-tip-text="Random enchantment: the price is the cheapest listing of any roll, the gain is for this suffix"
                  >
                    {' '}
                    {u.pick.suffix} · any roll
                  </span>
                ) : null}
                {u.partner ? (
                  <div className="small muted">
                    with <ItemLink cat={cat} id={u.partner.id} /> in the other hand
                  </div>
                ) : null}
              </td>
              <td>{slotName(u.gqSlot)}</td>
              <td data-v={u.delta}>
                <span className="gq-gain-cell">
                  <b className="gain">+{pts(u.delta)}</b>
                  <GsLine u={u} level={level} />
                </span>
              </td>
              <td>
                <Money c={u.price} />
              </td>
              <td data-v={u.perGold}>{u.perGold >= 10 ? u.perGold.toFixed(0) : u.perGold.toFixed(2)}</td>
              <td data-v={u.life.levels}>
                {u.life.levels ? <LifeChip life={u.life} /> : <span className="muted">–</span>}
              </td>
              <td>{u.quantity}</td>
              <td>
                <WatchStar id={u.pick.id} cat={cat} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

export function GearTab() {
  const char = useCharacter((s) => s.char)
  const loading = useCharacter((s) => s.loading)
  const gq = useCharGq(char)
  const { latest, setLatest, setSpec } = useGq()
  const [lvlOffset, setLvlOffset] = useState(0)
  const [shown, setShown] = useState(() => Math.min(15, Math.max(1, Number(ls.get(SHOWN_KEY)) || 5)))
  // AH prices for the whole tab: the picked house's summary, reloaded when the house picker changes
  const houseVersion = useApp((s) => s.houseVersion)
  const dataVersion = useApp((s) => s.dataVersion)
  const [prices, setPrices] = useState<PriceItems | null>(store.prices?.items ?? null)
  useEffect(() => {
    let live = true
    void loadPrices(source())
      .then(() => live && setPrices(store.prices?.items ?? null))
      .catch(() => {})
    return () => {
      live = false
    }
  }, [houseVersion, dataVersion])

  const level = char ? Math.min(60, char.level + lvlOffset) : 0
  const cat = useMemo(() => (gq.d ? factsCat(gq.d) : { items: {} }), [gq.d])
  // every list row (the auction house table: whatever is listed can be bought)
  const allSlots = useMemo(
    () => (char && gq.ctx && gq.score ? slotUpgrades(gq.ctx, char, gq.tips, level) : []),
    [char, gq.ctx, gq.score, gq.tips, level],
  )

  // source filters: QuestieDB quest levels, binding of crafted items the character can't make
  const [filter, setFilterState] = useState<GearFilter>(() => readFilter(ls.get(FILTER_KEY)))
  const setFilter = (g: GearFilter) => {
    setFilterState(g)
    ls.set(FILTER_KEY, JSON.stringify(g))
  }
  const [qlv, setQlv] = useState<QuestLevels | null>(null)
  useEffect(() => {
    let live = true
    void loadQuestLevels(source()).then((t) => live && setQlv(t))
    return () => {
      live = false
    }
  }, [dataVersion])
  const [infoVer, setInfoVer] = useState(0)
  useEffect(() => {
    if (!char) return
    const mine = new Set(char.professions.map((p) => p.name))
    const ids = new Set<number>()
    for (const s of allSlots)
      for (const u of [...s.rows, ...(s.longTerm ? [s.longTerm] : [])])
        if (u.fact?.sourceType === 'profession' && u.fact.profession && !mine.has(u.fact.profession)) ids.add(u.pick.id)
    const todo = [...ids].filter((id) => !store.infos.has(id))
    if (!todo.length) return
    let live = true
    void loadInfos(source(), todo).then(() => live && setInfoVer((v) => v + 1))
    return () => {
      live = false
    }
  }, [allSlots, char])
  const src = useMemo<SrcInfo | null>(() => {
    const d = gq.d
    if (!d || !char || infoVer < 0) return null // infoVer: the binding of crafted items arrived (read from the store)
    const dungeons = dungeonCatalogue([d])
    const names = [...dungeons.keys()]
    const instances = new Set(names)
    const reach = reachOf(
      char,
      (id) => (store.infos.has(id) ? (store.infos.get(id)?.bop ?? undefined) : undefined),
      (name) => questRows(qlv, name, char.faction)?.map((r) => r[0]) ?? null,
    )
    const kinds = new Map<number, SourceKind>()
    const blocks = new Map<number, BlockerHit[]>()
    const kind = (id: number, f: GqFact | null) => {
      let k = kinds.get(id)
      if (!k) kinds.set(id, (k = sourceKind(f, id, d, instances)))
      return k
    }
    return {
      kind,
      blockers: (id, f) => {
        let b = blocks.get(id)
        if (!b) blocks.set(id, (b = blockersOf(f, id, kind(id, f), reach)))
        return b
      },
      hint: (id, f) => {
        if (!f) return null
        const k = kind(id, f)
        const req = f.reqLevel || 0
        if (k === 'quest' || k === 'dungeonQuest' || k === 'raid') {
          const r = questRec(qlv, f.questName, char.faction)
          const at = r ? Math.max(r.ql, r.chainQl) : 0
          if (r && at >= req + 3)
            return {
              text: `⚑ rec. ${at}`,
              tip:
                `Quest level ${r.ql}${r.rl ? `, can be taken from level ${r.rl}` : ''}` +
                (r.steps > 1 ? `; ${r.steps}-quest chain, its hardest step is level ${r.chainQl}` : '') +
                ` – recommended around level ${at} although the item needs ${req || '–'} (QuestieDB)`,
            }
          if (r && k === 'quest') return null
        }
        if (k === 'dungeonDrop' || k === 'dungeonQuest' || k === 'raid') {
          const z = f.zone && dungeons.has(f.zone) ? f.zone : dungeonOfQuest(f, names)
          const b = z ? dungeons.get(z) : undefined
          if (b && b.hi >= req + 5)
            return {
              text: `${b.raid ? 'raid' : 'dungeon'} ~${b.lo}–${b.hi}`,
              tip: `${z}: most of its drops need levels ${b.lo}–${b.hi}, the range groups usually run it in`,
            }
        }
        return null
      },
    }
  }, [gq.d, char, qlv, infoVer])
  const slots = useMemo(() => {
    if (!char || !gq.ctx || !gq.score) return []
    if (!src || isDefaultFilterOff(filter)) return allSlots
    const keep = (p: GqPick, f: GqFact | null) =>
      !filter.off.includes(src.kind(p.id, f)) && !src.blockers(p.id, f).some((b) => filter.hide.includes(b.kind))
    return slotUpgrades(gq.ctx, char, gq.tips, level, keep)
  }, [char, gq.ctx, gq.score, gq.tips, level, src, filter, allSlots])
  const hiddenTotal = slots.reduce((n, s) => n + s.hidden, 0)
  // the upgrade card of a clicked paper-doll slot (closes when the character, spec or level changes)
  const popKey = `${char?.slug}|${gq.ctx?.spec.id}|${level}`
  const [popAt, setPop] = useState<{ slot: string; el: HTMLElement; key: string } | null>(null)
  const pop = popAt?.key === popKey ? popAt : null
  const closePop = useCallback(() => setPop(null), [])
  const clickable = useMemo(() => {
    const have = new Set(slots.map((s) => s.gqSlot))
    return new Set(Object.keys(GQ_SLOT).filter((k) => have.has(GQ_SLOT[k])))
  }, [slots])

  if (!char) return <CharacterLanding loading={loading} />
  const popSlot = pop ? slots.find((s) => s.gqSlot === GQ_SLOT[pop.slot]) : undefined
  const badges = gq.score ? badgesOf(gq.score.rows) : undefined
  const center = gq.score ? (
    <>
      <span className="gq-center-num">{Math.round(gq.score.score)}</span>
      <br />
      <span className="small">GearQuest score</span>
    </>
  ) : (
    <span className="muted small">{gq.error ? 'GearQuest data unavailable' : 'Scoring gear…'}</span>
  )

  return (
    <PricesCtx.Provider value={prices}>
      <SrcCtx.Provider value={src}>
        <div className="char-hub gear-hub">
          <PaperDoll
            char={char}
            itemLevels={null}
            badges={badges}
            center={center}
            onSlot={(slot, el) => setPop(pop?.slot === slot ? null : { slot, el, key: popKey })}
            activeSlot={pop?.slot ?? null}
            clickable={clickable}
          />
          {pop && popSlot ? (
            <SlotPop
              key={pop.slot}
              anchor={pop.el}
              s={popSlot}
              row={gq.score?.rows.find((r) => r.slot === pop.slot)}
              cat={cat}
              level={level}
              onClose={closePop}
            />
          ) : null}
          <section className="block panel-head">
            <div className="ph-top">
              <h2>
                <span className="kicker">Character · gear</span>
                Gear score{' '}
                <span data-tip="gqScore" className="info" tabIndex={0}>
                  ⓘ
                </span>
              </h2>
            </div>
            <p className="ph-desc">
              Your worn gear against the best pieces for your class, spec and level, from the GearQuest Forever addon.
            </p>
            <div className="ph-row">
              <span className="ph-label">Options</span>
              <div className="ph-fields">
                {gq.d && gq.ctx ? (
                  <label data-tip-text="The spec the lists are ranked for (starts from your talent tree with the most points)">
                    Spec{' '}
                    <select
                      value={gq.ctx.spec.id}
                      onChange={(e) => setSpec(char.slug, e.target.value)}
                      aria-label="Spec to rank gear for"
                    >
                      {gqSpecChoices(gq.d).map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.label}
                        </option>
                      ))}
                    </select>
                  </label>
                ) : null}
                <label data-tip-text="Show the lists for a higher level: what to aim for next (your gear is still what is worn now)">
                  Upgrades for level{' '}
                  <NumberInput
                    min={char.level}
                    max={60}
                    step={1}
                    value={level}
                    onChange={(e) => setLvlOffset(Math.max(0, Number(e.target.value) - char.level))}
                  />
                </label>
                <label className="gq-slider" data-tip-text="How many options an expanded slot lists (the best first)">
                  Options per slot{' '}
                  <input
                    type="range"
                    min={1}
                    max={15}
                    step={1}
                    value={shown}
                    aria-label="Options listed per expanded slot"
                    onChange={(e) => {
                      const v = Number(e.target.value)
                      setShown(v)
                      ls.set(SHOWN_KEY, String(v))
                    }}
                  />
                  <b className="gq-slider-val">{shown}</b>
                </label>
                <label data-tip-text="Pinned: the addon revision this page was checked against. Latest: the addon's newest data on GitHub (may change format).">
                  Addon data{' '}
                  <select value={latest ? 'latest' : 'pinned'} onChange={(e) => setLatest(e.target.value === 'latest')}>
                    <option value="pinned">{GQ_PINNED.label} (pinned)</option>
                    <option value="latest">latest on GitHub</option>
                  </select>
                </label>
              </div>
            </div>
            {gq.d ? (
              <>
                <div className="ph-row">
                  <span className="ph-label">Sources</span>
                  <div className="ph-fields">
                    <div className="fchips gq-fchips" role="group" aria-label="Item sources to list">
                      {SOURCE_KINDS.map((k) => (
                        <label key={k} className="fchip">
                          <input
                            type="checkbox"
                            checked={!filter.off.includes(k)}
                            onChange={(e) =>
                              setFilter({
                                ...filter,
                                off: e.target.checked ? filter.off.filter((x) => x !== k) : [...filter.off, k],
                              })
                            }
                          />
                          {KIND_LABEL[k]}
                        </label>
                      ))}
                    </div>
                  </div>
                </div>
                <div className="ph-row">
                  <span className="ph-label">Hide</span>
                  <div className="ph-fields">
                    {BLOCKERS.map((b) => (
                      <label key={b} className="switch" data-tip-text={BLOCKER_TIP[b]}>
                        <input
                          type="checkbox"
                          checked={filter.hide.includes(b)}
                          onChange={(e) =>
                            setFilter({
                              ...filter,
                              hide: e.target.checked ? [...filter.hide, b] : filter.hide.filter((x) => x !== b),
                            })
                          }
                        />
                        <span className="sw" />
                        {BLOCKER_LABEL[b]}
                      </label>
                    ))}
                    {hiddenTotal ? (
                      <span
                        className="small muted"
                        data-tip-text="List rows left out by the source chips and switches (at this level)"
                      >
                        {hiddenTotal} hidden
                      </span>
                    ) : null}
                    {!isDefaultFilter(filter) ? (
                      <button type="button" className="fchip-btn" onClick={() => setFilter(DEFAULT_FILTER)}>
                        Reset
                      </button>
                    ) : null}
                  </div>
                </div>
              </>
            ) : null}
          </section>

          {!gq.score ? (
            <section className="block">
              <Status gq={gq} char={char} />
            </section>
          ) : (
            <>
              <ScoreSheet gq={gq} char={char} slots={slots} cat={cat} />
              <section className="block">
                <h2>
                  Upgrades by slot{' '}
                  <span data-tip="gqLongTerm" className="info" tabIndex={0}>
                    ⓘ
                  </span>{' '}
                  <span className="muted small">
                    level {level}
                    {level !== char.level ? ' (preview)' : ''}
                  </span>
                </h2>
                <SlotTable slots={slots} rows={gq.score.rows} cat={cat} level={level} shown={shown} />
              </section>
              <section className="block">
                <h2>
                  Upgrades on the auction house{' '}
                  <span data-tip="gqAh" className="info" tabIndex={0}>
                    ⓘ
                  </span>
                </h2>
                <AhTable slots={allSlots} cat={cat} level={level} />
              </section>
            </>
          )}
          <p className="small muted gq-credit">
            Lists, scores and item sources:{' '}
            <a href={GQ_CURSEFORGE} rel="noopener" target="_blank">
              GearQuest Forever
            </a>{' '}
            by weber8210 ({latest ? 'latest' : GQ_PINNED.label}), loaded by your browser from the{' '}
            <a href={`https://github.com/${GQ_REPO}`} rel="noopener" target="_blank">
              addon&apos;s GitHub
            </a>{' '}
            – this site keeps no copy. Quest levels and chains:{' '}
            <a href="https://github.com/Questie/QuestieDB" rel="noopener" target="_blank">
              QuestieDB
            </a>
            .
          </p>
          <Notes
            items={[
              'Numbers can differ slightly from the addon in game, which reads item stats from the game client.',
              'Points are in your spec’s main stat (1 point ≈ 1 Agility for a hunter).',
            ]}
          />
        </div>
      </SrcCtx.Provider>
    </PricesCtx.Provider>
  )
}
