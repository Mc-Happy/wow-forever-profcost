// Party members' change logs (domain/history.ts), loaded next to the party and reloaded when members reload.
import { create } from 'zustand'
import { HttpError, pool } from '../api/source'
import type { HistLog } from '../domain/history'
import { source } from './source'

interface HistoryState {
  /** slug → log; null = none yet (character not configured for history, or no build has recorded it) */
  logs: Map<string, HistLog | null>
  load: (slugs: string[], refresh?: boolean) => Promise<void>
}

export const useHistory = create<HistoryState>((set, get) => ({
  logs: new Map(),
  load: async (slugs, refresh = false) => {
    const todo = slugs.filter((s) => refresh || !get().logs.has(s))
    await pool(todo, 2, async (slug) => {
      let log: HistLog | null = null
      try {
        log = await source().getJSON<HistLog>(`/bnet/history/${encodeURIComponent(slug)}`)
      } catch (e) {
        if (!(e instanceof HttpError) || e.status !== 404) console.warn('history', e)
      }
      set({ logs: new Map(get().logs).set(slug, log?.entries?.length ? log : null) })
    })
  },
}))
