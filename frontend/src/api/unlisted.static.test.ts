import { describe, expect, it } from 'vitest'
import { HttpError, StaticSource, UNLISTED_MISS } from './source'
import type { Manifest } from './types'
import { derive } from './unlisted'

const enc = new TextEncoder()
const b64 = (b: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(b)))

/** What the static build writes for a character (backend unlisted.rs), re-derived here with an encrypt-capable key. */
async function sealFor(slug: string, bundle: unknown) {
  const pw = await crypto.subtle.importKey('raw', enc.encode(slug), 'PBKDF2', false, ['deriveBits'])
  const master = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: enc.encode('profcost/unlisted-character/v1'), iterations: 600_000 },
    pw,
    256,
  )
  const mk = await crypto.subtle.importKey('raw', master, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const raw = await crypto.subtle.sign('HMAC', mk, enc.encode('aes-key'))
  const key = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt'])
  const { id } = await derive(slug)
  const nonce = crypto.getRandomValues(new Uint8Array(12))
  const data = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: nonce, additionalData: enc.encode(id) },
    key,
    enc.encode(JSON.stringify(bundle)),
  )
  return { id, file: JSON.stringify({ v: 1, nonce: b64(nonce), data: b64(data) }) }
}

const manifest: Manifest = { builtAt: 'x', nowTs: null, now: [], series: [], item: [], spell: [], guide: [], tip: [] }

describe('static site: unlisted characters', () => {
  it('opens a character by its exact name and serves its sealed gear infos and tooltips', async () => {
    const bundle = {
      slug: 'mirelle-hartwood',
      _extras: { item: { '777': { id: 777, icon: 'inv_sword_01' } }, tip: { 'item:777': { text: 'Sword' } } },
    }
    const { id, file } = await sealFor('mirelle-hartwood', bundle)
    const files: Record<string, string> = { 'manifest.json': JSON.stringify(manifest), [`bnet/c/${id}.json`]: file }
    const src = new StaticSource('x', async (rel) => files[rel] ?? null)

    // gear is not on the open site until the character is opened
    await expect(src.getJSON('/wh/item/777')).rejects.toBeInstanceOf(HttpError)
    const char = await src.getJSON<Record<string, unknown>>('/bnet/character/Mirelle%20Hartwood')
    expect(char).toEqual({ slug: 'mirelle-hartwood' }) // _extras stripped
    expect(await src.getJSON('/wh/item/777')).toEqual({ id: 777, icon: 'inv_sword_01' })
    expect(await src.getJSON('/wh/tip/item/777')).toEqual({ text: 'Sword' })
  })

  it('any other name gets the unlisted message, never a list', async () => {
    const src = new StaticSource('x', async (rel) => (rel === 'manifest.json' ? JSON.stringify(manifest) : null))
    await expect(src.getJSON('/bnet/character/selene-brightoak')).rejects.toThrow(UNLISTED_MISS)
  })
})
