import { describe, expect, it } from 'vitest'
import { GLOSSARY } from './glossary'
import { GA } from './glossaryArt'

describe('glossary illustrations', () => {
  it('every glossary entry has one (the help drawer shows an empty frame otherwise)', () => {
    expect(Object.keys(GLOSSARY).filter((k) => !GA[k])).toEqual([])
    expect(Object.keys(GA).filter((k) => !GLOSSARY[k])).toEqual([])
  })

  it('no tag repeats an attribute (HTML keeps the first, so a second class/style – the animation – is lost)', () => {
    const dups: string[] = []
    for (const [k, svg] of Object.entries(GA))
      for (const tag of svg.match(/<[a-z][^>]*>/g) ?? []) {
        const names = [...tag.matchAll(/ ([a-zA-Z-]+)=/g)].map((m) => m[1])
        if (new Set(names).size !== names.length) dups.push(`${k}: ${tag.slice(0, 80)}`)
      }
    expect(dups).toEqual([])
  })

  it('merges helper-composed attributes into one', () => {
    // spend: coins moved in by move() – the class must carry both coin and a-move, the style the offset
    const coinTag = GA.spend.match(/<g class="[^"]*"[^>]*>/)![0]
    expect(coinTag).toMatch(/class="coin a-move"/)
    expect(coinTag).toMatch(/--dx:/)
  })
})
