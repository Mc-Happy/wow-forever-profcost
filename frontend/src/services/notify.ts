// System notifications: through the service worker when there is one (required on Android, and lets a click focus
// the page), else the plain Notification API. The service worker also receives Web Push (public/sw.js).
import { useWatch } from '../state/watch'

let swReg: Promise<ServiceWorkerRegistration | null> | null = null

/** Register ./sw.js once (relative, so it works under the GitHub Pages sub-path); null when unsupported. */
export function ensureServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  swReg ??= (
    'serviceWorker' in navigator
      ? navigator.serviceWorker.register('./sw.js').then(
          () => navigator.serviceWorker.ready,
          (e) => {
            console.warn('service worker unavailable', e)
            return null
          },
        )
      : Promise.resolve(null)
  ).catch(() => null)
  return swReg
}

export const notifySupported = () => typeof window !== 'undefined' && 'Notification' in window
export const notifyPermission = (): NotificationPermission | 'unsupported' =>
  notifySupported() ? Notification.permission : 'unsupported'

/** Ask for permission (only call from a click: browsers ignore or penalize prompts without one). */
export async function requestNotify(): Promise<boolean> {
  if (!notifySupported()) return false
  if (Notification.permission === 'granted') return true
  if (Notification.permission === 'denied') return false
  return (await Notification.requestPermission()) === 'granted'
}

export const largeIcon = (icon: string | null | undefined) =>
  icon ? `https://wow.zamimg.com/images/wow/icons/large/${encodeURIComponent(icon)}.jpg` : './favicon.svg'

/** Page address that opens the watchlist (and the item's row). */
export function watchUrl(id?: number, ah?: string) {
  const u = new URL(location.href)
  u.hash = `tab=watch${id ? `&item=${id}` : ''}${id && ah ? `&ah=${encodeURIComponent(ah)}` : ''}`
  return u.toString()
}

export async function showNotification(
  title: string,
  body: string,
  opts: { id?: number; icon?: string | null; ah?: string } = {},
): Promise<boolean> {
  if (notifyPermission() !== 'granted') return false
  const s = useWatch.getState().settings
  const options: NotificationOptions = {
    body,
    tag: opts.id ? `watch-${opts.id}${opts.ah ? `@${opts.ah}` : ''}` : 'watch',
    icon: largeIcon(opts.icon),
    silent: s.silent,
    requireInteraction: s.requireInteraction,
    data: { url: watchUrl(opts.id, opts.ah) },
  }
  try {
    const reg = await ensureServiceWorker()
    if (reg) {
      await reg.showNotification(title, options)
      return true
    }
    const n = new Notification(title, options)
    n.onclick = () => {
      window.focus()
      location.hash = new URL(watchUrl(opts.id)).hash
      n.close()
    }
    return true
  } catch (e) {
    console.warn('notification failed', e)
    return false
  }
}
