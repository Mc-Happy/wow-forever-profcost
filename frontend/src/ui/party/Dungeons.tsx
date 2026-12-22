// Party dungeons: where each member's GearQuest upgrades drop, dungeon → boss → item, ranked by the gear score the
// whole party would gain – plus a member focus and a loot check ("who is this drop for?").
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import type { Character } from '../../domain/character'
import { WH_URL } from '../../domain/constants'
import {
  dungeonCatalogue,
  lootCheck,
  memberDrops,
  QUEST_BUCKET,
  rankDungeons,
  type DungeonRank,
  dungeonArt,
  statChips,
  type DungeonInfo,
  type Drop,
} from '../../domain/dungeons'
import { bossKills, dungeonKey } from '../../domain/history'
import { GQ_CURSEFORGE, GQ_PINNED, GQ_REPO, GQ_SLOT_LABEL, slotUpgrades, type GqData } from '../../domain/gearquest'
import { useCharGq, useGq } from '../../state/gearquest'
import { ls } from '../../state/storage'
import { Empty, Insight } from '../blocks'
import { classColor, LARGE_ICON } from '../character/classes'
import { itemIcon, useIconVersion } from '../../services/whIcon'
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

/** The member picked by clicking a chip: other members' items are greyed out (click again to clear). */
const Pick = createContext<{ who: string; toggle: (slug: string) => void }>({ who: '', toggle: () => {} })

const firstName = (c: Character | undefined) => c?.name ?? '?'

const HAND: Record<string, string> = { two: 'Two-hand', one: 'One-hand', main: 'Main hand', off: 'Off hand' }
const SLOT: Record<string, string> = { ...GQ_SLOT_LABEL, Finger: 'Ring', Back: 'Cloak', Ranged: 'Ranged' }

/** "Chest · Mail · ilvl 47 · req 44" */
function subline(x: Drop): string {
  const f = x.up.fact
  const slot = x.up.pick.hand
    ? (HAND[x.up.pick.hand] ?? SLOT[x.up.pick.slot])
    : (SLOT[x.up.pick.slot] ?? x.up.pick.slot)
  return [slot, x.stats?.kind, f?.ilvl ? `ilvl ${f.ilvl}` : null, f?.reqLevel ? `req ${f.reqLevel}` : null]
    .filter(Boolean)
    .join(' · ')
}

function ItemIcon({ x }: { x: Drop }) {
  useIconVersion()
  const icon = itemIcon(x.up.pick.id)
  return (
    <a
      className={`dg-icon q${x.up.fact?.quality ?? 1}`}
      href={`${WH_URL}/item=${x.up.pick.id}`}
      data-wh-iconize-link="false"
      target="_blank"
      rel="noreferrer"
      aria-label={x.up.fact?.name ?? `Item ${x.up.pick.id}`}
    >
      {icon ? <img src={LARGE_ICON(icon)} alt="" width={40} height={40} loading="lazy" /> : null}
    </a>
  )
}

function GainChip({ x, c, top }: { x: Drop; c: Character | undefined; top: boolean }) {
  const req = x.up.fact?.reqLevel ?? 0
  const tip = [
    `${firstName(c)}: +${x.gs.toFixed(1)} gear score (+${x.up.delta.toFixed(1)} GearQuest pts)`,
    x.replaces ? `replaces ${x.replaces}` : 'fills an empty slot',
    x.soon ? `needs level ${req}` : '',
    x.up.life.levels > 1 ? `stays near the top for ${x.up.life.levels} levels` : '',
  ]
    .filter(Boolean)
    .join(' · ')
  const { who, toggle } = useContext(Pick)
  return (
    <button
      type="button"
      className={`dg-chip${top ? ' top' : ''}${x.soon ? ' soon' : ''}${who === x.slug ? ' picked' : ''}`}
      style={{ '--cls': c ? classColor(c.classId) : 'var(--sand)' } as React.CSSProperties}
      data-tip-text={`${tip} · click to show only ${firstName(c)}'s items`}
      aria-pressed={who === x.slug}
      onClick={() => toggle(x.slug)}
    >
      {firstName(c)} <b>+{x.gs.toFixed(1)}</b>
      {x.soon ? <span aria-label={`needs level ${req}`}> ⏳{req}</span> : null}
    </button>
  )
}

