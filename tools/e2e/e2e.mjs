// End-to-end parity: the old single-file page vs the React build, both on the same static golden data.
import { chromium } from 'playwright'
const BASE = 'http://localhost:8790'
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM ?? '/usr/bin/chromium', args: ['--no-sandbox'] })
const norm = s => s.replace(/\s+/g, ' ').trim()

async function open(which) {
  const ctx = await browser.newContext({ viewport: { width: 1500, height: 1000 }, timezoneId: 'UTC', locale: 'en-US' })
  const page = await ctx.newPage()
  const errors = []
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text().slice(0, 200)) })
  page.on('pageerror', e => errors.push(String(e).slice(0, 300)))
  await page.route('**/*', r => (r.request().url().startsWith(BASE) ? r.continue() : r.abort()))
  await page.goto(`${BASE}/${which}/#tab=estimator`) // the redesigned page opens on the Character hub otherwise
  await page.waitForSelector('#calc')
  return { page, errors, ctx }
}

async function setForm(page, f) {
  await page.fill('#level', String(f.level)); await page.press('#level', 'Tab')
  await page.selectOption('#profession', String(f.prof))
  await page.fill('#skillFrom', String(f.from)); await page.fill('#skillTo', String(f.to))
  const adv = await page.$('#advSettings')
  if (!(await adv.evaluate(d => d.open))) await page.click('#advSettings > summary')
  await page.setChecked('#relevel', !!f.relevel, { force: true })
  await page.selectOption('#sellMode', f.sellMode ?? 'ahFirst')
  if ((f.sellMode ?? 'ahFirst') === 'ahFirst') await page.selectOption('#window', String(f.window ?? 24))
  await page.waitForFunction(() => document.querySelectorAll('#guide option').length >= 2)
  await page.selectOption('#guide', f.guide ?? 'cheapest')
}

async function estimator(which, f) {
  const { page, errors, ctx } = await open(which)
  await setForm(page, f)
  await page.click('#calc')
  await page.waitForSelector('#sec-run0', { timeout: 120000 })
  await page.waitForTimeout(300)
  // expand every section so its text is in the DOM
  await page.$$eval('#results details', ds => ds.forEach(d => (d.open = true)))
  const grab = sel => page.$eval(sel, e => e.innerText).catch(() => '(missing)')
  const out = {
    summary: norm(await grab('.summary-table')),
    cards: norm(await grab('#sec-overview .cards')),
    plan: norm(await grab('#sec-run0 details:nth-of-type(1) table')),
    shopping: norm(await grab('#sec-run0 details:nth-of-type(2) table')),
    leftovers: norm(await grab('#sec-run0 details:nth-of-type(3) table')), // tables only: the copy around them was rewritten
    proven: norm(await grab('#sec-proven table')),
    export: await page.$eval('#sec-export textarea', t => t.value).catch(() => '(missing)'),
  }
  await ctx.close()
  return { out, errors }
}

const scenarios = [
  { name: 'Engineering 1-300', prof: 202, from: 1, to: 300, level: 60 },
  { name: 'Tailoring + re-level', prof: 197, from: 1, to: 300, level: 60, relevel: true },
  { name: 'Blacksmithing official guide', prof: 164, from: 1, to: 300, level: 60, guide: 'official' },
  { name: 'Enchanting lvl 28 vendor-only', prof: 333, from: 50, to: 225, level: 28, sellMode: 'vendor' },
]
let fails = 0
for (const sc of scenarios) {
  const a = await estimator('old', sc)
  const b = await estimator(process.env.NEW ?? 'rust', sc)
  const diffs = Object.keys(a.out).filter(k => a.out[k] !== b.out[k])
  console.log(`${diffs.length ? 'DIFF' : 'same'}  ${sc.name}${diffs.length ? ` – differs in: ${diffs.join(', ')}` : ''}${b.errors.length ? ` – new page errors: ${b.errors.length}` : ''}`)
  for (const k of diffs.slice(0, 3)) {
    const x = a.out[k], y = b.out[k]
    let i = 0; while (i < x.length && x[i] === y[i]) i++
    console.log(`   ${k} @${i}: old «${x.slice(Math.max(0, i - 60), i + 80)}»\n   ${' '.repeat(k.length)}      new «${y.slice(Math.max(0, i - 60), i + 80)}»`)
  }
  if (b.errors.length) console.log('   errors:', b.errors.slice(0, 3))
  fails += diffs.length + b.errors.length
}
await browser.close()
process.exit(fails ? 1 : 0)
