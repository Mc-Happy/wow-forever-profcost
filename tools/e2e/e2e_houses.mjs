// Auction houses e2e on a running `profcost serve` with 2+ houses (live data): the picker, switching the house
// (requests carry ?ah=, the cut text follows), Sell-through "Better at" + Cross-house view, the item drawer's house
// table, "Buy at all my houses" in the Estimator, a watchlist item on the neutral house, Horde → neutral only.
//   BASE=http://127.0.0.1:8000 node e2e_houses.mjs
import { chromium } from 'playwright'

const BASE = process.env.BASE ?? 'http://localhost:8000'
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM ?? '/usr/bin/chromium', args: ['--no-sandbox'] })
const ctx = await browser.newContext({ viewport: { width: 1500, height: 1000 }, timezoneId: 'UTC', locale: 'en-US' })
const page = await ctx.newPage()
const errors = []
page.on('pageerror', (e) => errors.push(String(e).slice(0, 300)))
page.on('console', (m) => {
  if (m.type() === 'error' && !/ERR_FAILED|502|Failed to load resource/.test(m.text())) errors.push(m.text().slice(0, 300))
})
const reqs = []
await page.route('**/*', (r) => {
  const url = r.request().url()
  if (!url.startsWith(BASE)) return r.abort() // no third-party requests (Wowhead tooltips etc.)
  reqs.push(url.slice(BASE.length))
  return r.continue()
})
const results = []
const check = (name, ok, detail = '') => {
  results.push({ name, ok })
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` – ${detail}` : ''}`)
}
const idle = async (ms = 60000) => {
  await page.waitForTimeout(300)
  await page.waitForFunction(() => !document.querySelector('#statusLine.busy, .busy-spinner'), null, { timeout: ms }).catch(() => {})
}

await page.goto(`${BASE}/#tab=sellers`)
await page.evaluate(() => localStorage.clear())
await page.goto(`${BASE}/#tab=sellers&p=197&fa=A`)
await page.waitForSelector('#auctionHouse', { timeout: 30000 })
const opts = await page.$$eval('#auctionHouse option', (o) => o.map((x) => x.textContent))
check('picker lists Alliance + Blackwater with their cuts', opts.length === 2 && /Alliance – 5% cut/.test(opts[0]) && /Blackwater \(neutral\) – 15% cut/.test(opts[1]), JSON.stringify(opts))

// Sell-through on Alliance: Better at column, then the Cross-house view
await page.waitForSelector('.st-table tbody tr', { timeout: 120000 })
await idle()
const heads = await page.$$eval('.st-table thead th', (t) => t.map((x) => x.textContent?.trim()))
check('Sell-through shows a "Better at" column', heads.some((h) => /Better at/.test(h ?? '')), JSON.stringify(heads))
const betterTags = await page.$$eval('.st-table tbody td .tag.good', (t) => t.filter((x) => /Blackwater/.test(x.textContent ?? '')).length)
console.log(`   ${betterTags} rows sell better at Blackwater`)
check('neutral comparison data was loaded (0-point routes with ?ah=neutral)', reqs.some((u) => u.startsWith('/ah/items.json?ah=neutral')) && reqs.some((u) => u.startsWith('/market/series?') && u.includes('ah=neutral')))
await page.click('text=Cross-house')
await page.waitForTimeout(500)
const crossRowsN = await page.$$eval('#crossTable tbody tr', (r) => r.length).catch(() => 0)
const crossEmpty = await page.$('text=No listing is cheaper at one house')
check('Cross-house view renders (rows or the empty note)', crossRowsN > 0 || !!crossEmpty, `${crossRowsN} rows`)
if (crossRowsN) {
  const first = await page.$eval('#crossTable tbody tr', (r) => [...r.querySelectorAll('td')].map((td) => td.textContent?.trim()))
  console.log('   top cross-house row:', first.join(' | '))
}

// switch to Blackwater: requests carry ?ah=neutral, hash has ah=neutral, the tab reloads, cut text 15%
reqs.length = 0
await page.selectOption('#auctionHouse', 'neutral')
await page.waitForTimeout(500)
await idle()
check('hash remembers the house', (await page.evaluate(() => location.hash)).includes('ah=neutral'))
check('Sell-through reloaded for Blackwater', reqs.some((u) => u.includes('ah=neutral')))
const label = await page.textContent('.st-view')
check('view switch names the picked house', /Items at Blackwater/.test(label ?? ''), label)
await page.click('text=Items at Blackwater')
await page.waitForSelector('.st-table tbody tr', { timeout: 60000 })
await page.click('.st-table tbody tr >> nth=0')
await page.waitForSelector('.st-detail', { timeout: 10000 })
const sub = await page.textContent('.st-detail .st-kpis')
check('detail margin says "after the 15% cut"', /after the 15% cut/.test(sub ?? ''))
check('detail shows the auction-house table', !!(await page.$('.st-detail .house-compare')))

