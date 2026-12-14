// Unlisted characters on the static site - the browser half of backend/crates/app/src/unlisted.rs (scheme v1).
// The file name and the AES-256-GCM key are derived from the character's name, so the site cannot list its
// characters and holds no name in readable form; typing the exact name derives both here (WebCrypto).

const SALT = new TextEncoder().encode('profcost/unlisted-character/v1')
const ITERATIONS = 600_000

export interface SealedFile {
  v: 1
  nonce: string
  data: string
}

const enc = new TextEncoder()
const b64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0))
const hex = (b: ArrayBuffer) => [...new Uint8Array(b).slice(0, 16)].map((x) => x.toString(16).padStart(2, '0')).join('')

async function hmac(key: ArrayBuffer, msg: string): Promise<ArrayBuffer> {
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return crypto.subtle.sign('HMAC', k, enc.encode(msg))
}

export interface Derived {
  id: string
  key: CryptoKey
}

const memo = new Map<string, Promise<Derived>>()

/** File id and decryption key for a character slug (`first-surname`, lower case); about half a second, memoised. */
export function derive(slug: string): Promise<Derived> {
  let p = memo.get(slug)
  if (!p) {
    p = (async () => {
      const pw = await crypto.subtle.importKey('raw', enc.encode(slug), 'PBKDF2', false, ['deriveBits'])
      const master = await crypto.subtle.deriveBits(
        { name: 'PBKDF2', hash: 'SHA-256', salt: SALT, iterations: ITERATIONS },
        pw,
        256,
      )
      const id = hex(await hmac(master, 'file-id'))
      const key = await crypto.subtle.importKey('raw', await hmac(master, 'aes-key'), 'AES-GCM', false, ['decrypt'])
      return { id, key }
    })()
    memo.set(slug, p)
  }
  return p
}

/** Decrypt a `bnet/c/{id}.json` file into the character bundle's JSON text. */
export async function open(d: Derived, file: SealedFile): Promise<string> {
  if (file.v !== 1) throw new Error(`unknown unlisted file version ${String(file.v)}`)
  const plain = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: b64(file.nonce), additionalData: enc.encode(d.id) },
    d.key,
    b64(file.data),
  )
  return new TextDecoder().decode(plain)
}
