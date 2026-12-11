// Which auction house(s) a shopping line is bought at ("Buy at all my houses" mode).
import { houseOf, pickedHouse } from '../domain/houses'

export function HouseSplit({ by }: { by?: Record<string, number> | null }) {
  if (!by) return null
  const parts = Object.entries(by).filter(([, n]) => n > 0)
  // everything from the picked house: nothing to point out
  if (!parts.length || (parts.length === 1 && parts[0][0] === pickedHouse().key)) return null
  return (
    <span
      className="house-split"
      data-tip-text="Where to buy these units (cheapest listings across your auction houses)"
    >
      {parts.map(([k, n]) => (
        <span key={k} className="tag">
          {houseOf(k).name} ×{Math.round(n)}
        </span>
      ))}
    </span>
  )
}
