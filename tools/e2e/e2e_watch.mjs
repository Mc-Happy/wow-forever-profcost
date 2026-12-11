// Watchlist e2e on a running `profcost serve` (ProxySource): add a chest by id and by name, set a target, fake a new
// AH snapshot with a lower price and check that a system notification is shown; ★ in the item drawer; settings
// survive a reload. Notifications are captured (permission granted, showNotification / Notification wrapped).
//   BASE=http://127.0.0.1:8765 node e2e_watch.mjs
import { chromium } from 'playwright'

const BASE = process.env.BASE ?? 'http://localhost:8791'
const CHEST = 8349 // Feathered Breastplate in the fixtures
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM ?? '/usr/bin/chromium', args: ['--no-sandbox'] })
const ctx = await browser.newContext({ viewport: { width: 1500, height: 1000 }, timezoneId: 'UTC', locale: 'en-US' })
await ctx.grantPermissions(['notifications'], { origin: BASE })
await ctx.addInitScript(() => {
  window.__notes = []
  const rec = (title, o) => window.__notes.push({ title, body: o?.body ?? '', tag: o?.tag ?? '' })
  const orig = ServiceWorkerRegistration.prototype.showNotification
  ServiceWorkerRegistration.prototype.showNotification = function (title, o) {
    rec(title, o)
    return orig.call(this, title, o)
  }
  const N = window.Notification
  window.Notification = class extends N {
    constructor(title, o) {
      super(title, o)
      rec(title, o)
    }
  }
  Object.defineProperty(window.Notification, 'permission', { get: () => N.permission })
  window.Notification.requestPermission = N.requestPermission.bind(N)
})
const page = await ctx.newPage()
const errors = []
page.on('pageerror', (e) => errors.push(String(e).slice(0, 200)))
page.on('console', (m) => {
  if (m.type() === 'error' && !/ERR_FAILED|502|Failed to load resource/.test(m.text())) errors.push(m.text().slice(0, 200))
})
// offline: no third-party requests; the realm summary can be rewritten to fake a new snapshot
let fake = null
const reqs = []
await page.route('**/*', async (r) => {
  const url = r.request().url()
  reqs.push(url.slice(BASE.length))
  if (!url.startsWith(BASE)) return r.abort()
  // two mispriced listings (999g, 499g) in the chest's history: the chart must keep them off its scale
  if (new URL(url).pathname === `/ah/items/${CHEST}/hourly.json` && !url.includes('local=1')) {
    const resp = await r.fetch()
    const d = await resp.json()
    const h = d.result?.hourly ?? []
    if (h.length > 30) {
      h[Math.floor(h.length / 2)].price = 9990000
      h[Math.floor(h.length / 3)].price = 4990000
    }
    return r.fulfill({ response: resp, json: d })
  }
  if (fake && new URL(url).pathname === '/ah/items.json') {
    const resp = await r.fetch()
    const d = await resp.json()
    fake(d.result)
    return r.fulfill({ response: resp, json: d })
  }
  return r.continue()
})

const ok = (cond, msg) => {
  console.log(cond ? 'ok  ' : 'FAIL', msg)
  if (!cond) process.exitCode = 1
}
const notes = () => page.evaluate(() => window.__notes)

await page.goto(`${BASE}/#tab=watch`)
await page.waitForSelector('#tab-watch .empty-state')
ok(true, 'empty watchlist shown')

// add by id
await page.fill('.watch-search input', String(CHEST))
await page.waitForSelector('.watch-hits')
await page.press('.watch-search input', 'Enter')
await page.waitForSelector(`#watch-row-${CHEST}`)
const row = await page.$eval(`#watch-row-${CHEST}`, (e) => e.innerText.replace(/\s+/g, ' '))
ok(/Feathered Breastplate/.test(row), `row by id: ${row.slice(0, 90)}`)
await page.waitForFunction((id) => document.querySelector(`#watch-row-${id} td:nth-child(2) .money`), CHEST)
const now = await page.$eval(`#watch-row-${CHEST} td:nth-child(2) .money`, (e) => Number(e.dataset.c))
ok(now === 69900, `current price 69900c (got ${now})`)

// no history collected for the chest yet: the page fetches it once from Undermine (through the backend) and tells the
// backend to keep collecting it
await page.waitForFunction((id) => document.querySelector(`#watch-row-${id} svg`), CHEST, { timeout: 15000 }).catch(() => null)
ok(reqs.includes(`/ah/items/${CHEST}/hourly.json`), 'history seeded from Undermine (non-local fetch)')
ok(!!(await page.$(`#watch-row-${CHEST} svg`)), 'sparkline drawn from the seeded history')
await page.waitForTimeout(2000)
ok(reqs.some((u) => u.startsWith('/watch/register?ids=') && u.includes(String(CHEST))), 'watchlist registered with the backend')