// item drawer from the detail's item link (opens the drawer)
const itemId = await page.$eval('.st-detail a[href*="item="]', (a) => Number(a.href.match(/item=(\d+)/)[1]))
await page.evaluate((id) => {
  const a = document.createElement('a')
  a.dataset.item = String(id)
  a.textContent = 'x'
  document.body.append(a)
  a.click()
  a.remove()
}, itemId)
await page.waitForSelector('.drawer .house-compare, #drawer .house-compare', { timeout: 20000 }).catch(() => {})
const drawerRows = await page.$$eval('.house-compare tbody tr', (r) => r.map((x) => x.textContent?.trim().slice(0, 80)))
check('item drawer lists both houses', drawerRows.length >= 2, JSON.stringify(drawerRows.slice(0, 2)))

// watchlist ★ in the drawer follows the item at Blackwater
const star = await page.$('.house-compare >> xpath=ancestor::*[contains(@class,"drawer") or @id="drawer"]//button[contains(@class,"watch-star")]')
const anyStar = star ?? (await page.$('button.watch-star.labelled'))
if (anyStar) {
  await anyStar.click()
  const items = await page.evaluate(() => JSON.parse(localStorage.getItem('profcost.watch.items') ?? '[]'))
  check('★ adds the item for the picked house', items.some((x) => x.id === itemId && x.ah === 'neutral'), JSON.stringify(items.map((x) => [x.id, x.ah])))
} else check('★ adds the item for the picked house', false, 'no star found')
await page.keyboard.press('Escape')

await page.goto(`${BASE}/#tab=watch`)
await page.reload()
await page.waitForSelector('#watch-row-' + itemId + '\\@neutral, [id="watch-row-' + itemId + '@neutral"]', { timeout: 30000 }).catch(() => {})
const tag = await page.$(`[id="watch-row-${itemId}@neutral"] .tag`)
check('watchlist row is tagged Blackwater', /Blackwater/.test((await tag?.textContent()) ?? ''))
await page.waitForTimeout(4000) // the page registers its watchlist a few seconds after load
check('watchlist registered the house-scoped key', reqs.some((u) => u.startsWith('/watch/register') && decodeURIComponent(u).includes(`${itemId}@neutral`)))

// Estimator with "Buy at all my houses": merged books → some shopping lines name a house
await page.goto(`${BASE}/#tab=estimator&p=197&f=1&t=150&l=60&fa=A&g=cheapest&r=0&tr=0&w=24&s=ahFirst&ah=neutral`)
await page.reload() // a hash-only change doesn't reload the app
await page.waitForSelector('#ahBest', { timeout: 20000 })
await page.click('label:has(#ahBest)')
await page.click('#calc')
await page.waitForSelector('.house-split', { timeout: 240000 })
await idle(180000)
const splits = await page.$$eval('.house-split .tag', (t) => t.map((x) => x.textContent))
check('best mode: shopping lines say where to buy', splits.length > 0, splits.slice(0, 4).join(', '))
check('hash has am=best', (await page.evaluate(() => location.hash)).includes('am=best'))

// Horde: only Blackwater (+ note), an Alliance pick moves to Blackwater
await page.selectOption('#auctionHouse', 'alliance').catch(() => {})
await page.selectOption('#faction', 'H')
await page.waitForTimeout(400)
const hordeOpts = await page.$$eval('#auctionHouse option', (o) => o.map((x) => x.value))
check('Horde sees Blackwater only', JSON.stringify(hordeOpts) === '["neutral"]', JSON.stringify(hordeOpts))
check('Horde note about the uncollected Horde AH', /Horde AH not collected/.test((await page.textContent('#houseNote').catch(() => '')) ?? ''))

check('no page errors', errors.length === 0, errors.slice(0, 3).join(' | '))
await browser.close()
const bad = results.filter((r) => !r.ok).length
console.log(`\n${results.length - bad}/${results.length} passed`)
process.exit(bad ? 1 : 0)