/** One item as a tile: icon, name, slot / type / levels, stats, effect, and who it upgrades (one chip per member). */
function DropTile({
  xs,
  chars,
  best,
  where,
}: {
  xs: Drop[]
  chars: Map<string, Character>
  best: number
  /** extra line: dungeon · boss (loot check), boss only (a dungeon's section) */
  where?: 'full' | 'boss'
}) {
  const x = xs[0]
  const f = x.up.fact
  const stats = statChips(x.stats)
  const replaced = [...new Set(xs.map((d) => d.replaces).filter(Boolean))]
  const { who } = useContext(Pick)
  return (
    <li className={`dg-tile${who && !xs.some((d) => d.slug === who) ? ' dim' : ''}`} data-q={f?.quality ?? 1}>
      <ItemIcon x={x} />
      <div className="dg-tile-main">
        <a
          className={`dg-tile-name q${f?.quality ?? 1}`}
          href={`${WH_URL}/item=${x.up.pick.id}`}
          data-wh-iconize-link="false"
          target="_blank"
          rel="noreferrer"
        >
          {f?.name ?? `#${x.up.pick.id}`}
        </a>
        <div className="dg-tile-sub">{subline(x)}</div>
        {where ? <div className="dg-tile-where">{where === 'full' ? `${x.dungeon} · ${x.boss}` : x.boss}</div> : null}
      </div>
      {stats.length ? (
        <div className="dg-stats">
          {stats.map((s) => (
            <span key={s}>{s}</span>
          ))}
        </div>
      ) : null}
      {f?.proc ? (
        <div className="dg-proc" data-tip-text={f.proc}>
          {f.proc}
        </div>
      ) : null}
      <div className="dg-tile-for">
        {xs.map((d) => (
          <GainChip key={d.slug} x={d} c={chars.get(d.slug)} top={d.gs === best && best > 0} />
        ))}
        {replaced.length === 1 ? <span className="dg-repl">replaces {replaced[0]}</span> : null}
      </div>
    </li>
  )
}

/** Drops grouped by item (one tile per item, chips for every member it upgrades). */
function Tiles({ drops, chars, where }: { drops: Drop[]; chars: Map<string, Character>; where?: 'full' | 'boss' }) {
  const items = new Map<number, Drop[]>()
  for (const x of drops) items.set(x.up.pick.id, [...(items.get(x.up.pick.id) ?? []), x])
  const best = Math.max(0, ...drops.map((x) => x.gs))
  const list = [...items.values()].map((xs) => [...xs].sort((a, b) => b.gs - a.gs)).sort((a, b) => b[0].gs - a[0].gs)
  return (
    <ul className="dg-tiles">
      {list.map((xs) => (
        <DropTile key={xs[0].up.pick.id} xs={xs} chars={chars} best={best} where={where} />
      ))}
    </ul>
  )
}

