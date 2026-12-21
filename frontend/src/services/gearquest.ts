// Loads GearQuest Forever's generated tables straight from the addon author's GitHub repository (the visitor's browser
// fetches them; nothing is copied onto this site). The text is kept in this browser's IndexedDB: a pinned revision
// never changes, so it is fetched once; the "latest" branch is re-fetched after a day.
import {
  gqFileUrl,
  GqFormatError,
  GQ_INSTANCE_FILE,
  GQ_SHARED_FILES,
  gqClassFile,
  readGqData,
  type GqData,
} from '../domain/gearquest'

const DB = 'profcost-gearquest'
const STORE = 'files'
const LATEST_TTL_MS = 24 * 3600 * 1000

interface Cached {
  text: string
  at: number
}

let dbp: Promise<IDBDatabase | null> | null = null
function db(): Promise<IDBDatabase | null> {
  dbp ??= new Promise((resolve) => {
    try {
      if (typeof indexedDB === 'undefined') return resolve(null)
      const req = indexedDB.open(DB, 1)
      req.onupgradeneeded = () => req.result.createObjectStore(STORE)
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => resolve(null) // private mode etc.: no cache, still works
    } catch {
      resolve(null)
    }
  })
  return dbp
}

async function idbGet(key: string): Promise<Cached | null> {
  const d = await db()
  if (!d) return null
  return new Promise((resolve) => {
    try {
      const req = d.transaction(STORE).objectStore(STORE).get(key)
      req.onsuccess = () => resolve((req.result as Cached | undefined) ?? null)
      req.onerror = () => resolve(null)
    } catch {
      resolve(null)
    }
  })
}

async function idbPut(key: string, v: Cached): Promise<void> {
  const d = await db()
  if (!d) return
  await new Promise<void>((resolve) => {
    try {
      const tx = d.transaction(STORE, 'readwrite')
      tx.objectStore(STORE).put(v, key)
      tx.oncomplete = () => resolve()
      tx.onerror = () => resolve()
    } catch {
      resolve()
    }
  })
}

/** Drop cached files of other revisions (a new pinned revision, or switching back from latest). */
export async function pruneGqCache(keepRefs: string[]): Promise<void> {
  const d = await db()
  if (!d) return
  await new Promise<void>((resolve) => {
    try {
      const tx = d.transaction(STORE, 'readwrite')
      const st = tx.objectStore(STORE)
      const req = st.getAllKeys()
      req.onsuccess = () => {
        for (const k of req.result) if (!keepRefs.some((r) => String(k).startsWith(`${r}/`))) st.delete(k)
      }
      tx.oncomplete = () => resolve()
      tx.onerror = () => resolve()
    } catch {
      resolve()
    }
  })
}

/** One file's text: from this browser's cache, else from GitHub. A missing file is a format change. */
async function file(ref: string, name: string, pinned: boolean): Promise<string> {
  const key = `${ref}/${name}`
  const hit = await idbGet(key)
  if (hit && (pinned || Date.now() - hit.at < LATEST_TTL_MS)) return hit.text
  let r: Response
  try {
    r = await fetch(gqFileUrl(ref, name), { cache: 'no-cache' })
  } catch {
    if (hit) return hit.text // offline: an older copy is better than nothing
    throw new Error('Could not reach GitHub to load the GearQuest data')
  }
  if (r.status === 404) throw new GqFormatError(`${name} is no longer in the addon's repository`)
  if (!r.ok) {
    if (hit) return hit.text
    throw new Error(`GitHub answered ${r.status} for ${name}`)
  }
  const text = await r.text()
  void idbPut(key, { text, at: Date.now() })
  return text
}

/** Parsed data of one class at a revision (one load per class / revision / level range per page). */
const loaded = new Map<string, Promise<GqData>>()

export function loadGqClass(className: string, ref: string, pinned: boolean, early: boolean): Promise<GqData> {
  const k = `${ref}|${className}|${early}`
  let p = loaded.get(k)
  if (!p) {
    p = (async () => {
      const names = [
        gqClassFile(className),
        ...(early ? [gqClassFile(className, true)] : []),
        ...GQ_SHARED_FILES,
        GQ_INSTANCE_FILE,
      ]
      const texts = await Promise.all(
        names.map((n) =>
          file(ref, n, pinned).catch((e) => {
            // the early file is optional: some classes may not have one
            if (n === gqClassFile(className, true) && e instanceof GqFormatError) return null
            // dungeon quest rewards are a nice-to-have
            if (n === GQ_INSTANCE_FILE) return null
            throw e
          }),
        ),
      )
      const files = new Map<string, string>()
      names.forEach((n, i) => {
        if (texts[i] !== null) files.set(n, texts[i]!)
      })
      return readGqData(className, files, ref)
    })()
    p.catch(() => loaded.delete(k)) // let a retry fetch again
    loaded.set(k, p)
  }
  return p
}

/** Forget parsed data (switching revisions). */
export function resetGqClasses() {
  loaded.clear()
}