// add by name (profession catalogs are searched)
await page.fill('.watch-search input', 'felcloth ro')
await page.waitForFunction(() => [...document.querySelectorAll('.watch-hits button')].some((b) => /Felcloth Robe/.test(b.innerText)), null, { timeout: 60000 })
await page.click('.watch-hits button:has-text("Felcloth Robe")')
await page.waitForSelector('#watch-row-14106')
ok(true, 'row by name search: Felcloth Robe')

// notifications on
await page.click('button:has-text("⚙ Settings")')
await page.click('.watch-settings label.switch:has-text("System notifications")')
await page.waitForFunction(() => document.querySelector('.panel-head .tag.good')?.innerText.includes('Notifying'))
ok(true, 'notifications on (from this tab)')
await page.click('button:has-text("Test notification")')
await page.waitForFunction(() => window.__notes.length >= 1)
ok((await notes())[0].title === 'Watchlist test', 'test notification shown')

// target 6g 50s on the chest, then a new snapshot at 6g 10s
await page.click(`#watch-row-${CHEST} .tm-toggle`)
await page.fill('.watch-detail input.w-money', '6g 50s')
await page.waitForFunction(() => /≤ 6g 50s/.test(document.querySelector('.watch-detail')?.innerText ?? ''))
ok(true, 'target set: ≤ 6g 50s')
const note = await page.$eval('.watch-detail .viz-note', (e) => e.innerText).catch(() => '')
// (the fixture history has a few real spikes of its own on top of the two injected ones)
const nSpikes = Number(note.match(/^(\d+) spikes above/)?.[1] ?? 0)
ok(nSpikes >= 2 && /highest 999g/.test(note), `spikes noted: ${note}`)
ok((await page.$$('.watch-detail .viz path.spike')).length === nSpikes, `${nSpikes} spike markers at the top edge`)
const top = await page.$eval('.watch-detail .viz text.axis', (e) => parseFloat(e.textContent))
ok(top < 20, `axis not stretched by the spikes (top label ${top}g)`)
await page.locator('.watch-detail').screenshot({ path: '/tmp/watch-spike.png' })
fake = (res) => {
  res.snapshot = '2026-11-28T10:21:55Z'
  res.items[CHEST] = { ...res.items[CHEST], price: 61000, quantity: 3 }
}
const before = (await notes()).length
await page.click('button:has-text("Check now")')
await page.waitForFunction((n) => window.__notes.length > n, before, { timeout: 15000 }).catch(() => null)
const alert = (await notes()).slice(before)
ok(alert.length === 1, `one alert (${alert.length})`)
ok(alert[0]?.title === 'Feathered Breastplate' && alert[0]?.body === '▼ 6g 10s – at or below your target 6g 50s · 3 listed', `alert text: ${alert[0]?.title} / ${alert[0]?.body}`)
ok(alert[0]?.tag === `watch-${CHEST}`, 'tagged per item')
const status = await page.$eval(`#watch-row-${CHEST}`, (e) => e.innerText)
ok(/at target/.test(status), 'row status: at target')

// same snapshot again: no repeat
await page.click('button:has-text("Check now")')
await page.waitForTimeout(800)
ok((await notes()).length === before + 1, 'no repeat on the same snapshot')

// ★ in the item drawer reflects and toggles the watchlist
await page.click(`#watch-row-14106 a[data-item="14106"]`)
await page.waitForSelector('.watch-star.on')
ok(true, 'drawer shows ★ Watching')
await page.click('.watch-star.on')
await page.waitForSelector('#watch-row-14106', { state: 'detached' })
ok(true, '★ toggle removes the item')
await page.keyboard.press('Escape')

// settings and list survive a reload
fake = null
await page.reload()
await page.waitForSelector(`#watch-row-${CHEST}`)
const persisted = await page.evaluate(() => JSON.parse(localStorage.getItem('profcost.watch.settings')).notify)
ok(persisted === true, 'settings persisted')
ok((await page.$$('#tab-watch tbody tr[id^="watch-row-"]')).length === 1, 'list persisted (1 item)')
const added = await page.evaluate(() => JSON.parse(localStorage.getItem('profcost.watch.items'))[0].addedPrice)
ok(added === 69900, `price when added kept (${added})`)
ok(errors.length === 0, `no page errors ${errors.length ? JSON.stringify(errors) : ''}`)
await page.waitForTimeout(1500)
await page.screenshot({ path: '/tmp/watch-e2e.png', fullPage: false })
await browser.close()
