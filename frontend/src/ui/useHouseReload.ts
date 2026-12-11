// Reload a tab's data when the auction house (or "buy at all my houses") changes – only if the tab has loaded before.
import { useEffect, useRef } from 'react'
import { useApp } from '../state/app'

export function useHouseReload(reload: () => unknown, loaded: boolean) {
  const v = useApp((s) => s.houseVersion)
  const seen = useRef(v)
  const fn = useRef(reload)
  const has = useRef(loaded)
  useEffect(() => {
    fn.current = reload
    has.current = loaded
  })
  useEffect(() => {
    if (v === seen.current) return
    seen.current = v
    if (has.current) void fn.current()
  }, [v])
}
