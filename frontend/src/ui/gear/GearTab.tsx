// Gear: the character's worn gear scored with GearQuest Forever's ranked lists (class, spec, level, faction), the best
// pieces per slot with where they come from, and the upgrades on sale now. The addon's tables are loaded by this
// browser from the author's GitHub repository; nothing of them is stored on this site.
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { ItemsLike } from '../../api/types'
import type { Character } from '../../domain/character'
import {
  ahUpgrades,
  gearScoreWord,
  GQ_CURSEFORGE,
  GQ_PINNED,
  GQ_REPO,
  GQ_SLOT_LABEL,
  gqSpecChoices,
  slotUpgrades,
  SOURCE_LABEL,
  type BarRow,
  type GqData,
  type GqFact,
  type SlotUpgrades,
  type Upgrade,
} from '../../domain/gearquest'
import { store } from '../../domain/store'
import { loadPrices } from '../../services/loaders'
import { useApp } from '../../state/app'
import { useCharacter } from '../../state/character'
import { useCharGq, useGq, type CharGq } from '../../state/gearquest'
import { source } from '../../state/source'
import { Empty, Facts, Insight, Notes } from '../blocks'
import { CharacterLanding } from '../character/Landing'
import { PaperDoll } from '../character/PaperDoll'
import { Money } from '../format'
import { NumberInput } from '../NumberInput'
import { ItemLink } from '../primitives'
import { useHouseReload } from '../useHouseReload'
import { useSortable } from '../useSortable'
import { WatchStar } from '../watch/WatchStar'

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

