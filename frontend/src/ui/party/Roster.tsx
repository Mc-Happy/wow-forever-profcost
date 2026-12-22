// Party roster: who plays together, their roles, professions and how well enchanted they are. A member card opens that
// character in every tool (hero banner, Enchants, Sell-through skill caps).
import { useState } from 'react'
import { composition, enchantAudit, GATHERING, roleOf, SECONDARY } from '../../domain/party'
import type { Character } from '../../domain/character'
import { STAT_LABEL, type StatKey } from '../../domain/enchantEffect'
import { useApp } from '../../state/app'
import { useCharacter } from '../../state/character'
import { useParty } from '../../state/party'
import { source } from '../../state/source'
import { Empty, Insight } from '../blocks'
import { classColor } from '../character/classes'
import { MemberAvatar, RoleBadge, savedWeights, usePartyChars } from './shared'
import { gearScoreWord, GQ_SLOT_LABEL } from '../../domain/gearquest'
import { useCharGq } from '../../state/gearquest'
import { IndexBadge } from '../gear/GearTab'
import { ActivityFeed, PartyProgress, useLastVisit, usePartyHistory } from './Activity'
import { agoText, lastOnline, newSince } from '../../domain/history'
import { rankDungeons } from '../../domain/dungeons'
import { useDungeonDrops } from './Dungeons'
import { PartyRecords, SharedQuests } from './Records'

/** The member's GearQuest gear score (loads the class's lists from the addon's GitHub on first use). */
function GearLine({ c }: { c: Character }) {
  const gq = useCharGq(c)
  const activate = useParty((s) => s.activate)
  if (gq.error) return <p className="mc-gear small muted">Gear score unavailable</p>
  if (!gq.score) return <p className="mc-gear small muted">Scoring gear…</p>
  const n = Math.round(gq.score.score)
  const weak = [...gq.score.rows].sort((a, b) => a.index - b.index).slice(0, 2)
  return (
    <p className="mc-gear small">
      <button
        type="button"
        className="linkish"
        data-tip-text="GearQuest gear score: worn gear against the best pieces for this class, spec and level – open the Gear page"
        onClick={() => void activate(c.slug).then(() => useApp.getState().set({ tab: 'gear' }))}
      >
        Gear score <IndexBadge index={n} /> {gearScoreWord(n)}
      </button>
      <span className="muted">
        {' '}
        · weakest {weak.map((r) => `${GQ_SLOT_LABEL[r.gqSlot] ?? r.gqSlot} ${r.index}`).join(', ')}
      </span>
    </p>
  )
}

/** The dungeon with the most gear score for this member (default reach), linking to the Dungeons page. */
function BestDungeon({ c }: { c: Character }) {
  const { drops } = useDungeonDrops(c, 2)
  if (!drops) return null
  const best = rankDungeons([{ slug: c.slug, level: c.level }], drops, new Map(), { raids: false }).find(
    (r) => r.gs > 0,
  )
  if (!best) return <p className="mc-dungeon small muted">No dungeon upgrades right now</p>
  return (
    <p className="mc-dungeon small">
      <button
        type="button"
        className="linkish"
        data-tip-text="Where this member's gear upgrades drop – open Party dungeons"
        onClick={() => useApp.getState().set({ tab: 'partyDungeons' })}
      >
        Best dungeon: <b>{best.name}</b>
      </button>{' '}
      <span className="muted">
        · +{best.gs.toFixed(1)} GS ({best.slots} upgrade{best.slots === 1 ? '' : 's'})
      </span>
    </p>
  )
}

function AddMember() {
  const add = useParty((s) => s.add)
  const [who, setWho] = useState('')
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  return (
    <form
      className="party-add"
      autoComplete="off"
      onSubmit={(e) => {
        e.preventDefault()
        setBusy(true)
        void add(who).then((m) => {
          setBusy(false)
          setErr(m)
          if (!m) setWho('')
        })
      }}
    >
      <input
        type="search"
        value={who}
        placeholder="First Surname"
        aria-label="Add a party member (first name and surname)"
        spellCheck={false}
        onChange={(e) => setWho(e.target.value)}
      />
      <button type="submit" disabled={busy || !who.trim()}>
        {busy ? 'Looking up…' : 'Add member'}
      </button>
      {err ? <span className="hero-error">{err}</span> : null}
    </form>
  )
}

