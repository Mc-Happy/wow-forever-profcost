// Party dungeons: where each member's GearQuest upgrades drop, dungeon → boss → item, ranked by the gear score the
// whole party would gain – plus a member focus and a loot check ("who is this drop for?").
import { useCallback, useEffect, useMemo, useState } from 'react'
import type { Character } from '../../domain/character'
import { WH_URL } from '../../domain/constants'
import {
  dungeonCatalogue,
  lootCheck,
  memberDrops,
  QUEST_BUCKET,
  rankDungeons,
  type DungeonRank,
  type Drop,
} from '../../domain/dungeons'
import { GQ_CURSEFORGE, GQ_PINNED, GQ_REPO, GQ_SLOT_LABEL, slotUpgrades, type GqData } from '../../domain/gearquest'
import { useCharGq, useGq } from '../../state/gearquest'
import { ls } from '../../state/storage'
import { Empty, Insight } from '../blocks'
import { classColor } from '../character/classes'
import { usePartyChars } from './shared'

const REACH_KEY = 'profcost.dungeonReach'
const RAIDS_KEY = 'profcost.dungeonRaids'

/** A member's dungeon upgrades (own class data; `null` while GearQuest loads). */
export function useDungeonDrops(
  c: Character,
  reach: number,
): { drops: Drop[] | null; d: GqData | null; error: boolean } {
  const gq = useCharGq(c)
  const drops = useMemo(() => {
    if (!gq.ctx || !gq.d || !gq.score) return null
    const slots = slotUpgrades(gq.ctx, c, gq.tips)
    return memberDrops(c.slug, c.level, gq.d, slots, dungeonCatalogue([gq.d]), reach)
  }, [gq.ctx, gq.d, gq.score, gq.tips, c, reach])
  return { drops, d: gq.d, error: !!gq.error }
}

/** Runs one member's hook and reports the result up (hooks can't run in a loop over members). */
function Reporter({
  c,
  reach,
  onDrops,
}: {
  c: Character
  reach: number
  onDrops: (slug: string, v: { drops: Drop[] | null; d: GqData | null; error: boolean }) => void
}) {
  const { drops, d, error } = useDungeonDrops(c, reach)
  useEffect(() => onDrops(c.slug, { drops, d, error }), [c.slug, drops, d, error, onDrops])
  return null
}

const firstName = (c: Character | undefined) => c?.name ?? '?'

function ItemA({ x }: { x: Drop }) {
  const f = x.up.fact
  return (
    <a
      className={`q${f?.quality ?? 1}`}
      href={`${WH_URL}/item=${x.up.pick.id}`}
      target="_blank"
      rel="noreferrer"
      data-tip-text={f?.instructions || undefined}
    >
      {f?.name ?? `#${x.up.pick.id}`}
    </a>
  )
}

function GainChip({ x, c, top }: { x: Drop; c: Character | undefined; top: boolean }) {
  const req = x.up.fact?.reqLevel ?? 0
  const tip = [
    `${firstName(c)}: +${x.gs.toFixed(1)} gear score, +${x.up.delta.toFixed(1)} GearQuest points in ${GQ_SLOT_LABEL[x.up.pick.slot] ?? x.up.pick.slot}`,
    x.soon ? `needs level ${req}` : '',
    x.up.life.levels > 1 ? `stays near the top for ${x.up.life.levels} levels` : '',
  ]
    .filter(Boolean)
    .join(' · ')
  return (
    <span
      className={`dg-chip${top ? ' top' : ''}${x.soon ? ' soon' : ''}`}
      style={{ '--cls': c ? classColor(c.classId) : 'var(--sand)' } as React.CSSProperties}
      data-tip-text={tip}
    >
      {firstName(c)} <b>+{x.gs.toFixed(1)}</b>
      {x.soon ? <span aria-label={`needs level ${req}`}> ⏳{req}</span> : null}
    </span>
  )
}