/** The dungeon's journal artwork (Blizzard), or a styled placeholder for Forever's new dungeons. */
function DungeonArt({ name, raid }: { name: string; raid?: boolean }) {
  const [failed, setFailed] = useState(false)
  const src = dungeonArt(name)
  if (!src || failed)
    return (
      <span className={`dg-art none${raid ? ' raid' : ''}`} aria-hidden="true">
        {name
          .replace(/^The /, '')
          .split(/[\s']+/)
          .filter((w) => /^[A-Z]/.test(w))
          .slice(0, 2)
          .map((w) => w[0])
          .join('')}
      </span>
    )
  return (
    <img className="dg-art" src={src} alt="" loading="lazy" width={128} height={64} onError={() => setFailed(true)} />
  )
}

const levelsText = (r: DungeonRank) =>
  r.info
    ? `drops for levels ${r.info.lo === r.info.hi ? r.info.lo : `${r.info.lo}–${r.info.hi}`}${r.info.raid ? ' · raid' : ''}`
    : ''

type Kills = Map<string, { boss: string; kills: number }[]>

/** "Bosses killed: Missalot 3 · Paladyn 1" (from Blizzard's statistics), the bosses in the tooltip. */
function KillLine({ kills, chars }: { kills: Kills | undefined; chars: Map<string, Character> }) {
  if (!kills?.size) return null
  return (
    <div className="dg-kills small">
      <span className="muted">Bosses killed:</span>{' '}
      {[...kills].map(([slug, ks], i) => {
        const c = chars.get(slug)
        return (
          <span key={slug} data-tip-text={ks.map((k) => `${k.boss} ×${k.kills}`).join(' · ')}>
            {i ? <span className="muted"> · </span> : null}
            <span style={{ color: c ? classColor(c.classId) : undefined }}>{firstName(c)}</span> {ks.length}
          </span>
        )
      })}
    </div>
  )
}

/** Members who killed a boss (names matched loosely: GearQuest and Blizzard spell some bosses differently). */
function bossKillers(kills: Kills | undefined, boss: string, chars: Map<string, Character>): string {
  if (!kills) return ''
  const want = dungeonKey(boss)
  const who: string[] = []
  for (const [slug, ks] of kills) {
    const k = ks.find((x) => dungeonKey(x.boss) === want)
    if (k) who.push(`${firstName(chars.get(slug))}${k.kills > 1 ? ` ×${k.kills}` : ''}`)
  }
  return who.join(', ')
}

function DungeonCard({
  r,
  chars,
  open,
  toggle,
  kills,
}: {
  r: DungeonRank
  chars: Map<string, Character>
  open: boolean
  toggle: () => void
  /** member slug → bosses killed in this dungeon */
  kills?: Kills
}) {
  const { who, toggle: pick } = useContext(Pick)
  const mineGain = who ? (r.members.find((m) => m.slug === who)?.slots ?? 0) : 1
  return (
    <article className={`dg-card fit-${r.fit}${mineGain ? '' : ' dim'}`}>
      {/* the whole header toggles (mouse); the name is the keyboard / screen reader control */}
      <div className="dg-head" onClick={toggle}>
        <DungeonArt name={r.name} raid={r.info?.raid} />
        <span className="dg-name">
          <button
            type="button"
            className="dg-toggle"
            aria-expanded={open}
            onClick={(e) => {
              e.stopPropagation()
              toggle()
            }}
          >
            <span className="dg-caret" aria-hidden="true">
              {open ? '▾' : '▸'}
            </span>{' '}
            <b>{r.name}</b>
          </button>
          {r.info ? <span className="small muted"> · {levelsText(r)}</span> : null}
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
              <button
                type="button"
                key={m.slug}
                className={`dg-mem${m.slots ? '' : ' none'}${who === m.slug ? ' picked' : ''}`}
                style={{ '--cls': c ? classColor(c.classId) : 'var(--sand)' } as React.CSSProperties}
                aria-pressed={who === m.slug}
                data-tip-text={`${
                  m.slots
                    ? `${firstName(c)}: ${m.slots} slot${m.slots === 1 ? '' : 's'} upgraded, +${m.gs.toFixed(1)} gear score`
                    : `${firstName(c)}: nothing here`
                } · click to show only ${firstName(c)}'s items`}
                onClick={(e) => {
                  e.stopPropagation()
                  pick(m.slug)
                }}
              >
                {firstName(c)} {m.slots ? <b>+{m.gs.toFixed(1)}</b> : <span className="muted">–</span>}
              </button>
            )
          })}
        </span>
      </div>
      <KillLine kills={kills} chars={chars} />
      {open ? (
        <div className="dg-body">
          {r.bosses.map((b) => (
            <section key={b.boss} className="dg-boss">
              <h4>
                {b.boss}
                {bossKillers(kills, b.boss, chars) ? (
                  <span className="dg-killed small"> ✓ killed by {bossKillers(kills, b.boss, chars)}</span>
                ) : null}
              </h4>
              <Tiles drops={b.drops} chars={chars} />
            </section>
          ))}
        </div>
      ) : null}
    </article>
  )
}

