import type { ItemsLike } from '../api/types'
import { PROFESSIONS } from './constants'
import { store } from './store'

export function itemName(cat: ItemsLike, id: number): string {
  return cat.items?.[id]?.name ?? store.infos.get(id)?.name ?? `Item #${id}`
}
export function itemQuality(cat: ItemsLike, id: number): number {
  return cat.items?.[id]?.quality ?? store.infos.get(id)?.quality ?? 1
}
export const profName = (id: number): string => PROFESSIONS.find((p) => p.id === id)?.name ?? `#${id}`
export const fmtQty = (q: number): string => (Math.abs(q - Math.round(q)) < 1e-6 ? String(Math.round(q)) : q.toFixed(1))
