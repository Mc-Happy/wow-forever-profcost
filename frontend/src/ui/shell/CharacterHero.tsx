// Hero banner on every hub: the armory character (portrait, level · race · class, name, guild, profession skills) or
// the character search, plus the shared settings every tool reads (level, faction, auction house).
import { useEffect, useState } from 'react'
import { snapshotCharacters } from '../../services/enchants'
import { HUBS, hubOf, useApp } from '../../state/app'
import { useCharacter } from '../../state/character'
import { PartySwitch } from '../party/PartySwitch'
import { source } from '../../state/source'
import { Emblem } from '../Band'
import { classColor, classIcon, LARGE_ICON } from '../character/classes'
import { CharBar } from './Controls'

const titleCase = (slug: string) =>
  slug
    .split('-')
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ')

function Search({ compact = false }: { compact?: boolean }) {
  const { name, loading, error, load } = useCharacter()
  const [who, setWho] = useState(name)
  const [snap, setSnap] = useState<string[] | null>(null)
  const src = source()
  useEffect(() => {
    if (src.isStatic) void snapshotCharacters(src).then((l) => setSnap(l ?? []))
  }, [src])
  return (
    <form
      className={`hero-search${compact ? ' compact' : ''}`}
      autoComplete="off"
      onSubmit={(e) => {
        e.preventDefault()
        void load(who)
      }}
    >
      <input
        type="search"
        id="charName"
        value={who}
        placeholder="First Surname"
        aria-label="Character name and surname"
        spellCheck={false}
        onChange={(e) => setWho(e.target.value)}
      />
      <button type="submit" disabled={loading}>
        {loading ? 'Loading…' : 'Look up'}
      </button>
      {snap?.length ? (
        <span className="fchips">
          {snap.map((s) => (
            <button
              key={s}
              type="button"
              className="fchip-btn"
              onClick={() => {
                setWho(titleCase(s))
                void load(titleCase(s))
              }}
            >
              {titleCase(s)}
            </button>
          ))}
        </span>
      ) : null}
      {error ? <span className="hero-error">{error}</span> : null}
      {src.isStatic && !compact ? (
        <span className="small muted hero-note">Snapshot: only the listed characters are included</span>
      ) : null}
    </form>
  )
}

export function CharacterHero() {
  const { char, loading, load, clear, version } = useCharacter()
  const tab = useApp((s) => s.tab)
  const busy = useApp((s) => s.busy)
  const hub = HUBS.find((h) => h.id === hubOf(tab)) ?? HUBS[0]
  const [changing, setChanging] = useState(false)
  const src = source()
  const [seen, setSeen] = useState(version)
  if (seen !== version) {
    // a (new) character loaded: leave the search
    setSeen(version)
    setChanging(false)
  }
  const crest = char ? (char.avatarUrl ?? LARGE_ICON(classIcon(char.className))) : null
  return (
    <section className={`hero${hub.id === 'character' ? '' : ' slim'}`} aria-label="Character">
      <div className="hero-inner">
        <div className="hero-avatar" style={char ? ({ '--cls': classColor(char.classId) } as React.CSSProperties) : {}}>
          {crest ? <img src={crest} alt="" /> : <Emblem size={56} />}
        </div>
        <div className="hero-id">
          {char && !changing ? (
            <>
              <div className="kicker">
                Level {char.level} · {char.race} ·{' '}
                <span style={{ color: classColor(char.classId) }}>{char.className}</span>
              </div>
              <h1>
                {char.name} {char.surname}
              </h1>
              <div className="hero-sub">
                {char.guild ? <span className="hero-guild">&lt;{char.guild}&gt;</span> : null}
                <span>EU</span>
                <span className={`badge ${char.faction === 'H' ? 'horde' : 'alliance'}`}>
                  {char.faction === 'H' ? 'Horde' : 'Alliance'}
                </span>
                {src.isStatic ? null : (
                  <button
                    type="button"
                    className="linkish"
                    disabled={loading || busy}
                    data-tip-text="Reload from the Blizzard armory (it updates after logging out)"
                    onClick={() => void load(undefined, true)}
                  >
                    ↻ refresh
                  </button>
                )}
                <button type="button" className="linkish" onClick={() => setChanging(true)}>
                  change
                </button>
                <button
                  type="button"
                  className="linkish"
                  data-tip-text="Forget the character; tools use the level and faction below"
                  onClick={clear}
                >
                  forget
                </button>
              </div>
              <PartySwitch />
            </>
          ) : (
            <>
              <div className="kicker">WoW Forever · profession &amp; market tools</div>
              <h1>{hub.id === 'character' ? 'Your armory, priced' : hub.label}</h1>
              <Search />
              {char ? (
                <button type="button" className="linkish small" onClick={() => setChanging(false)}>
                  ← back to {char.name} {char.surname}
                </button>
              ) : null}
            </>
          )}
        </div>
        {char && !changing ? (
          <dl className="hero-kpis">
            {char.professions.slice(0, 3).map((p) => (
              <div key={p.name} className="kpi">
                <dd>{p.skill}</dd>
                <dt>{p.name}</dt>
              </div>
            ))}
          </dl>
        ) : null}
      </div>
      <div className="hero-controls">
        <CharBar />
      </div>
    </section>
  )
}