/** One member's upgrades, a section per dungeon (best first): banner, the member's gain, then the items' tiles. */
function MemberFocus({
  drops,
  c,
  chars,
  cat,
  raids,
}: {
  drops: Drop[]
  c: Character
  chars: Map<string, Character>
  cat: Map<string, DungeonInfo>
  raids: boolean
}) {
  const mine = drops.filter((x) => x.slug === c.slug)
  const ranks = rankDungeons([{ slug: c.slug, level: c.level }], mine, cat, { raids }).filter((r) => r.slots)
  if (!ranks.length) return <p className="muted">No dungeon upgrades for {c.name} at this reach.</p>
  return (
    <div className="dg-list">
      {ranks.map((r) => (
        <section key={r.name} className={`dg-card dg-focus-sec fit-${r.fit}`}>
          <header className="dg-head static">
            <DungeonArt name={r.name} raid={r.info?.raid} />
            <span className="dg-name">
              <b>{r.name}</b>
              {r.info ? <span className="small muted"> · {levelsText(r)}</span> : null}
              {r.fit !== 'all' && r.info ? <span className="tag warn small">too high</span> : null}
            </span>
            <span className="dg-total">
              +{r.gs.toFixed(1)} GS{' '}
              <span className="small muted">
                · {r.slots} upgrade{r.slots === 1 ? '' : 's'}
              </span>
            </span>
          </header>
          <div className="dg-body">
            <Tiles drops={r.bosses.flatMap((b) => b.drops)} chars={chars} where="boss" />
          </div>
        </section>
      ))}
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
  const [picked, setPicked] = useState('')
  // the "showing X's items" bar sticks just under the site header, whatever its height
  useEffect(() => {
    const head = document.querySelector('.site-header')
    if (!picked || !head) return
    const set = () =>
      document.documentElement.style.setProperty('--site-head-h', `${head.getBoundingClientRect().height}px`)
    set()
    const ro = new ResizeObserver(set)
    ro.observe(head)
    return () => ro.disconnect()
  }, [picked])
  const pickCtx = useMemo(
    () => ({ who: picked, toggle: (slug: string) => setPicked((p) => (p === slug ? '' : slug)) }),
    [picked],
  )
  const [openSet, setOpen] = useState<Set<string> | null>(null)
  const [per, setPer] = useState(new Map<string, { drops: Drop[] | null; d: GqData | null; error: boolean }>())
  const onDrops = useCallback(
    (slug: string, v: { drops: Drop[] | null; d: GqData | null; error: boolean }) =>
      setPer((m) => new Map(m).set(slug, v)),
    [],
  )
  const chars = useMemo(() => new Map(list.map((c) => [c.slug, c])), [list])
  const kills = useMemo(() => bossKills(list), [list])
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
    <Pick.Provider value={pickCtx}>
      <div className={`party dungeons${picked ? ' picking' : ''}`}>
        {list.map((c) => (
          <Reporter key={c.slug} c={c} reach={reach} onDrops={onDrops} />
        ))}
        <section className="block panel-head">
          <div className="ph-top">
            <h2>Party dungeons</h2>
          </div>
          <p className="ph-desc">
            Where the party&apos;s gear upgrades drop, ranked by the gear score everyone would gain. Open a dungeon to
            see each boss&apos;s drops and who they are for.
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

        {picked ? (
          <div className="dg-picked" role="status">
            <span>
              Showing{' '}
              <b style={{ color: chars.get(picked) ? classColor(chars.get(picked)!.classId) : undefined }}>
                {firstName(chars.get(picked))}
              </b>
              &apos;s items – the rest are greyed out
            </span>
            <button type="button" className="linkish" onClick={() => setPicked('')}>
              Show everyone
            </button>
          </div>
        ) : null}

        {query.trim().length >= 3 ? (
          <section className="block dg-check">
            <h3>Loot check</h3>
            {checked.length ? (
              <Tiles drops={checked} chars={chars} where="full" />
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
          <>
            <h3 className="dg-focus-title" style={{ color: classColor(focusChar.classId) }}>
              {focusChar.name}&apos;s dungeon upgrades
            </h3>
            <MemberFocus drops={drops} c={focusChar} chars={chars} cat={cat} raids={raids} />
          </>
        ) : ranks.length ? (
          <div className="dg-list">
            {ranks.map((r) => (
              <DungeonCard
                key={r.name}
                r={r}
                chars={chars}
                open={open.has(r.name)}
                toggle={() => toggle(r.name)}
                kills={kills.get(dungeonKey(r.name))}
              />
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
    </Pick.Provider>
  )
}
