// Quest icons: real item icons (Wowhead, via the browser-side icon cache) for collect objectives and quest items, and
// fixed game icons for the other kinds of objective (kill, use an object, talk / deliver, reputation).
import type { QuestGoal, QuestInfo, QuestItem } from '../../api/types'
import { WH_URL } from '../../domain/constants'
import { itemIcon, useIconVersion } from '../../services/whIcon'

export const TYPE_ICON = {
  kill: 'ability_dualwield',
  obj: 'inv_misc_gear_01',
  item: 'inv_misc_bag_08',
  talk: 'inv_letter_15',
  rep: 'inv_misc_tabardpvp_01',
  start: 'inv_misc_note_01',
} as const
const TYPE_WORD: Record<QuestGoal['k'], string> = { kill: 'Kill', obj: 'Use', item: 'Collect' }
const WH_KIND: Record<QuestGoal['k'], string> = { kill: 'npc', obj: 'object', item: 'item' }

const ICON = (icon: string, large: boolean) =>
  `https://wow.zamimg.com/images/wow/icons/${large ? 'medium' : 'small'}/${encodeURIComponent(icon)}.jpg`

export function GameIcon({ icon, size = 18, tip }: { icon: string; size?: number; tip?: string }) {
  return (
    <img
      className="wicon pq-icon"
      src={ICON(icon, size > 18)}
      alt=""
      loading="lazy"
      width={size}
      height={size}
      {...(tip ? { 'data-tip-text': tip } : {})}
    />
  )
}

/** An item's own icon (fetched once from Wowhead), the bag icon until it arrives. */
export function ItemIcon({ id, size = 18, tip }: { id: number; size?: number; tip?: string }) {
  useIconVersion()
  return <GameIcon icon={itemIcon(id) ?? TYPE_ICON.item} size={size} {...(tip ? { tip } : {})} />
}

/** One icon that says what a quest is about: its first collect item, else the kind of its first objective. */
export function QuestIcon({ q, size = 20 }: { q: QuestInfo | undefined; size?: number }) {
  const item = q?.goals?.find((g) => g.k === 'item')
  if (item) return <ItemIcon id={item.id} size={size} tip={`Collect ${item.name}`} />
  const g = q?.goals?.[0]
  if (g) return <GameIcon icon={TYPE_ICON[g.k]} size={size} tip={`${TYPE_WORD[g.k]} ${g.name}`} />
  if (q?.srcItem) return <ItemIcon id={q.srcItem.id} size={size} tip={`Use ${q.srcItem.name}`} />
  return <GameIcon icon={TYPE_ICON.talk} size={size} tip="Talk to someone / deliver something" />
}

/** Objectives as an icon list linking to Wowhead (items / NPCs / objects get its tooltips). */
export function GoalList({ goals }: { goals: QuestGoal[] }) {
  return (
    <ul className="pq-goals">
      {goals.map((g) => (
        <li key={`${g.k}${g.id}`}>
          {g.k === 'item' ? <ItemIcon id={g.id} size={24} /> : <GameIcon icon={TYPE_ICON[g.k]} size={24} />}
          <span className="pq-goal-kind">{TYPE_WORD[g.k]}</span>
          <a href={`${WH_URL}/${WH_KIND[g.k]}=${g.id}`} target="_blank" rel="noreferrer">
            {g.name}
          </a>
        </li>
      ))}
    </ul>
  )
}

/** An item with its icon, linking to Wowhead. */
export function ItemChip({ item, label }: { item: QuestItem; label: string }) {
  return (
    <span className="pq-item">
      <ItemIcon id={item.id} size={24} />
      <span className="pq-goal-kind">{label}</span>
      <a href={`${WH_URL}/item=${item.id}`} target="_blank" rel="noreferrer">
        {item.name}
      </a>
    </span>
  )
}
