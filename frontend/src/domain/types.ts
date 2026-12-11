// Domain types shared by the model modules.
import type { Recipe } from '../api/types'
import type { SellMode } from './constants'

/** Calculation inputs (the Estimator form). */
export interface Ctx {
  prof: number
  from: number
  to: number
  level: number
  faction: 'A' | 'H' | string
  guide: string
  relevel: boolean
  travel: boolean
  window: number
  sellMode: SellMode
  timeValue: number
  overtime: number
  /** auction house key (missing = the primary house) */
  ah?: string
  /** 'best' = buy from every house the faction can use (missing = 'one') */
  ahMode?: 'one' | 'best'
}

export interface Warning {
  level: 'bad' | 'warn'
  text: string
}

export interface PlanStep {
  recipe: Recipe
  from: number
  to: number
  crafts: { typical: number; safe: number }
  mean: number
  note?: string
  warnings: string[]
}

export interface Plan {
  name: string
  kind: 'guide' | 'cheapest'
  from: number
  to: number
  steps: PlanStep[]
  warnings: Warning[]
}

export type Mode = 'typical' | 'safe'
