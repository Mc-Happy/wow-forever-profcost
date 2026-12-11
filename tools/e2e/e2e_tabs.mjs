// End-to-end parity for the other tabs + interaction smoke tests (React build vs old page, same static data).
import { chromium } from 'playwright'
const BASE = 'http://localhost:8790'
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM ?? '/usr/bin/chromium', args: ['--no-sandbox'] })
const norm = s => s.replace(/\s+/g, ' ').replace(/proxy\.py/g, 'the backend').trim()
const realErrors = errs => errs.filter(e => !e.includes('net::ERR_FAILED'))

async function open(which) {
  const ctx = await browser.newContext({ viewport: { width: 1500, height: 1000 }, timezoneId: 'UTC', locale: 'en-US' })
  const page = await ctx.newPage()
  const errors = []
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text().slice(0, 200)) })
  page.on('pageerror', e => errors.push(String(e).slice(0, 300)))
  await page.route('**/*', r => (r.request().url().startsWith(BASE) ? r.continue() : r.abort()))
  await page.goto(`${BASE}/${which}/#tab=estimator`) // the redesigned page opens on the Character hub otherwise
  await page.waitForSelector('#calc')
  await page.fill('#level', '28'); await page.press('#level', 'Tab')
  return { page, errors, ctx }
}
// old page: flat tab bar; redesigned page: hub in the header nav, then the tool pill
const TOOL = { 'Legacy planner': ['leveling', 'legacy'], 'Merchant favor': ['market', 'favor'], 'Alchemy planner': ['alchemy', 'alchemy'] }
async function tabBtn(page, label) {
  if (await page.$('nav.tabs')) return page.click(`nav.tabs button:has-text("${label}")`)
  const [hub, tool] = TOOL[label]
  await page.click(`.hub-link[data-hub="${hub}"]`)
  if (await page.$(`[data-tool="${tool}"]`)) await page.click(`[data-tool="${tool}"]`)
}
const text = (page, sel) => page.$eval(sel, e => e.innerText).then(norm).catch(() => '(missing)')

const results = []
async function compare(name, fn) {
  const a = await fn('old'), b = await fn(process.env.NEW ?? 'rust')
  const diffs = Object.keys(a.out).filter(k => a.out[k] !== b.out[k])
  results.push({ name, diffs, errors: realErrors(b.errors) })
  console.log(`${diffs.length ? 'DIFF' : 'same'}  ${name}${diffs.length ? ` – ${diffs.join(', ')}` : ''}${realErrors(b.errors).length ? ` – errors: ${realErrors(b.errors)}` : ''}`)
  for (const k of diffs.slice(0, 2)) {
    const x = a.out[k], y = b.out[k]; let i = 0; while (i < x.length && x[i] === y[i]) i++
    console.log(`   ${k} @${i}: old «${x.slice(Math.max(0, i - 50), i + 90)}»\n      new «${y.slice(Math.max(0, i - 50), i + 90)}»`)
  }
}

await compare('Legacy planner', async which => {
  const { page, errors, ctx } = await open(which)
  await tabBtn(page, 'Legacy planner')
  await page.click('text=Find cheapest legacy points')
  await page.waitForSelector('.legacy-table', { timeout: 180000 })
  const out = { cards: await text(page, '#legacyResults .cards'), table: await text(page, '.legacy-table') }
  await ctx.close(); return { out, errors }
})

await compare('Merchant favor', async which => {
  const { page, errors, ctx } = await open(which)
  await tabBtn(page, 'Merchant favor')
  await page.click('#tab-favor >> text=Load prices')
  await page.waitForSelector('.fv-table', { timeout: 60000 })
  const out = { rank: await text(page, '.fv-table'), plan: await text(page, '.fv-sum'), grid: await text(page, '.fv-grid') }
  await ctx.close(); return { out, errors }
})

// Market overview: replaced by the Sell-through tab (no legacy counterpart, so no parity check)

await compare('Alchemy planner (3 potions picked)', async which => {
  const { page, errors, ctx } = await open(which)
  await page.fill('#level', '60'); await page.press('#level', 'Tab')
  await tabBtn(page, 'Alchemy planner')
  await page.click('text=Load potions')
  await page.waitForSelector('.alch-table', { timeout: 60000 })
  for (const i of [0, 3, 7]) await page.locator('.alch-table tbody tr td:first-child input').nth(i).check()
  await page.waitForSelector('.checklist', { timeout: 60000 })
  await page.waitForTimeout(800)
  const out = { list: await text(page, '.alch-table'), shop: await text(page, '#alchShop > section:first-child'), check: await text(page, '.checklist .ck-progress') }
  await ctx.close(); return { out, errors }
})

