// Clean-UI audit: every hub / tool with data loaded and all <details> open. Flags visible prose blocks with 3+
// sentences or paragraphs over 220 characters, text pressed against its container edge, and chart text rendered under
// 10 px. BASE = a running profcost serve (live data). Help drawer content is out of scope.
import { chromium } from 'playwright'
const BASE = process.env.BASE ?? 'http://127.0.0.1:8000'
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM ?? '/usr/bin/chromium', args: ['--no-sandbox'] })
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
await page.route('**/*', (r) => (r.request().url().startsWith(BASE) ? r.continue() : r.abort()))

const audit = (where) =>
  page.evaluate((where) => {
    const out = []
    const vis = (e) => {
      const r = e.getBoundingClientRect()
      return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden'
    }
    const tab = document.querySelector('.tabpane:not([hidden])') ?? document
    for (const d of tab.querySelectorAll('details')) d.open = true
    const sentenceCount = (t) => t.split(/(?<=[.!?])\s+(?=[A-Z0-9"“(])/).filter((s) => s.trim().length > 12).length
    for (const e of tab.querySelectorAll('p, li, .card .sub, dd, .insight-text, .empty-block > span, .fact-sub')) {
      if (!vis(e) || e.closest('#drawer, #tooltip, table, .more')) continue
      const t = e.innerText.replace(/\s+/g, ' ').trim()
      if (!t) continue
      const n = sentenceCount(t)
      const long = e.tagName === 'P' && t.length > 220
      if (n >= 3 || (e.tagName === 'P' && n >= 2) || long) out.push(`${where}  prose(${n} sent, ${t.length} ch) <${e.tagName.toLowerCase()}.${e.className}>: ${t.slice(0, 110)}…`)
    }
    // collapsed blocks (e.g. a class clash shrinking a callout): blocks must be wider than 120 px
    for (const b of tab.querySelectorAll('.insight, .chart-panel, .facts, .notes, .empty-block')) {
      if (!vis(b)) continue
      const w = b.getBoundingClientRect().width
      if (w < 120) out.push(`${where}  collapsed <${b.className}> ${Math.round(w)} px wide`)
      if (b.scrollHeight > b.clientHeight + 2 && getComputedStyle(b).overflowY === 'visible' && b.scrollWidth > b.clientWidth + 2)
        out.push(`${where}  overflowing <${b.className}>`)
    }
    // chart text size: font-size × the SVG's scale
    for (const svg of tab.querySelectorAll('.viz svg')) {
      if (!vis(svg)) continue
      const vb = svg.viewBox.baseVal
      const k = vb && vb.width ? svg.getBoundingClientRect().width / vb.width : 1
      const tx = svg.querySelector('text')
      if (!tx) continue
      const px = parseFloat(getComputedStyle(tx).fontSize) * k
      if (px < 10) out.push(`${where}  chart text ${px.toFixed(1)} px`)
    }
    return out
  }, where)

const go = async (hub, tool) => {
  await page.click(`.hub-link[data-hub="${hub}"]`)
  if (tool && (await page.$(`[data-tool="${tool}"]`))) await page.click(`[data-tool="${tool}"]`)
  await page.waitForTimeout(400)
}
const clickIf = async (sel) => {
  const b = await page.$(sel)
  if (b && (await b.isVisible())) await b.click()
}

await page.goto(`${BASE}/#tab=estimator`)
await page.evaluate((who) => localStorage.setItem('profcost.enchantChar', who), process.env.CHAR ?? 'Mirelle Hartwood')
await page.reload()
await page.waitForTimeout(2500)
const all = []
// Estimator
if (!(await page.$('#calc'))) await clickIf('#inputsSummary button')
await page.click('#calc')
await page.waitForSelector('#sec-run0', { timeout: 120000 })
await page.waitForTimeout(2500)
all.push(...(await audit('estimator')))
// Legacy
await go('leveling', 'legacy')
await clickIf('#tab-legacy button:has-text("Find cheapest legacy points")')
await page.waitForSelector('.legacy-table', { timeout: 240000 }).catch(() => {})
all.push(...(await audit('legacy')))
// Character (enchants) – needs a saved character
await go('character')
await page.waitForSelector('#charSheet', { timeout: 120000 }).catch(() => {})
await page.waitForTimeout(1000)
all.push(...(await audit('character')))
// Character → Gear (GearQuest lists load from the addon's GitHub)
await go('character', 'gear')
await page.waitForSelector('#tab-gear .gq-sheet', { timeout: 120000 }).catch(() => {})
await page.waitForTimeout(1000)
all.push(...(await audit('gear')))
// Alchemy potions + transmutes
await go('alchemy', 'alchemy')
await clickIf('#tab-alchemy button:has-text("Load potions")')
await page.waitForSelector('.alch-table', { timeout: 60000 }).catch(() => {})
for (const i of [0, 3]) await page.locator('.alch-table tbody tr td:first-child input').nth(i).check().catch(() => {})
await page.waitForTimeout(4000)
all.push(...(await audit('potions')))
await go('alchemy', 'transmute')
await clickIf('#tab-transmute button:has-text("Load")')
await page.waitForSelector('#tab-transmute .tm-toggle', { timeout: 60000 }).catch(() => {})
await page.click('#tab-transmute .tm-toggle >> nth=0').catch(() => {})
await page.waitForTimeout(1500)
all.push(...(await audit('transmute')))
// Market
await go('market', 'sellers')
await clickIf('#tab-sellers button:has-text("Load prices")')
await page.waitForSelector('.st-detail', { timeout: 60000 }).catch(() => {})
await page.waitForTimeout(1500)
all.push(...(await audit('sellers')))
await go('market', 'watch')
all.push(...(await audit('watch')))
await go('market', 'favor')
await clickIf('#tab-favor button:has-text("Load prices")')
await page.waitForSelector('.fv-table', { timeout: 60000 }).catch(() => {})
all.push(...(await audit('favor')))

console.log(all.length ? all.join('\n') : 'ALL GOOD')
console.log(`${all.length} finding(s)`)
await browser.close()
