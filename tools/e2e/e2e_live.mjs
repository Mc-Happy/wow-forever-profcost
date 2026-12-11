// Live backend (ProxySource): React page at / vs legacy page at /legacy.html, same `profcost serve`.
import { chromium } from 'playwright'
const BASE = 'http://localhost:8791'
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM ?? '/usr/bin/chromium', args: ['--no-sandbox'] })
const norm = s => s.replace(/\s+/g, ' ').replace(/proxy\.py/g, 'the backend').trim()
async function run(path) {
  const ctx = await browser.newContext({ viewport: { width: 1500, height: 1000 }, timezoneId: 'UTC', locale: 'en-US' })
  const page = await ctx.newPage()
  const errors = []
  page.on('pageerror', e => errors.push(String(e).slice(0, 200)))
  page.on('console', m => { if (m.type() === 'error' && !m.text().includes('ERR_FAILED')) errors.push(m.text().slice(0, 200)) })
  await page.route('**/*', r => (r.request().url().startsWith(BASE) ? r.continue() : r.abort()))
  await page.goto(BASE + path + '#tab=estimator'); await page.waitForSelector('#calc')
  await page.fill('#level', '60'); await page.press('#level', 'Tab')
  await page.selectOption('#profession', '165')
  const adv = await page.$('#advSettings'); if (!(await adv.evaluate(d => d.open))) await page.click('#advSettings > summary')
  await page.setChecked('#relevel', false, { force: true })
  await page.click('#calc')
  await page.waitForSelector('#sec-run0', { timeout: 120000 }); await page.waitForTimeout(300)
  await page.$$eval('#results details', ds => ds.forEach(d => (d.open = true)))
  const out = { summary: norm(await page.$eval('.summary-table', e => e.innerText)), run: norm(await page.$eval('#sec-run0', e => e.innerText)),
    pill: await page.$eval('#statusPill', e => e.innerText) }
  await ctx.close(); return { out, errors }
}
const a = await run('/legacy.html'), b = await run('/')
for (const k of ['summary', 'run']) console.log(a.out[k] === b.out[k] ? 'same' : 'DIFF', k)
console.log('status pill old:', a.out.pill, '| new:', b.out.pill)
console.log('errors new:', b.errors)
await browser.close()