function DungeonCard({
  r,
  chars,
  open,
  toggle,
}: {
  r: DungeonRank
  chars: Map<string, Character>
  open: boolean
  toggle: () => void
}) {
  const best = Math.max(0, ...r.bosses.flatMap((b) => b.drops.map((x) => x.gs)))
  return (
    <article className={`dg-card fit-${r.fit}`}>
      <button type="button" className="dg-head" aria-expanded={open} onClick={toggle}>
        <span className="dg-name">
          <b>{r.name}</b>
          {r.info ? (
            <span className="small muted">
              {' '}
              · drops for levels {r.info.lo === r.info.hi ? r.info.lo : `${r.info.lo}–${r.info.hi}`}
              {r.info.raid ? ' · raid' : ''}
            </span>
          ) : null}
          {r.fit !== 'all' && r.info ? (
            <span className="tag warn small" data-tip-text="Some members are more than 2 levels under its drops">
              {r.fit === 'none' ? 'too high' : 'high for some'}
            </span>
          ) : null}
        </span>
        <span className="dg-total" data-tip-text="Gear score the party gains: each member's best drop per slot, summed">
          +{r.gs.toFixed(1)} GS{' '}
          <span className="small muted">
            · {r.slots} upgrade{r.slots === 1 ? '' : 's'}
          </span>
        </span>
        <span className="dg-members">
          {r.members.map((m) => {
            const c = chars.get(m.slug)
            return (
              <span
                key={m.slug}
                className={`dg-mem${m.slots ? '' : ' none'}`}
                style={{ '--cls': c ? classColor(c.classId) : 'var(--sand)' } as React.CSSProperties}
                data-tip-text={
                  m.slots
                    ? `${firstName(c)}: ${m.slots} slot${m.slots === 1 ? '' : 's'} upgraded, +${m.gs.toFixed(1)} gear score`
                    : `${firstName(c)}: nothing here`
                }
              >
                {firstName(c)} {m.slots ? <b>+{m.gs.toFixed(1)}</b> : <span className="muted">–</span>}
              </span>
            )
          })}
        </span>
      </button>
      {open ? (
        <div className="dg-body">
          {r.bosses.map((b) => {
            // one row per item, with every member it upgrades
            const items = new Map<number, Drop[]>()
            for (const x of b.drops) items.set(x.up.pick.id, [...(items.get(x.up.pick.id) ?? []), x])
            return (
              <div key={b.boss} className="dg-boss">
                <h4>{b.boss}</h4>
                <ul>
                  {[...items.values()].map((xs) => (
                    <li key={xs[0].up.pick.id}>
                      <span className="dg-item">
                        <ItemA x={xs[0]} />{' '}
                        <span className="small muted">{GQ_SLOT_LABEL[xs[0].up.pick.slot] ?? xs[0].up.pick.slot}</span>
                      </span>
                      <span className="dg-for">
                        {xs.map((x) => (
                          <GainChip key={x.slug} x={x} c={chars.get(x.slug)} top={x.gs === best && best > 0} />
                        ))}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )
          })}
        </div>
      ) : null}
    </article>
  )
}

function MemberFocus({ drops, c, chars }: { drops: Drop[]; c: Character; chars: Map<string, Character> }) {
  const mine = drops.filter((x) => x.slug === c.slug).sort((a, b) => b.gs - a.gs)
  if (!mine.length) return <p className="muted">No dungeon upgrades for {c.name} at this reach.</p>
  return (
    <div className="table-wrap">
      <table className="dg-focus">
        <thead>
          <tr>
            <th>Item</th>
            <th>Slot</th>
            <th>Where</th>
            <th className="num">Gear score</th>
          </tr>
        </thead>
        <tbody>
          {mine.map((x) => (
            <tr key={x.up.pick.id}>
              <td>
                <ItemA x={x} />
              </td>
              <td className="muted">{GQ_SLOT_LABEL[x.up.pick.slot] ?? x.up.pick.slot}</td>
              <td>
                {x.dungeon} <span className="muted small">· {x.boss}</span>
              </td>
              <td className="num">
                <GainChip x={x} c={chars.get(x.slug)} top={false} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

export function Dungeons() {
  const { list, loading } = usePartyChars()
  const latest = useGq((s) => s.latest)
  const [reach, setReach] = useState(() => Number(ls.get(REACH_KEY) ?? 2) || 0)
  const [raids, setRaids] = useState(() => ls.get(RAIDS_KEY) === '1')
  const [focus, setFocus] = useState('')
  const [query, setQuery] = useState('')
  const [openSet, setOpen] = useState<Set<string> | null>(null)
  const [per, setPer] = useState(new Map<string, { drops: Drop[] | null; d: GqData | null; error: boolean }>())
  const onDrops = useCallback(
    (slug: string, v: { drops: Drop[] | null; d: GqData | null; error: boolean }) =>
      setPer((m) => new Map(m).set(slug, v)),
    [],
  )
  const chars = useMemo(() => new Map(list.map((c) => [c.slug, c])), [list])
  const live = list.map((c) => per.get(c.slug))
  const ready = live.filter((v) => v?.drops)
  const datas = [...new Set(ready.map((v) => v!.d!))]
  // cheap: each class's dungeon levels are memoised in domain/dungeons.ts
  const cat = dungeonCatalogue(datas)
  const drops = ready.flatMap((v) => v!.drops!)
  const ranks = rankDungeons(
    list.map((c) => ({ slug: c.slug, level: c.level })),
    drops,
    cat,
    { raids },
  )
  const open = openSet ?? new Set(ranks.slice(0, 1).map((r) => r.name))
  const toggle = (n: string) => {
    const s = new Set(open)
    if (s.has(n)) s.delete(n)
    else s.add(n)
    setOpen(s)
  }
  const checked = lootCheck(drops, query)
  const focusChar = focus ? chars.get(focus) : undefined
  const failed = list.filter((c) => per.get(c.slug)?.error)
  return (
    <div className="party dungeons">
      {list.map((c) => (
        <Reporter key={c.slug} c={c} reach={reach} onDrops={onDrops} />
      ))}
      <section className="block panel-head">
        <div className="ph-top">
          <h2>Party dungeons</h2>
        </div>
        <p className="ph-desc">
          Where the party&apos;s gear upgrades drop, ranked by the gear score everyone would gain. Open a dungeon to see
          each boss&apos;s drops and who they are for.
        </p>
        <div className="dg-controls">
          <label data-tip-text="Also count drops a member can wear within this many levels (marked ⏳)">
            Levels ahead{' '}
            <select
              value={reach}
              onChange={(e) => {
                setReach(Number(e.target.value))
                ls.set(REACH_KEY, e.target.value)
              }}
            >
              {[0, 1, 2, 3, 5].map((n) => (
                <option key={n} value={n}>
                  {n ? `+${n}` : 'none'}
                </option>
              ))}
            </select>
          </label>
          <label>
            <input
              type="checkbox"
              checked={raids}
              onChange={(e) => {
                setRaids(e.target.checked)
                ls.set(RAIDS_KEY, e.target.checked ? '1' : '0')
              }}
            />{' '}
            Include raids
          </label>
          <label>
            Focus{' '}
            <select value={focus} onChange={(e) => setFocus(e.target.value)}>
              <option value="">Whole party</option>
              {list.map((c) => (
                <option key={c.slug} value={c.slug}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>
          <input
            type="search"
            className="dg-loot"
            placeholder="Loot check: item name…"
            aria-label="Loot check: who does this item upgrade?"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
      </section>

      {query.trim().length >= 3 ? (
        <section className="block dg-check">
          <h3>Loot check</h3>
          {checked.length ? (
            <ul>
              {checked.map((x) => (
                <li key={`${x.slug}-${x.up.pick.id}`}>
                  <ItemA x={x} /> <span className="small muted">({x.dungeon})</span>{' '}
                  <GainChip x={x} c={chars.get(x.slug)} top={x === checked[0]} />
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted small">No party member gains from an item named like that (dungeon drops only).</p>
          )}
        </section>
      ) : null}

      {failed.length ? (
        <Insight tone="bad" title="GearQuest data unavailable">
          Couldn&apos;t load the lists for {failed.map((c) => c.name).join(', ')} – see the Gear page.
        </Insight>
      ) : null}

      {!list.length ? (
        loading ? (
          <p className="muted">Loading the party…</p>
        ) : (
          <Empty title="No party yet" hint="Add members on the Roster first." />
        )
      ) : ready.length < list.length - failed.length ? (
        <p className="muted" role="status">
          Scoring gear ({ready.length}/{list.length})…
        </p>
      ) : null}

      {focusChar ? (
        <section className="block">
          <h3>{focusChar.name}&apos;s dungeon upgrades</h3>
          <MemberFocus drops={drops} c={focusChar} chars={chars} />
        </section>
      ) : ranks.length ? (
        <div className="dg-list">
          {ranks.map((r) => (
            <DungeonCard key={r.name} r={r} chars={chars} open={open.has(r.name)} toggle={() => toggle(r.name)} />
          ))}
        </div>
      ) : ready.length ? (
        <Empty title="No dungeon upgrades" hint="Nobody's gear can be improved by a dungeon drop at this reach." />
      ) : null}

      {ranks.some((r) => r.name === QUEST_BUCKET) ? (
        <p className="small muted">
          &ldquo;{QUEST_BUCKET}&rdquo;: rewards of dungeon quests whose text doesn&apos;t name the dungeon.
        </p>
      ) : null}
      <p className="small muted gq-credit">
        Lists, scores and item sources:{' '}
        <a href={GQ_CURSEFORGE} rel="noopener" target="_blank">
          GearQuest Forever
        </a>{' '}
        by weber8210 ({latest ? 'latest' : GQ_PINNED.label}), loaded by your browser from the{' '}
        <a href={`https://github.com/${GQ_REPO}`} rel="noopener" target="_blank">
          addon&apos;s GitHub
        </a>
        .
      </p>
    </div>
  )
}