// ---------------------------------------------------------------- interaction smoke tests (new page only)
{
  const { page, errors, ctx } = await open(process.env.NEW ?? 'rust')
  const ok = (cond, msg) => { console.log(`${cond ? 'ok  ' : 'FAIL'}  ${msg}`); if (!cond) results.push({ name: msg, diffs: ['smoke'], errors: [] }) }
  await page.fill('#level', '60'); await page.press('#level', 'Tab')
  await page.selectOption('#profession', '202')
  await page.click('#calc')
  await page.waitForSelector('#sec-run0', { timeout: 120000 })
  // tooltip on a glossary icon
  await page.hover('#sec-overview .info')
  await page.waitForSelector('#tooltip[data-state="open"]', { timeout: 2000 }).catch(() => {}) // hover intent delay
  ok(await page.isVisible('#tooltip') && (await text(page, '#tooltip')).length > 20, 'glossary tooltip shows on hover')
  // hover card (has-more)
  await page.hover('#sec-overview .has-more')
  await page.waitForFunction(() => document.querySelector('#tooltip')?.innerText.includes('Income certainty'), null, { timeout: 2000 }).catch(() => {})
  ok(await page.isVisible('#tooltip') && (await text(page, '#tooltip')).includes('Income certainty'), 'certainty hover card shows')
  // item drawer
  await page.$$eval('#results details', ds => ds.forEach(d => (d.open = true)))
  await page.click('#sec-run0 a[data-item] >> nth=0')
  await page.waitForSelector('#drawer.open h3', { timeout: 20000 })
  ok((await text(page, '#drawerBody')).includes('Order book'), 'item drawer opens with details')
  await page.keyboard.press('Escape')
  ok(!(await page.$eval('#drawer', d => d.classList.contains('open'))), 'Esc closes the drawer')
  // help drawer + search
  await page.click('#helpBtn')
  await page.waitForSelector('#drawer.open .glossary')
  await page.fill('#drawerBody input[type=search]', 'volatility')
  const visible = await page.$$eval('#drawerBody dt', dts => dts.filter(d => !d.hidden).length)
  ok(visible >= 1 && visible <= 3, `help search filters the glossary (${visible} terms)`)
  await page.keyboard.press('Escape')
  // sortable table: click a header twice, rows reorder
  const firstBefore = await page.$eval('#sec-run0 details:nth-of-type(2) tbody tr td', td => td.innerText)
  await page.click('#sec-run0 details:nth-of-type(2) thead th:nth-child(2)')
  await page.click('#sec-run0 details:nth-of-type(2) thead th:nth-child(2)')
  const firstAfter = await page.$eval('#sec-run0 details:nth-of-type(2) tbody tr td', td => td.innerText)
  ok(firstBefore !== firstAfter, 'clicking a column header sorts the table')
  // view mode switch and exact prices
  await page.click('input[name=viewMode][value=safe]')
  const safeOk = await page.waitForFunction(() => [...document.querySelectorAll('#sec-run0 th')].some(t => t.textContent.includes('Time (safe)')), null, { timeout: 5000 }).then(() => true, () => false)
  ok(safeOk, 'Typical/Safe switch re-renders the tables')
  await page.click('#viewMenu > summary'); await page.click('text=Exact prices')
  const exact = await page.$eval('.cards .big .money', e => e.querySelectorAll('i.coin').length)
  ok(exact >= 2, 'exact prices show more coin units')
  // status pill + data drawer
  ok((await text(page, '#statusPill')).startsWith('Data as of'), 'static status pill')
  await page.click('#statusPill')
  await page.waitForSelector('#drawer.open')
  ok(/static snapshot/i.test(await text(page, '#drawerBody')), 'data drawer explains the static snapshot')
  // hubs: header nav → tool pills; old #tab= links land in the right hub
  await page.keyboard.press('Escape')
  await page.click('.hub-link[data-hub="alchemy"]')
  ok(await page.isVisible('[data-tool="alchemy"][aria-selected="true"]'), 'Alchemy hub opens on Potions')
  await page.click('[data-tool="transmute"]')
  ok((await page.isVisible('#tab-transmute')) && page.url().includes('tab=transmute'), 'tool pill switches tool and URL')
  await page.goto(`${BASE}/${process.env.NEW ?? 'rust'}/#tab=watch`)
  await page.waitForSelector('#tab-watch')
  ok(await page.isVisible('.hub-link[data-hub="market"][aria-current="page"]'), '#tab=watch opens the Market hub')
  ok(realErrors(errors).length === 0, `no console errors (${realErrors(errors).join(' | ')})`)
  await page.screenshot({ path: '/tmp/uitest/new-estimator.png', fullPage: false })
  await ctx.close()
}
await browser.close()
const bad = results.filter(r => r.diffs.length || r.errors.length)
console.log(bad.length ? `${bad.length} problem(s)` : 'ALL GOOD')
process.exit(bad.length ? 1 : 0)
