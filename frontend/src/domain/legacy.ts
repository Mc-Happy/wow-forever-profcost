// Legacy point planner: primary crafting professions give 1 legacy point at 150, 225 and 300 (permanent once reached).
import { ALCHEMY } from './constants'
import type { Run } from './run'
import type { Warning } from './types'

export const LEGACY_PROFS = [164, 333, 202, 165, 197, 171] as const
export const MILESTONES = [150, 225, 300] as const
export const DEFAULT_EARNED: Record<number, number[]> = { 171: [150, 225] }

export interface Segment {
  profId: number
  from: number
  to: number
  pts: number
  needsSwap: boolean
  locked?: boolean
  run?: Run
  net: number
  netSafe: number
  spend: number
  income: number
  optimisticIncome: number
  crafts: number
  craftsSafe: number
  timeSec: number
  timeKnown: number
  rankCost: number
  runs: Run[]
  warnings: Warning[]
  incomplete?: boolean
  parts?: Segment[]
  extraPts?: number
  extraNet?: number
  replaces?: Segment | null
}

export type SegmentStub = Pick<Segment, 'profId' | 'from' | 'to' | 'pts' | 'needsSwap'>

/**
 * Segments per profession, each ending at a not-yet-earned milestone. Alchemy is still known at its highest earned
 * milestone; other professions start from 1 (unlearning loses progress, earned milestones are passed again for free).
 */
export function legacySegments(profId: number, earnedList: number[] | undefined): SegmentStub[] {
  const earned = new Set(earnedList ?? [])
  const start =
    profId === ALCHEMY ? Math.max(1, ...[...earned].filter((m) => (MILESTONES as readonly number[]).includes(m))) : 1
  const segs: SegmentStub[] = []
  let from = start
  for (const m of MILESTONES) {
    if (m <= start) continue
    if (earned.has(m)) continue // re-leveling through an earned milestone: folded into the next segment
    segs.push({ profId, from, to: m, pts: 1, needsSwap: profId !== ALCHEMY })
    from = m
  }
  return segs
}

export function mergeSegs(a: Segment, b: Segment): Segment {
  return {
    profId: a.profId,
    from: a.from,
    to: b.to,
    pts: a.pts + b.pts,
    needsSwap: a.needsSwap || b.needsSwap,
    net: a.net + b.net,
    netSafe: a.netSafe + b.netSafe,
    spend: a.spend + b.spend,
    income: a.income + b.income,
    optimisticIncome: a.optimisticIncome + b.optimisticIncome,
    crafts: a.crafts + b.crafts,
    craftsSafe: a.craftsSafe + b.craftsSafe,
    timeSec: (a.timeSec ?? 0) + (b.timeSec ?? 0),
    timeKnown: Math.min(a.timeKnown ?? 1, b.timeKnown ?? 1),
    rankCost: a.rankCost + b.rankCost,
    runs: [...a.runs, ...b.runs],
    warnings: [...a.warnings, ...b.warnings],
    incomplete: a.incomplete || b.incomplete,
    locked: a.locked || b.locked,
    parts: [...(a.parts ?? [a]), ...(b.parts ?? [b])], // milestones inside one run (for the "stop at" breakdown)
  }
}

/**
 * Learning a profession in the Alchemy slot wipes the previous one, so every profession is ONE run from 1 (Alchemy:
 * from its current skill) to its last milestone reachable at the character's level. Ranked by cost per point.
 */
export function buildLegacyRanking(segs: Segment[]): { entries: Segment[]; locked: Segment[] } {
  const entries: Segment[] = []
  const locked: Segment[] = []
  for (const p of LEGACY_PROFS) {
    const chain = segs.filter((s) => s.profId === p)
    const open = chain.filter((s) => !s.locked)
    const shut = chain.filter((s) => s.locked)
    const entry = open.length ? open.reduce(mergeSegs) : null
    if (entry) entries.push(entry)
    if (shut.length) {
      // at level 35+: one longer run instead (Alchemy keeps its skill via the re-level, so only its own segment)
      const lk = (p === ALCHEMY ? shut : chain).reduce(mergeSegs)
      lk.locked = true
      lk.extraPts = shut.reduce((s, x) => s + x.pts, 0)
      lk.extraNet = shut.reduce((s, x) => s + x.net, 0)
      lk.replaces = p === ALCHEMY ? null : entry
      locked.push(lk)
    }
  }
  entries.sort((a, b) => a.rankCost / a.pts - b.rankCost / b.pts)
  return { entries, locked }
}

export const legacyStepKey = (p: Pick<Segment, 'profId' | 'to'>): string => `${p.profId}:${p.to}`

export interface LegacyCum {
  pts: number
  net: number
  crafts: number
  time: number
  /** net incl. the Alchemy re-level once a step needs the slot */
  incl: number
}
export interface LegacyStep {
  part: Segment
  group: Segment
  gi: number
  pi: number
  label: string
  skipped: boolean
  cum: LegacyCum | null
}

/**
 * One step per milestone, a profession's steps next to each other (groups keep the cost-per-point order); running sums
 * count only the steps you do - the Alchemy re-level is added at the first kept step that needs the Alchemy slot.
 */
export function legacySteps(
  entries: Segment[],
  relevel: { net: number; timeSec: number } | null,
  skips: Set<string>,
): LegacyStep[] {
  const relevelNet = relevel?.net ?? 0
  const relevelSec = relevel?.timeSec ?? 0
  let sPts = 0
  let sNet = 0
  let sCrafts = 0
  let sTime = 0
  let swapped = false
  const steps: LegacyStep[] = []
  entries.forEach((g, gi) => {
    const parts = g.parts ?? [g]
    parts.forEach((p, pi) => {
      const skipped = skips.has(legacyStepKey(p))
      let cum: LegacyCum | null = null
      if (!skipped) {
        sPts += p.pts
        sNet += p.net
        sCrafts += p.crafts
        sTime += p.timeSec ?? 0
        swapped ||= p.needsSwap
        cum = {
          pts: sPts,
          net: sNet,
          crafts: sCrafts,
          time: sTime + (swapped ? relevelSec : 0),
          incl: sNet + (swapped ? relevelNet : 0),
        }
      }
      steps.push({
        part: p,
        group: g,
        gi,
        pi,
        label: parts.length > 1 ? `${gi + 1}${'abcdef'[pi]}` : `${gi + 1}`,
        skipped,
        cum,
      })
    })
  })
  return steps
}

/**
 * Chain rule: a later milestone needs the earlier ones (you level through them), so skipping a step skips the rest of
 * that profession, and un-skipping a step un-skips the steps before it.
 */
export function toggleLegacySkip(entries: Segment[], skips: Set<string>, key: string, skip: boolean): Set<string> {
  const [prof, to] = key.split(':').map(Number)
  const out = new Set(skips)
  const chain = entries.filter((g) => g.profId === prof).flatMap((g) => g.parts ?? [g])
  for (const p of chain) {
    if (skip && p.to >= to) out.add(legacyStepKey(p))
    if (!skip && p.to <= to) out.delete(legacyStepKey(p))
  }
  return out
}
