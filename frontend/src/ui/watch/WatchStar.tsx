// ★ toggle: follow / unfollow an item on the watchlist (item drawer, item rows).
import { houseLabel, multiHouse, pickedHouse, primaryKey } from '../../domain/houses'
import { itemName, itemQuality } from '../../domain/names'
import { store } from '../../domain/store'
import { useWatch, wkOf } from '../../state/watch'
import type { ItemsLike } from '../../api/types'

/** Lowest buyout in the newest summary the page holds (the watchlist's, else the one other tabs loaded). */
function priceNow(id: number): number | null {
  const it = (useWatch.getState().summary ?? store.prices)?.items[id]
  return it?.quantity ? it.price : null
}

/** The picked auction house as a watch item's `ah` (undefined = primary). */
export const watchAh = (): string | undefined => {
  const k = pickedHouse().key
  return k && k !== primaryKey() ? k : undefined
}

/** Follow an item on the picked auction house. */
export function addToWatch(
  id: number,
  cat?: ItemsLike,
  known: { name?: string; quality?: number | null; icon?: string | null } = {},
) {
  const info = store.infos.get(id)
  const c = cat ?? { items: {} }
  useWatch.getState().add({
    id,
    ah: watchAh(),
    name: known.name ?? itemName(c, id),
    quality: known.quality ?? itemQuality(c, id),
    icon: known.icon ?? info?.icon ?? null,
    addedPrice: priceNow(id),
  })
}

export function WatchStar({ id, cat, label = false }: { id: number; cat?: ItemsLike; label?: boolean }) {
  const key = wkOf(id, watchAh())
  const on = useWatch((s) => s.items.some((x) => wkOf(x.id, x.ah) === key))
  const where = multiHouse() ? ` at ${houseLabel(pickedHouse())}` : ''
  const tip = on ? `On your watchlist${where} – click to stop following` : `Follow this price${where} on the Watchlist`
  return (
    <button
      type="button"
      className={`watch-star${on ? ' on' : ''}${label ? ' labelled' : ''}`}
      aria-pressed={on}
      aria-label={tip}
      data-tip-text={tip}
      onClick={(e) => {
        e.stopPropagation()
        if (on) useWatch.getState().remove(key)
        else addToWatch(id, cat)
      }}
    >
      {on ? '★' : '☆'}
      {label ? <span>{on ? ' Watching' : ' Watch'}</span> : null}
    </button>
  )
}
