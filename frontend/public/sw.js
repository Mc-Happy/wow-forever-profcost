// Watchlist service worker: shows Web Push messages from the backend and focuses (or opens) the page on a click.
// No caching or offline logic on purpose.
self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()))

self.addEventListener('push', (e) => {
  let d = {}
  try {
    d = e.data ? e.data.json() : {}
  } catch {
    d = { title: 'Price alert', body: e.data ? e.data.text() : '' }
  }
  const scope = self.registration.scope
  const ah = d.id && d.ah ? `&ah=${encodeURIComponent(d.ah)}` : ''
  const url = new URL(`#tab=watch${d.id ? `&item=${d.id}` : ''}${ah}`, scope).toString()
  const icon = d.icon ? `https://wow.zamimg.com/images/wow/icons/large/${encodeURIComponent(d.icon)}.jpg` : 'favicon.svg'
  e.waitUntil(
    self.registration.showNotification(d.title || 'Price alert', {
      body: d.body || '',
      tag: d.id ? `watch-${d.id}${d.ah ? `@${d.ah}` : ''}` : 'watch',
      icon,
      silent: !!d.silent,
      requireInteraction: !!d.requireInteraction,
      data: { url },
    }),
  )
})

self.addEventListener('notificationclick', (e) => {
  e.notification.close()
  const url = (e.notification.data && e.notification.data.url) || self.registration.scope
  e.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      for (const c of list) {
        if (c.url.startsWith(self.registration.scope) && 'focus' in c) {
          c.postMessage({ type: 'watch-open', url })
          return c.focus()
        }
      }
      return self.clients.openWindow(url)
    }),
  )
})