const statsText = (s: Partial<Record<StatKey, number>>) =>
  Object.keys(s)
    .map((k) => STAT_LABEL[k as StatKey] ?? k)
    .join(', ')

function MemberCard({
  c,
  active,
  news,
  online,
  now,
}: {
  c: Character
  active: boolean
  news: number
  /** last login (epoch s) from the history, if recorded */
  online: number | null
  /** page-load time (epoch s) */
  now: number
}) {
  const { remove, activate } = useParty()
  const audit = enchantAudit(c, savedWeights(c))
  const crafts = c.professions.filter((p) => !GATHERING.has(p.name) && !SECONDARY.has(p.name))
  const gathers = c.professions.filter((p) => GATHERING.has(p.name) && p.name !== 'Fishing')
  const shown = [...crafts, ...gathers]
  const pct = audit.slots ? audit.enchanted / audit.slots : 0
  return (
    <article
      className={`member-card${active ? ' active' : ''}`}
      style={{ '--cls': classColor(c.classId) } as React.CSSProperties}
      data-member={c.slug}
    >
      <header className="mc-head">
        <MemberAvatar c={c} size={56} />
        <div className="mc-id">
          <div className="kicker">
            Level {c.level} · {c.race}
            {online ? (
              <span className="mc-online" data-tip-text={new Date(online * 1000).toLocaleString()}>
                {' '}
                · online {agoText(online, now)}
              </span>
            ) : null}
            {news ? (
              <span
                className="tag good mc-news"
                data-tip-text="Changes since you last opened the roster – see Activity below"
              >
                {news} new
              </span>
            ) : null}
          </div>
          <h3>
            {c.name} <span className="muted">{c.surname}</span>
          </h3>
          <div className="mc-spec">
            <span style={{ color: classColor(c.classId) }}>{c.className}</span>
            {c.specs.length ? (
              <span className="muted"> · {c.specs.map((s) => `${s.name} ${s.points}`).join(' / ')}</span>
            ) : null}
          </div>
        </div>
        <RoleBadge role={roleOf(c)} />
      </header>
      {c.guild ? (
        <p className="mc-guild small">
          &lt;{c.guild}&gt;
          {c.guildSize ? <span className="muted"> · {c.guildSize} members</span> : null}
        </p>
      ) : null}
      {c.pets?.length ? (
        <p className="mc-pets small">
          <span className="muted">Pets: </span>
          {c.pets.map((p, i) => (
            <span key={`${p.name}|${p.creature}`} data-tip-text={p.active ? 'Active pet' : undefined}>
              {i ? <span className="muted"> · </span> : null}
              <b>{p.name}</b> {p.level} <span className="muted">{p.creature}</span>
              {p.active ? ' 🐾' : ''}
            </span>
          ))}
        </p>
      ) : null}
      <ul className="mc-profs">
        {shown.map((p) => (
          <li key={p.name} className={GATHERING.has(p.name) ? 'gather' : 'craft'}>
            <span className="mc-prof-name">{p.name}</span>
            <span className="mc-bar" aria-hidden="true">
              <i style={{ width: `${Math.min(100, (p.skill / 300) * 100)}%` }} />
            </span>
            <span className="mc-prof-skill">
              {p.skill}
              <span className="muted">/{p.max}</span>
            </span>
          </li>
        ))}
      </ul>
      <GearLine c={c} />
      <BestDungeon c={c} />
      <div className="mc-enchants">
        <span className={`tag ${pct >= 0.75 ? 'good' : pct >= 0.4 ? 'warn' : 'bad'}`}>
          Enchanted {audit.enchanted}/{audit.slots}
        </span>
        {audit.lines
          .filter((l) => l.kind === 'wrongStat')
          .map((l) => (
            <span
              key={l.gear.slot}
              className="tag bad"
              data-tip-text={`${l.gear.enchant?.display} gives ${statsText(l.gear.enchant?.effect.stats ?? {})}, which this build doesn't use`}
            >
              {l.gear.slotName}: wrong stat
            </span>
          ))}
      </div>
      {audit.lines.some((l) => l.kind === 'empty') ? (
        <p className="mc-empty small muted">
          Not enchanted:{' '}
          {audit.lines
            .filter((l) => l.kind === 'empty')
            .map((l) => l.gear.slotName)
            .join(', ')}
        </p>
      ) : null}
      <footer className="mc-actions">
        {active ? (
          <span className="tag good">Active character</span>
        ) : (
          <button
            type="button"
            className="secondary"
            onClick={() => void activate(c.slug).then(() => useApp.getState().set({ tab: 'overview' }))}
          >
            Open in Character
          </button>
        )}
        <button
          type="button"
          className="linkish"
          data-tip-text="Remove from the party (the armory is untouched)"
          onClick={() => remove(c.slug)}
        >
          remove
        </button>
      </footer>
    </article>
  )
}

