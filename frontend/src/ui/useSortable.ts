// Click-to-sort tables: money cells carry data-c, other cells sort by data-v, number or text; rows of class
// legacy-detail-row stay with their row; summary rows stay at the bottom. Re-applied after every render of `deps`.
import { useLayoutEffect, type RefObject } from 'react'

function cellValue(td: HTMLTableCellElement | undefined): number | string {
  if (!td) return ''
  if (td.dataset.v != null) return Number(td.dataset.v)
  const m = td.querySelector<HTMLElement>('.money')
  if (m?.dataset.c != null) return Number(m.dataset.c)
  const t = (td.textContent ?? '').trim().replace(/,/g, '').replace('−', '-').replace(/^~/, '')
  const n = parseFloat(t)
  return Number.isFinite(n) && /^[-+]?\d/.test(t) ? n : t.toLowerCase()
}

export function makeSortable(root: HTMLElement | null) {
  root?.querySelectorAll('table').forEach((tbl) => {
    const head = tbl.tHead?.rows?.[0]
    if (!head || tbl.dataset.sortable || tbl.classList.contains('nosort')) return
    tbl.dataset.sortable = '1'
    ;[...head.cells].forEach((th, col) => {
      if (!(th.textContent ?? '').trim()) return
      th.classList.add('sortable')
      th.tabIndex = 0
      const go = () => {
        const dir = th.dataset.dir === 'desc' ? 'asc' : 'desc'
        ;[...head.cells].forEach((c) => delete c.dataset.dir)
        th.dataset.dir = dir
        const body = tbl.tBodies[0]
        const groups: HTMLTableRowElement[][] = []
        const fixed: HTMLTableRowElement[] = []
        for (const tr of [...body.rows]) {
          if (
            tr.classList.contains('sumrow') &&
            !tr.querySelector('[data-use-plan]') &&
            !(tr.textContent ?? '').includes('selected')
          )
            fixed.push(tr)
          else if (tr.classList.contains('legacy-detail-row') && groups.length) groups[groups.length - 1].push(tr)
          else groups.push([tr])
        }
        const k = (g: HTMLTableRowElement[]) => cellValue(g[0].cells[col])
        groups.sort((a, b) => {
          const x = k(a)
          const y = k(b)
          const r = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y))
          return dir === 'asc' ? r : -r
        })
        for (const g of groups) for (const tr of g) body.appendChild(tr)
        for (const tr of fixed) body.appendChild(tr)
      }
      th.addEventListener('click', (e) => {
        if (!(e.target as Element).closest('.info')) go()
      })
      th.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') go()
      })
    })
  })
}

/**
 * Sorting reorders rows in the DOM; give the sorted container a `key` that changes with its data so React re-creates
 * it instead of reconciling against a reordered DOM.
 */
export function useSortable(ref: RefObject<HTMLElement | null>, deps: unknown[]) {
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useLayoutEffect(() => makeSortable(ref.current), deps)
}
