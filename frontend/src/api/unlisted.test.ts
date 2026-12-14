import { describe, expect, it } from 'vitest'
import { derive, open } from './unlisted'

// Shared vector with backend/crates/app/src/unlisted.rs (fictional name): the browser must derive the same file id and
// open what the static build sealed.
const VECTOR = {
  slug: 'mirelle-hartwood',
  id: '1b970ccc04a67edd76823a9caee52dd8',
  file: {
    v: 1 as const,
    nonce: 'BwcHBwcHBwcHBwcH',
    data: '5ue1ntCl7BDltLa+oKUneij3uUNgmFp0EmEQQWqGDcWOEwGdsE20xGqPKQ==',
  },
}

describe('unlisted characters', () => {
  it('derives the same file id as the static build', async () => {
    expect((await derive(VECTOR.slug)).id).toBe(VECTOR.id)
  })

  it('opens the file the static build sealed', async () => {
    expect(JSON.parse(await open(await derive(VECTOR.slug), VECTOR.file))).toEqual({ slug: 'mirelle-hartwood' })
  })

  it('another name gets another id and cannot open it', async () => {
    const other = await derive('selene-brightoak')
    expect(other.id).not.toBe(VECTOR.id)
    await expect(open(other, VECTOR.file)).rejects.toThrow()
  })
})
