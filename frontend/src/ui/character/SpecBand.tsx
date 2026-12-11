// Under the paper-doll: the spec ribbon with the headline stats (as on the armory), and profession cards that jump
// straight into the tools for that profession.
import type { Preset } from '../../domain/buildWeights'
import type { Character } from '../../domain/character'
import { powerLabel } from '../../domain/charStats'
import { ALCHEMY, PROFESSIONS } from '../../domain/constants'
import { useApp, type Tab } from '../../state/app'
import { WIcon } from '../primitives'
import { calculate } from '../estimator/actions'
import { classColor } from './classes'

const PRIMARY: Record<number, string[]> = {
  1: ['strength', 'stamina'],
  2: ['strength', 'intellect'],
  3: ['agility', 'stamina'],
  4: ['agility', 'stamina'],
  5: ['intellect', 'spirit'],
  7: ['intellect', 'agility'],
  8: ['intellect', 'spirit'],
  9: ['intellect', 'stamina'],
  11: ['agility', 'intellect'],
}
const LABEL: Record<string, string> = {
  strength: 'Strength',
  agility: 'Agility',
  stamina: 'Stamina',
  intellect: 'Intellect',
  spirit: 'Spirit',
}
const fmt = (v: number | undefined) => Math.round(v ?? 0).toLocaleString('en-US')

const SPEC_ICON: Record<string, string> = {
  Marksmanship: 'ability_marksmanship',
  'Beast Mastery': 'ability_hunter_beasttaming',
  Survival: 'ability_hunter_swiftstrike',
  Arms: 'ability_rogue_eviscerate',
  Fury: 'ability_warrior_innerrage',
  Protection: 'inv_shield_06',
  Holy: 'spell_holy_holybolt',
  Retribution: 'spell_holy_auraoflight',
  Assassination: 'ability_rogue_eviscerate',
  Combat: 'ability_backstab',
  Subtlety: 'ability_stealth',
  Discipline: 'spell_holy_wordfortitude',
  Shadow: 'spell_shadow_shadowwordpain',
  Elemental: 'spell_nature_lightning',
  Enhancement: 'spell_nature_lightningshield',
  Restoration: 'spell_nature_healingtouch',
  Arcane: 'spell_holy_magicalsentry',
  Fire: 'spell_fire_firebolt02',
  Frost: 'spell_frost_frostbolt02',
  Affliction: 'spell_shadow_deathcoil',
  Demonology: 'spell_shadow_metamorphosis',
  Destruction: 'spell_shadow_rainoffire',
  Balance: 'spell_nature_starfall',
  'Feral Combat': 'ability_racial_bearform',
}

export function SpecBand({ char, preset }: { char: Character; preset: Preset | null }) {
  const stats: [string, number | undefined, string][] = [
    ['Health', char.stats.health, 'hp'],
    [powerLabel(char.classId), char.stats.power, 'mp'],
    ...(PRIMARY[char.classId] ?? ['strength', 'stamina']).map((k): [string, number | undefined, string] => [
      LABEL[k],
      char.stats[k],
      k,
    ]),
  ]
  return (
    <section className="band band-royal spec-band">
      <div
        className="spec-chip"
        style={{ '--cls': classColor(char.classId) } as React.CSSProperties}
        data-tip-text={preset ? `Stat weights: ${preset.className} – ${preset.spec}` : 'No talents spent yet'}
      >
        <WIcon icon={SPEC_ICON[char.spec ?? ''] ?? 'inv_misc_questionmark'} />
        <b>{char.spec ?? 'No spec'}</b>
        {char.specs.length ? <span className="spec-pts">({char.specs.map((s) => s.points).join('/')})</span> : null}
      </div>
      <dl className="big-stats">
        {stats.map(([label, v, k]) => (
          <div key={label} className={`bs bs-${k}`}>
            <dd>{fmt(v)}</dd>
            <dt>{label}</dt>
          </div>
        ))}
      </dl>
    </section>
  )
}

const PROF_ICON: Record<string, string> = {
  Alchemy: 'trade_alchemy',
  Blacksmithing: 'trade_blacksmithing',
  Enchanting: 'trade_engraving',
  Engineering: 'trade_engineering',
  Leatherworking: 'trade_leatherworking',
  Tailoring: 'trade_tailoring',
  Herbalism: 'spell_nature_naturetouchgrow',
  Mining: 'trade_mining',
  Skinning: 'inv_misc_pelt_wolf_01',
  Cooking: 'inv_misc_food_15',
  'First Aid': 'spell_holy_sealofsacrifice',
  Fishing: 'trade_fishing',
}

function go(tab: Tab) {
  useApp.getState().set({ tab })
  window.scrollTo({ top: 0, behavior: 'smooth' })
}

/** Professions with a skill bar and the tools that matter for each. */
export function ProfessionStrip({ char }: { char: Character }) {
  if (!char.professions.length) return null
  return (
    <section className="prof-strip" aria-label="Professions">
      {char.professions.map((p) => {
        const known = PROFESSIONS.find((x) => x.name === p.name)
        const pct = p.max ? Math.min(100, (p.skill / p.max) * 100) : 0
        const actions: [string, string, () => void][] = []
        if (known && p.skill < 300)
          actions.push([
            'Cost to 300',
            'Leveling → Estimator: the cheapest way from your skill to 300',
            () => {
              const app = useApp.getState()
              app.setForm({ prof: known.id, from: Math.max(1, Math.min(299, p.skill)), to: 300 })
              app.set({ tab: 'estimator' })
              void calculate(false)
              window.scrollTo({ top: 0, behavior: 'smooth' })
            },
          ])
        if (known)
          actions.push([
            'What sells',
            'Market → Sell-through: products ranked by profit per day',
            () => {
              useApp.getState().setForm({ prof: known.id })
              go('sellers')
            },
          ])
        if (known?.id === ALCHEMY) {
          actions.push(['Potions', 'Alchemy → Potions: plan a batch', () => go('alchemy')])
          actions.push(['Transmutes', 'Alchemy → Transmutes: profit per cast', () => go('transmute')])
        }
        return (
          <article key={p.name} className="prof-card">
            <div className="prof-head">
              <WIcon icon={PROF_ICON[p.name] ?? 'inv_misc_questionmark'} />
              <b>{p.name}</b>
              <span className="prof-skill">
                {p.skill}
                <span className="muted">/{p.max}</span>
              </span>
            </div>
            <div className="prof-bar" role="meter" aria-valuenow={p.skill} aria-valuemax={p.max}>
              <span style={{ width: `${pct}%` }} />
            </div>
            {actions.length ? (
              <div className="prof-actions">
                {actions.map(([label, tip, fn]) => (
                  <button key={label} type="button" className="ghost-btn" data-tip-text={tip} onClick={fn}>
                    {label} →
                  </button>
                ))}
              </div>
            ) : (
              <p className="small muted prof-none">No planner for this profession yet</p>
            )}
          </article>
        )
      })}
    </section>
  )
}
