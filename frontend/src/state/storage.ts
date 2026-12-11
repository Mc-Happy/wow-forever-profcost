// localStorage access with the original keys (`profcost.*`), so existing users keep their settings.
export const ls = {
  get(key: string): string | null {
    try {
      return localStorage.getItem(key)
    } catch {
      return null
    }
  },
  set(key: string, value: string) {
    try {
      localStorage.setItem(key, value)
    } catch {
      /* private mode / quota */
    }
  },
  remove(key: string) {
    try {
      localStorage.removeItem(key)
    } catch {
      /* ignore */
    }
  },
  json<T>(key: string, fallback: T): T {
    try {
      const v = JSON.parse(ls.get(key) ?? 'null')
      return (v ?? fallback) as T
    } catch {
      return fallback
    }
  },
}
