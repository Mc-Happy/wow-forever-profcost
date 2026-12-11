// Web Push (live backend only): subscribe this browser with the backend's VAPID key and keep the backend's copy of the
// watchlist and settings in sync, so `profcost serve` can notify while the page is closed.
import { resolveRule } from '../domain/watch'
import { source } from '../state/source'
import { useWatch } from '../state/watch'
import { ensureServiceWorker, requestNotify } from './notify'

export const pushSupported = () =>
  typeof window !== 'undefined' &&
  !source().isStatic &&
  'serviceWorker' in navigator &&
  'PushManager' in window &&
  window.isSecureContext

export interface PushKey {
  publicKey: string | null
  enabled: boolean
  subscribers?: number
}

async function post<T>(url: string, body: unknown): Promise<T> {
  const r = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  const d = (await r.json().catch(() => null)) as (T & { error?: string }) | null
  if (!r.ok) throw new Error(d?.error || `HTTP ${r.status}`)
  return d as T
}

const b64url = (s: string) => {
  const pad = '='.repeat((4 - (s.length % 4)) % 4)
  const raw = atob((s + pad).replace(/-/g, '+').replace(/_/g, '/'))
  return Uint8Array.from(raw, (c) => c.charCodeAt(0))
}

/** What the backend needs to judge prices like this page does (rules already resolved against the defaults). */
export function pushPayload(sub: PushSubscriptionJSON) {
  const { items, settings: s } = useWatch.getState()
  const defs = { ...s.defaults, target: null }
  return {
    subscription: sub,
    items: items.map((x) => ({
      id: x.id,
      ...(x.ah ? { ah: x.ah } : {}),
      name: x.name,
      icon: x.icon,
      rule: resolveRule(x.rule, defs),
    })),
    settings: {
      cooldownH: s.cooldownH,
      minQty: s.minQty,
      quietStart: s.quietStart,
      quietEnd: s.quietEnd,
      utcOffsetMin: -new Date().getTimezoneOffset(),
      basisUnits: Math.max(1, Math.round(s.basisUnits)),
      silent: s.silent,
      requireInteraction: s.requireInteraction,
    },
  }
}

const setPush = (patch: Partial<{ endpoint: string | null; error: string | null }>) =>
  useWatch.getState().set({ push: { ...useWatch.getState().push, ...patch } })

export const pushKey = () => source().getJSON<PushKey>('/push/key')

async function currentSub(): Promise<PushSubscription | null> {
  const reg = await ensureServiceWorker()
  return reg ? reg.pushManager.getSubscription() : null
}

export async function enablePush(): Promise<void> {
  setPush({ error: null })
  try {
    if (!pushSupported()) throw new Error('this browser or page cannot receive Web Push (needs https or localhost)')
    if (!(await requestNotify())) throw new Error('notifications are blocked for this site in the browser settings')
    const key = await pushKey()
    if (!key.enabled || !key.publicKey) throw new Error('Web Push is turned off on the backend (pushEnabled)')
    const reg = await ensureServiceWorker()
    if (!reg) throw new Error('the service worker could not be registered')
    const appKey = b64url(key.publicKey)
    let sub = await reg.pushManager.getSubscription()
    // subscribed with another key (the backend's vapid.json was replaced): start over
    const same = (a: ArrayBuffer | null) => !!a && new Uint8Array(a).every((b, i) => b === appKey[i])
    if (sub && !same(sub.options.applicationServerKey)) {
      await sub.unsubscribe()
      sub = null
    }
    sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: appKey })
    await post('/push/subscribe', pushPayload(sub.toJSON()))
    setPush({ endpoint: sub.endpoint })
  } catch (e) {
    setPush({ error: e instanceof Error ? e.message : String(e) })
  }
}

export async function disablePush(): Promise<void> {
  const endpoint = useWatch.getState().push.endpoint
  setPush({ endpoint: null, error: null })
  try {
    const sub = await currentSub()
    await sub?.unsubscribe()
    if (endpoint) await post('/push/unsubscribe', { endpoint })
  } catch (e) {
    setPush({ error: e instanceof Error ? e.message : String(e) })
  }
}

export async function testPush(): Promise<void> {
  const endpoint = useWatch.getState().push.endpoint
  if (!endpoint) return
  try {
    setPush({ error: null })
    await post('/push/test', { endpoint })
  } catch (e) {
    setPush({ error: e instanceof Error ? e.message : String(e) })
  }
}

/** Send the current watchlist to the backend (no-op when this browser is not subscribed). */
export async function syncPush(): Promise<void> {
  if (!useWatch.getState().push.endpoint || source().isStatic) return
  try {
    const sub = await currentSub()
    if (!sub) {
      setPush({ endpoint: null, error: 'the browser dropped the push subscription – enable it again' })
      return
    }
    await post('/push/subscribe', pushPayload(sub.toJSON()))
    if (sub.endpoint !== useWatch.getState().push.endpoint) setPush({ endpoint: sub.endpoint })
  } catch (e) {
    setPush({ error: e instanceof Error ? e.message : String(e) })
  }
}

let syncTimer: ReturnType<typeof setTimeout> | null = null
export function syncPushSoon() {
  if (!useWatch.getState().push.endpoint) return
  if (syncTimer) clearTimeout(syncTimer)
  syncTimer = setTimeout(() => void syncPush(), 1500)
}
