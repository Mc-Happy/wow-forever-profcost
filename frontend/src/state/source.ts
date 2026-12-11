// The page's data source (backend or static snapshot), chosen once at startup.
import { detectSource, type DataSource } from '../api/source'
import { useApp } from './app'

let current: DataSource | null = null
export function source(): DataSource {
  current ??= detectSource((remaining) => useApp.getState().set({ rate: remaining }))
  return current
}
export function setSource(s: DataSource) {
  current = s
}