function Source({ f }: { f: GqFact | null }) {
  if (!f) return <span className="muted small">–</span>
  const where = [f.zone, f.npc ?? f.questName].filter(Boolean).join(' · ')
  return (
    <span className="gq-src" data-tip-text={f.instructions || undefined}>
      <span className={`gq-src-tag src-${f.sourceType}`}>{SOURCE_LABEL[f.sourceType] ?? f.sourceType}</span>
      {where ? <span className="small muted"> {where}</span> : null}
    </span>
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

function ScoreSheet({ gq, char }: { gq: CharGq; char: Character }) {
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
          <b>{gearScoreWord(n)}</b>
          <span className="muted small">
            {char.name} · {s.spec.label} · level {char.level}
          </span>
          <span className="gq-bar" aria-hidden="true">
            <i style={{ width: `${n}%` }} />
          </span>
        </div>
      </div>
      <Facts
        items={[
          { label: 'Slots scored', value: s.rows.length, tip: 'gqScore' },
          { label: 'At the top (100)', value: top },
          {
            label: 'Weakest',
            value: weakest.map((r) => `${slotName(r.gqSlot)} ${r.index}`).join(' · '),
          },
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

function UpgradeLine({ u, cat }: { u: Upgrade; cat: ItemsLike }) {
  return (
    <div className="gq-up">
      <ItemLink cat={cat} id={u.pick.id} />
      {u.pick.suffix ? <span className="small muted"> {u.pick.suffix}</span> : null}{' '}
      <b className="gain">+{pts(u.delta)}</b>
      {u.partner ? (
        <span className="small muted">
          {' '}
          with <ItemLink cat={cat} id={u.partner.id} />
        </span>
      ) : null}
      <div className="small">
        <Source f={u.fact} />
        {u.fact && u.fact.reqLevel ? <span className="muted"> · req. {u.fact.reqLevel}</span> : null}
      </div>
    </div>
  )
}

function SlotTable({
  slots,
  rows,
  cat,
  level,
  open,
  setOpen,
}: {
  slots: SlotUpgrades[]
  /** the gear score rows (worn index per slot) */
  rows: BarRow[]
  cat: ItemsLike
  level: number
  open: string | null
  setOpen: (s: string | null) => void
}) {
  const root = useRef<HTMLDivElement>(null)
  useSortable(root, [slots])
  return (
    <div ref={root} key={`${level}-${slots.length}`}>
      <table className="gq-slots">
        <thead>
          <tr>
            <th>Slot</th>
            <th>Wearing</th>
            <th>Index</th>
            <th>Points</th>
            <th>Best upgrade</th>
            <th>Gain</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {slots.map((s) => {
            const ups = s.rows.filter((u) => u.delta > 0.005 && !s.worn.some((w) => w.gear.id === u.pick.id))
            const best = ups[0]
            const wornIdx = s.worn.map((w) => s.rows.find((u) => u.pick.id === w.gear.id)?.index)
            const isOpen = open === s.gqSlot
            const idx = rows.filter((r) => r.gqSlot === s.gqSlot).map((r) => r.index)
            const twoHand =
              s.gqSlot === 'SecondaryHand' && !s.worn.length && rows.some((r) => r.slot === 'OFF_HAND' && r.loadout)
            return [
              <tr key={s.gqSlot}>
                <td>{slotName(s.gqSlot)}</td>
                <td>
                  {s.worn.length ? (
                    s.worn.map((w, i) => (
                      <div key={w.gear.slot}>
                        <a
                          href={`https://www.wowhead.com/forever/item=${w.gear.id}`}
                          data-item={w.gear.id}
                          target="_blank"
                          rel="noopener"
                        >
                          {w.gear.name}
                        </a>
                        {wornIdx[i] != null ? (
                          <span className="small muted">
                            {' '}
                            rank #{s.rows.find((u) => u.pick.id === w.gear.id)!.pick.rank}
                          </span>
                        ) : null}
                      </div>
                    ))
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
                    <UpgradeLine u={best} cat={cat} />
                  ) : (
                    <span className="muted">best in slot for this level</span>
                  )}
                </td>
                <td data-v={best?.delta ?? 0}>{best ? <b className="gain">+{pts(best.delta)}</b> : '–'}</td>
                <td>
                  <button
                    type="button"
                    className="fchip-btn"
                    aria-expanded={isOpen}
                    onClick={() => setOpen(isOpen ? null : s.gqSlot)}
                  >
                    {isOpen ? 'Hide list' : `List (${s.rows.length})`}
                  </button>
                </td>
              </tr>,
              isOpen ? (
                <tr key={`${s.gqSlot}-list`} className="legacy-detail-row">
                  <td colSpan={7}>
                    <ol className="gq-list">
                      {s.rows.slice(0, 15).map((u) => {
                        const worn = s.worn.some((w) => w.gear.id === u.pick.id)
                        return (
                          <li key={`${u.pick.id}-${u.pick.suffix ?? ''}-${u.pick.rank}`} className={worn ? 'worn' : ''}>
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
                              {worn ? <b className="small"> · wearing</b> : null}
                              {u.pick.guidePlace ? (
                                <span className="small muted"> · Wowhead guide #{u.pick.guidePlace}</span>
                              ) : null}
                              <div className="small">
                                <Source f={u.fact} />
                                {u.fact?.reqLevel ? <span className="muted"> · req. {u.fact.reqLevel}</span> : null}
                                {u.fact?.instructions ? <span className="muted"> · {u.fact.instructions}</span> : null}
                              </div>
                            </div>
                            <span className={u.delta > 0.005 ? 'gain' : 'muted'}>
                              {u.delta > 0.005 ? '+' : ''}
                              {pts(u.delta)}
                            </span>
                          </li>
                        )
                      })}
                    </ol>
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
  const dataVersion = useApp((s) => s.dataVersion)
  const houseVersion = useApp((s) => s.houseVersion)
  const [prices, setPrices] = useState(store.prices)
  useEffect(() => {
    let live = true
    void loadPrices(source())
      .then(() => live && setPrices(store.prices))
      .catch(() => {})
    return () => {
      live = false
    }
  }, [houseVersion])
  const rows = useMemo(
    () =>
      ahUpgrades(slots, prices?.items, level)
        .sort((a, b) => b.perGold - a.perGold)
        .slice(0, 30),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [slots, prices, level, dataVersion],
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
    <div ref={root} key={`${prices.snapshot}-${level}-${rows.length}`}>
      <table className="gq-ah">
        <thead>
          <tr>
            <th>Item</th>
            <th>Slot</th>
            <th>Gain</th>
            <th>Price</th>
            <th>Gain / g</th>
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
                <b className="gain">+{pts(u.delta)}</b>
              </td>
              <td>
                <Money c={u.price} />
              </td>
              <td data-v={u.perGold}>{u.perGold >= 10 ? u.perGold.toFixed(0) : u.perGold.toFixed(2)}</td>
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
  const [open, setOpen] = useState<string | null>(null)
  useHouseReload(() => loadPrices(source()), true)

  const level = char ? Math.min(60, char.level + lvlOffset) : 0
  const cat = useMemo(() => (gq.d ? factsCat(gq.d) : { items: {} }), [gq.d])
  const slots = useMemo(
    () => (char && gq.ctx && gq.score ? slotUpgrades(gq.ctx, char, gq.tips, level) : []),
    [char, gq.ctx, gq.score, gq.tips, level],
  )

  if (!char) return <CharacterLanding loading={loading} />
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
    <div className="char-hub gear-hub">
      <PaperDoll char={char} itemLevels={null} badges={badges} center={center} />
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
            <label data-tip-text="Pinned: the addon revision this page was checked against. Latest: the addon's newest data on GitHub (may change format).">
              Addon data{' '}
              <select value={latest ? 'latest' : 'pinned'} onChange={(e) => setLatest(e.target.value === 'latest')}>
                <option value="pinned">{GQ_PINNED.label} (pinned)</option>
                <option value="latest">latest on GitHub</option>
              </select>
            </label>
          </div>
        </div>
      </section>

      {!gq.score ? (
        <section className="block">
          <Status gq={gq} char={char} />
        </section>
      ) : (
        <>
          <ScoreSheet gq={gq} char={char} />
          <section className="block">
            <h2>
              Upgrades by slot{' '}
              <span className="muted small">
                level {level}
                {level !== char.level ? ' (preview)' : ''}
              </span>
            </h2>
            <SlotTable slots={slots} rows={gq.score.rows} cat={cat} level={level} open={open} setOpen={setOpen} />
          </section>
          <section className="block">
            <h2>
              Upgrades on the auction house{' '}
              <span data-tip="gqAh" className="info" tabIndex={0}>
                ⓘ
              </span>
            </h2>
            <AhTable slots={slots} cat={cat} level={level} />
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
        – this site keeps no copy.
      </p>
      <Notes
        items={[
          'Numbers can differ slightly from the addon in game, which reads item stats from the game client.',
          'Points are in your spec’s main stat (1 point ≈ 1 Agility for a hunter).',
        ]}
      />
    </div>
  )
}
