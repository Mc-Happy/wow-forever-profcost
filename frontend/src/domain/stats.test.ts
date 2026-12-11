// Chart scale: rare spikes stay off it, real moves and the current price stay on it.
import { describe, expect, it } from 'vitest'
import { scaleRange } from './stats'

const flat = (n: number, v = 600000) => Array.from({ length: n }, (_, i) => v + (i % 5) * 2000)

describe('scaleRange', () => {
  it('cuts a lone mispriced listing off the scale', () => {
    const r = scaleRange([...flat(200), 9990000])
    expect(r?.above).toBe(1)
    expect(r?.hi).toBeLessThan(800000)
    expect(r?.lo).toBe(600000)
  })

  it('cuts a lone near-free listing below', () => {
    const r = scaleRange([1, ...flat(200)])
    expect(r).toMatchObject({ below: 1, above: 0 })
    expect(r?.lo).toBeGreaterThan(400000)
  })

  it('keeps a real move (more than a few points) on the scale', () => {
    const r = scaleRange([...flat(180), ...flat(20, 1200000)])
    expect(r).toMatchObject({ hi: 1208000, above: 0 })
  })

  it('always keeps the given values, e.g. the current price', () => {
    const r = scaleRange([...flat(200), 9990000], [9990000])
    expect(r).toMatchObject({ hi: 9990000, above: 0 })
  })

  it('leaves short series and empty input alone', () => {
    expect(scaleRange([1, 2, 1000])).toEqual({ lo: 1, hi: 1000, above: 0, below: 0 })
    expect(scaleRange([])).toBeNull()
  })

  it('works for series below zero (profit)', () => {
    const r = scaleRange([...flat(200, -50000), -9000000])
    expect(r?.below).toBe(1)
    expect(r?.lo).toBeGreaterThan(-200000)
  })
})
