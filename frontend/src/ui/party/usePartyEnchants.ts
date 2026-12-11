// The party's enchant data (catalogs, effects, prices for every member's gear), loaded once and shared by the Crafters
// and Enchants tools; plus each member's plan with the party crafters and the Enchants tab's saved settings.
import { useEffect, useMemo, useState } from 'react'
import type { Character } from '../../domain/character'
import { budgetPlan, planAll, type Budgeted, type PartyCrafterRef, type SlotPlan } from '../../domain/enchantPlan'
import { partyCrafters } from '../../domain/party'
import { ENCHANTING } from '../../domain/enchantCatalog'
import { loadEnchantData, type PartyEnchantData } from '../../services/enchants'
import { useApp } from '../../state/app'
import { source } from '../../state/source'
import { ls } from '../../state/storage'
import { savedWeights } from './shared'

const cache: { key: string; data: PartyEnchantData | null; p: Promise<PartyEnchantData> | null } = {
  key: '',
  data: null,
  p: null,
}

async function load(chars: Character[], key: string, refresh: boolean): Promise<PartyEnchantData> {
  useApp.getState().set({ busy: true })
  try {
    const d = await loadEnchantData(source(), chars, refresh, (m) => useApp.getState().setStatus(m))
    useApp.getState().bump()
    if (cache.key === key) cache.data = d
    return d
  } catch (e) {
    useApp.getState().setStatus((e as Error).message, true)
    throw e
  } finally {
    useApp.getState().set({ busy: false })
  }
}

/** Enchant data for these members (null while loading); reloaded when the auction house changes. */
export function usePartyEnchantData(chars: Character[]) {
  const house = useApp((s) => s.houseVersion)
  const key = `${chars.map((c) => `${c.slug}@${c.fetchedAt}`).join(',')}|${house}`
  const [d, setD] = useState<PartyEnchantData | null>(cache.key === key ? cache.data : null)
  useEffect(() => {
    if (!chars.length) return
    let live = true
    if (cache.key !== key || !cache.p) {
      cache.key = key
      cache.data = null
      cache.p = load(chars, key, false)
    }
    cache.p.then((x) => live && cache.key === key && setD(x)).catch(() => {})
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])
  return d && cache.key === key ? d : null
}

interface EnchantOpts {
  tipG: number
  budgetG: number
  minPerGold: number
}

/** The Enchants tab's settings (tip, budget, min gain per gold). */
export function enchantOpts(): EnchantOpts {
  const o = ls.json<Partial<EnchantOpts>>('profcost.enchantOpts', {})
  return { tipG: Number(o.tipG) || 0, budgetG: Number(o.budgetG) || 0, minPerGold: o.minPerGold ?? 5 }
}

export interface MemberPlan {
  c: Character
  slots: SlotPlan[]
}

/** Every member's slot plans, with the party's crafters (no tip for what they make). */
export function usePartyPlans(
  d: PartyEnchantData | null,
  /** cap Enchanting spells at the party enchanter's skill (no outside enchanter) */
  partyOnly = false,
): { plans: MemberPlan[]; crafters: PartyCrafterRef[] } {
  const dataVersion = useApp((s) => s.dataVersion)
  return useMemo(() => {
    if (!d) return { plans: [], crafters: [] }
    const crafters = partyCrafters(d.chars)
    const { tipG } = enchantOpts()
    const plans = d.chars.map((c) => ({
      c,
      slots: planAll(c, d.cands, d.cats, {
        weights: savedWeights(c),
        tip: tipG * 10000,
        itemLevels: d.itemLevels,
        manual: ls.json<Record<string, number>>(`profcost.enchantManual.${c.slug}`, {}),
        faction: c.faction,
        enchanterSkill: partyOnly ? (crafters.find((x) => x.prof === ENCHANTING)?.skill ?? 0) : null,
        party: crafters,
      }),
    }))
    return { plans, crafters }
    // dataVersion: prices changed in the store
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [d, dataVersion, partyOnly])
}

export const BUDGET_KEY = 'profcost.partyBudget'
export const ONLY_KEY = 'profcost.partyOnlyEnchanter'

export interface Planned {
  c: Character
  slots: SlotPlan[]
  plan: Budgeted
  budgetG: number
}

/** Each member's budget plan (party budgets in gold by slug; missing = the Enchants tab's budget). */
export function planBudgets(plans: MemberPlan[], budgets: Record<string, number>): Planned[] {
  const { budgetG: def, minPerGold } = enchantOpts()
  return plans.map(({ c, slots }) => {
    const budgetG = budgets[c.slug] ?? def
    return { c, slots, budgetG, plan: budgetPlan(slots, budgetG > 0 ? budgetG * 10000 : null, minPerGold) }
  })
}
