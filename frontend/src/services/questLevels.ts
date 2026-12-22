// QuestieDB quest levels by quest name (backend `questie.rs` `quest_levels`), for the Gear tab's level hints and the
// "quest already done" filter. Loaded once per page; a missing table just leaves the hints out.
import type { DataSource } from '../api/source'

/** [id, quest level, required level, highest quest level of its chain, quests in the chain, side 0 both / 1 A / 2 H] */
export type QuestLevelRow = [number, number, number, number, number, number]

export interface QuestLevels {
  source: string
  quests: Record<string, QuestLevelRow[]>
}

let loading: Promise<QuestLevels | null> | null = null

export function loadQuestLevels(src: DataSource): Promise<QuestLevels | null> {
  loading ??= src.getJSON<QuestLevels>('/questie/levels').catch(() => {
    loading = null // retry on the next visit
    return null
  })
  return loading
}

/** The rows of a quest name a character of `faction` can take. */
export function questRows(t: QuestLevels | null, name: string, faction: 'A' | 'H'): QuestLevelRow[] | null {
  const rows = t?.quests[name]
  if (!rows) return null
  const side = faction === 'A' ? 1 : 2
  return rows.filter((r) => r[5] === 0 || r[5] === side)
}

export interface QuestRec {
  /** quest level */
  ql: number
  rl: number
  /** highest quest level on the way (prerequisites included) */
  chainQl: number
  /** quests on the way (1 = none before it) */
  steps: number
}

/**
 * The quest for the faction; when several share the name (mostly the parts of one chain, "Sweet Amber" 1–5) the
 * reward comes from the last part, so the longest chain wins.
 */
export function questRec(t: QuestLevels | null, name: string | undefined, faction: 'A' | 'H'): QuestRec | null {
  if (!name) return null
  const rows = questRows(t, name, faction)
  if (!rows?.length) return null
  const r = [...rows].sort((a, b) => b[4] - a[4] || b[3] - a[3])[0]
  return { ql: r[1], rl: r[2], chainQl: r[3], steps: r[4] }
}
