import { describe, expect, it } from 'vitest'
import { deviations, parseLive, parseMoney, splitLine } from './ahPaste'

describe('live AH paste', () => {
  it('money in copper, coins and decimals', () => {
    expect(parseMoney('12345')).toBe(12345)
    expect(parseMoney('1,234,567')).toBe(1234567)
    expect(parseMoney('1g 2s 3c')).toBe(10203)
    expect(parseMoney('12g34s')).toBe(123400)
    expect(parseMoney('75s')).toBe(7500)
    expect(parseMoney('1.5g')).toBe(15000)
    expect(parseMoney('Strange Dust')).toBeNull()
    expect(parseMoney('')).toBeNull()
  })

  it('CSV with quotes', () => {
    expect(splitLine('"Dust, Strange","1,500",3', ',')).toEqual(['Dust, Strange', '1,500', '3'])
  })

  it('header CSV: columns by name, duplicates merged (lowest price, summed quantity)', () => {
    const p = parseLive(
      '"Name","Item Level","Min Price","Available"\n"Strange Dust",1,1500,200\n"Strange Dust",1,1400,40\n"[Lesser Magic Essence]",1,2g 50s,3\njunk line',
    )
    expect(p.rows.get('strange dust')).toEqual({ name: 'Strange Dust', price: 1400, qty: 240 })
    expect(p.rows.get('lesser magic essence')).toEqual({ name: 'Lesser Magic Essence', price: 25000, qty: 3 })
    expect(p.bad).toEqual(['junk line'])
  })

  it('tab separated without a header', () => {
    const p = parseLive('Strange Dust\t1500\t240\nCopper Rod\t1g 2s')
    expect(p.rows.get('strange dust')).toEqual({ name: 'Strange Dust', price: 1500, qty: 240 })
    expect(p.rows.get('copper rod')).toEqual({ name: 'Copper Rod', price: 10200, qty: null })
  })

  it('deviations against the planner', () => {
    const p = parseLive('Name,Price,Available\nStrange Dust,1650,2\nLesser Magic Essence,1800,10')
    const r = deviations(
      [
        { id: 1, name: 'Strange Dust', qty: 4, total: 6000 },
        { id: 2, name: 'Lesser Magic Essence', qty: 2, total: 4000 },
        { id: 3, name: 'Formula: Enchant Gloves - Agility', qty: 1, total: 50000 },
      ],
      p,
    )
    const [dust, ess] = r.lines
    expect(dust.vs).toBeCloseTo(0.1)
    expect(dust.short).toBe(true)
    expect(ess.vs).toBeCloseTo(-0.1)
    expect(ess.short).toBe(false)
    expect(r.planned).toBe(10000)
    expect(r.live).toBe(1650 * 4 + 1800 * 2)
    expect(r.missing.map((m) => m.id)).toEqual([3])
  })
})