export function Roster() {
  const { list, members, errors, loading, loadAll } = usePartyChars()
  const active = useCharacter((s) => s.char?.slug)
  const comp = composition(list)
  const audits = list.map((c) => enchantAudit(c, savedWeights(c)))
  const empty = audits.reduce((a, x) => a + x.lines.filter((l) => l.kind === 'empty').length, 0)
  const wrong = audits.reduce((a, x) => a + x.lines.filter((l) => l.kind === 'wrongStat').length, 0)
  const avgLevel = list.length ? list.reduce((a, c) => a + c.level, 0) / list.length : 0
  const logs = usePartyHistory(list)
  const since = useLastVisit()
  const news = since ? newSince(logs, since) : new Map<string, number>()
  const [now] = useState(() => Date.now() / 1000)
  const online = new Map(logs.map((l) => [l.slug, lastOnline(l.log)]))
  return (
    <div className="party">
      <section className="block panel-head">
        <div className="ph-top">
          <h2>Party roster</h2>
          <div className="ph-actions">
            {source().isStatic ? null : (
              <button type="button" className="secondary" disabled={loading} onClick={() => void loadAll(true)}>
                {loading ? 'Loading…' : '↻ Refresh all'}
              </button>
            )}
          </div>
        </div>
        <p className="ph-desc">The characters you play with: roles, professions and enchant gaps.</p>
        <AddMember />
      </section>

      {list.length ? (
        <div className="cards party-sum">
          <div className="card">
            <h3>Members</h3>
            <div className="big">{list.length}</div>
            <div className="sub">avg level {avgLevel.toFixed(1)}</div>
          </div>
          <div className="card">
            <h3>Roles</h3>
            <div className="big party-roles">
              {comp.counts.tank}
              <small>tank</small> {comp.counts.healer}
              <small>heal</small> {comp.counts.dps}
              <small>dps</small>
            </div>
            <div className="sub">{comp.gaps.length ? comp.gaps.join(' · ') : 'Balanced group'}</div>
          </div>
          <div className="card">
            <h3>Enchant gaps</h3>
            <div className="big">{empty}</div>
            <div className="sub">empty slots across the party</div>
          </div>
          <div className="card">
            <h3>Wrong stats</h3>
            <div className="big">{wrong}</div>
            <div className="sub">enchants the build doesn't use</div>
          </div>
        </div>
      ) : null}

      {comp.gaps.length ? (
        <Insight tone="warn" title={comp.gaps.join(' · ')}>
          Dungeons will be harder without one.
        </Insight>
      ) : null}

      {[...errors].map(([slug, msg]) => (
        <Insight key={slug} tone="bad" title={`Couldn't load ${slug}`}>
          {msg}
        </Insight>
      ))}

      {list.length ? (
        <div className="member-grid">
          {list.map((c) => (
            <MemberCard
              key={c.slug}
              c={c}
              active={c.slug === active}
              news={news.get(c.slug) ?? 0}
              online={online.get(c.slug) ?? null}
              now={now}
            />
          ))}
        </div>
      ) : members.length && loading ? (
        <p className="muted">Loading the party…</p>
      ) : (
        <Empty title="No party yet" hint="Add each member by first name and surname." />
      )}

      {list.length ? (
        <div className="party-history">
          <PartyRecords list={list} />
          <SharedQuests list={list} />
        </div>
      ) : null}

      {logs.length ? (
        <div className="party-history">
          <ActivityFeed logs={logs} since={since} />
          <PartyProgress logs={logs} />
        </div>
      ) : null}
    </div>
  )
}
