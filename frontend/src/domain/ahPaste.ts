// Live AH check: parse search results pasted from an AH addon (Auctionator "Export Results" and similar CSV / tab
// text) and compare them with the prices the planner used. Tolerant on purpose: the columns are found by their header
// names (name / price / quantity), prices may be plain copper or "1g 2s 3c", and duplicate rows of one item merge.
import type { Copper } from '../api/types'

export interface LiveRow {
  name: string
  /** lowest unit price seen */
  price: Copper
  /** units available (summed over rows), null = the paste has no quantity */
  qty: number | null
}

export interface LiveParse {
  /** by normalised name */
  rows: Map<string, LiveRow>
  /** lines that had text but no name + price */
  bad: string[]
}

export const normName = (s: string) =>
  s
    .toLowerCase()
    .replace(/[[\]"]/g, '')
    .replace(/\s+/g, ' ')
    .trim()

/** "12g 34s 56c", "12g34s", "1.5g", "75s", "123456" (copper), "1,234,567" → copper; null if it isn't money. */
export function parseMoney(raw: string): Copper | null {
  const s = raw.trim().toLowerCase().replace(/^"|"$/g, '')
  if (!s) return null
  if (/^\d{1,3}(,\d{3})+$|^\d+$/.test(s)) return Number(s.replace(/,/g, ''))
  const m = s.match(/^(?:(\d+(?:\.\d+)?)\s*g)?\s*(?:(\d+(?:\.\d+)?)\s*s)?\s*(?:(\d+)\s*c)?$/)
  if (!m || (!m[1] && !m[2] && !m[3])) return null
  return Math.round(Number(m[1] ?? 0) * 10000 + Number(m[2] ?? 0) * 100 + Number(m[3] ?? 0))
}

/** One CSV / TSV line → cells (double quotes may wrap a cell, "" = a quote). */
export function splitLine(line: string, delim: string): string[] {
  const out: string[] = []
  let cur = ''
  let q = false
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (q) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"'
        i++
      } else if (ch === '"') q = false
      else cur += ch
    } else if (ch === '"') q = true
    else if (ch === delim) {
      out.push(cur.trim())
      cur = ''
    } else cur += ch
  }
  out.push(cur.trim())
  return out
}

const isInt = (s: string) => /^\d+$/.test(s.trim())

export function parseLive(text: string): LiveParse {
  const lines = text.split(/\r?\n/).filter((l) => l.trim())
  const rows = new Map<string, LiveRow>()
  const bad: string[] = []
  if (!lines.length) return { rows, bad }
  const delim = lines.some((l) => l.includes('\t'))
    ? '\t'
    : lines.some((l) => l.includes(';')) && !lines.some((l) => l.includes(','))
      ? ';'
      : ','
  const first = splitLine(lines[0], delim).map((c) => c.toLowerCase())
  const find = (re: RegExp) => first.findIndex((c) => re.test(c))
  let iName = find(/name/)
  if (iName < 0) iName = find(/^item$/)
  let iPrice = find(/min.*price|^price|unit|buyout/)
  if (iPrice < 0) iPrice = find(/price|bid/)
  let iQty = find(/avail|quantity|qty|count|stack/)
  const header = iName >= 0 && iPrice >= 0
  if (!header) [iName, iPrice, iQty] = [-1, -1, -1]
  const add = (name: string, price: Copper, qty: number | null) => {
    const k = normName(name)
    const prev = rows.get(k)
    if (!prev) rows.set(k, { name: name.replace(/[[\]"]/g, '').trim(), price, qty })
    else {
      prev.price = Math.min(prev.price, price)
      prev.qty = prev.qty == null && qty == null ? null : (prev.qty ?? 0) + (qty ?? 0)
    }
  }
  for (const line of lines.slice(header ? 1 : 0)) {
    const cells = splitLine(line, delim)
    let name: string | undefined
    let price: Copper | null = null
    let qty: number | null = null
    if (header) {
      name = cells[iName]
      price = parseMoney(cells[iPrice] ?? '')
      qty = iQty >= 0 && isInt(cells[iQty] ?? '') ? Number(cells[iQty]) : null
    } else {
      // no header: the first non-money cell is the name, the first money cell the price, a later integer the quantity
      const iN = cells.findIndex((c) => c && parseMoney(c) == null)
      const iP = cells.findIndex((c, i) => i !== iN && parseMoney(c) != null)
      name = cells[iN]
      price = iP >= 0 ? parseMoney(cells[iP]) : null
      const iQ = cells.findIndex((c, i) => i > iP && i !== iN && isInt(c))
      qty = iQ >= 0 ? Number(cells[iQ]) : null
    }
    if (name && price != null && price > 0) add(name, price, qty)
    else bad.push(line)
  }
  return { rows, bad }
}

export interface Planned {
  id: number
  name: string
  qty: number
  /** what the planner paid for `qty` */
  total: Copper
}

export interface Deviation {
  item: Planned
  live: LiveRow | null
  /** planner's average unit price */
  unit: Copper
  /** live lowest price × qty (null when not in the paste) */
  liveTotal: Copper | null
  /** live unit vs planner unit, -0.1 = 10 % cheaper live */
  vs: number | null
  /** fewer units listed than needed */
  short: boolean
}

export interface DeviationReport {
  lines: Deviation[]
  /** planner total of the items found in the paste */
  planned: Copper
  /** the same items at live prices */
  live: Copper
  /** shopping items the paste doesn't have */
  missing: Planned[]
}

/** Live lowest price × needed quantity is a floor when the cheapest listing is small: `short` flags too few units. */
export function deviations(items: Planned[], parse: LiveParse): DeviationReport {
  const lines = items.map((item): Deviation => {
    const live = parse.rows.get(normName(item.name)) ?? null
    const unit = item.qty > 0 ? item.total / item.qty : 0
    const liveTotal = live ? live.price * item.qty : null
    return {
      item,
      live,
      unit,
      liveTotal,
      vs: live && unit > 0 ? live.price / unit - 1 : null,
      short: !!live && live.qty != null && live.qty < item.qty,
    }
  })
  const found = lines.filter((l) => l.live)
  return {
    lines,
    planned: found.reduce((a, l) => a + l.item.total, 0),
    live: found.reduce((a, l) => a + (l.liveTotal ?? 0), 0),
    missing: lines.filter((l) => !l.live).map((l) => l.item),
  }
}
