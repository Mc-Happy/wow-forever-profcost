// Shared bits of the Party hub: member weights (as the Enchants tab saved them), the role badge, the small avatar,
// and the hook that loads every member once the hub is opened.
import { useEffect } from 'react'
import { findPreset, fullWeights, PRESETS, presetKey, type Weights } from '../../domain/buildWeights'
import type { Character } from '../../domain/character'
import { ROLE_LABEL, type Role } from '../../domain/party'
import { partyChars, useParty } from '../../state/party'
import { ls } from '../../state/storage'
import { classColor, classIcon, LARGE_ICON } from '../character/classes'

/** The weights the Enchants tab uses for this character: saved preset + edits, else the class/spec preset. */
export function savedWeights(c: Character): Weights {
  const saved = ls.json<{ preset?: string; weights?: Partial<Weights> } | null>(
    `profcost.enchantWeights.${c.slug}`,
    null,
  )
  const preset =
    (saved?.preset ? PRESETS.find((p) => presetKey(p) === saved.preset) : null) ?? findPreset(c.className, c.spec)
  return fullWeights({ ...(preset?.weights ?? {}), ...(saved?.weights ?? {}) })
}

const ROLE_ICON: Record<Role, string> = { tank: '⛨', healer: '✚', dps: '⚔' }

export function RoleBadge({ role }: { role: Role }) {
  return (
    <span className={`role-badge role-${role}`}>
      <span aria-hidden="true">{ROLE_ICON[role]}</span> {ROLE_LABEL[role]}
    </span>
  )
}

export function MemberAvatar({ c, size = 40 }: { c: Character; size?: number }) {
  return (
    <span
      className="member-avatar"
      style={{ '--cls': classColor(c.classId), width: size, height: size } as React.CSSProperties}
    >
      <img src={c.avatarUrl ?? LARGE_ICON(classIcon(c.className))} alt="" loading="lazy" />
    </span>
  )
}

/** Member name with avatar, class-coloured. */
export function MemberName({ c, avatar = true }: { c: Character; avatar?: boolean }) {
  return (
    <span className="member-name">
      {avatar ? <MemberAvatar c={c} size={22} /> : null}
      <span style={{ color: classColor(c.classId) }}>{c.name}</span>
    </span>
  )
}

/** Loaded members (loads missing ones on first use) and the store's flags. */
export function usePartyChars() {
  const s = useParty()
  useEffect(() => {
    void useParty.getState().loadAll()
  }, [s.members])
  return { ...s, list: partyChars(s) }
}

/** "· by Selene" tag on an enchant a party member can make (no tip). */
export function ByParty({ who }: { who: string }) {
  return (
    <span className="by-party" data-tip-text={`${who} can make this (party crafter): no tip`}>
      {' '}
      · by {who.split(' ')[0]}
    </span>
  )
}
