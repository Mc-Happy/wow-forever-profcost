// Hero row: the party's members as chips; a click makes that member the active character for every tool.
import { characterSlug } from '../../domain/character'
import { useCharacter } from '../../state/character'
import { useParty } from '../../state/party'
import { MemberAvatar } from './shared'

export function PartySwitch() {
  const { members, chars, activate } = useParty()
  const active = useCharacter((s) => s.char?.slug)
  const loading = useCharacter((s) => s.loading)
  if (members.length < 2) return null
  return (
    <div className="party-switch" aria-label="Party members">
      <span className="ps-label">Party</span>
      {members.map((m) => {
        const slug = characterSlug(m) as string
        const c = chars.get(slug)
        return (
          <button
            key={slug}
            type="button"
            aria-pressed={slug === active}
            disabled={loading}
            onClick={() => void activate(slug)}
          >
            {c ? <MemberAvatar c={c} size={22} /> : null}
            {m.split(' ')[0]}
          </button>
        )
      })}
    </div>
  )
}
