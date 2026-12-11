// UI actions: run the Estimator, price the alternative plans. Progress goes to the status line.
import type { PricedRun } from '../../domain/run'
import { computeAlternatives, planOptions, normSel, runEstimate } from '../../services/estimate'
import { normalizeForm, saveForm, useApp } from '../../state/app'
import { source } from '../../state/source'
import { refreshStatus } from '../shell/Status'

/** `keepTab`: recalculating in the background (auction house switched) – don't jump to the Estimator tab. */
export async function calculate(refresh = false, keepTab = false) {
  const app = useApp.getState()
  const ctx = normalizeForm(app.form)
  app.set({ form: ctx, busy: true })
  saveForm(ctx, 'estimator')
  try {
    const runs = await runEstimate(source(), ctx, { refresh, onStatus: (m) => useApp.getState().setStatus(m) })
    useApp
      .getState()
      .set({ runs, alts: null, inputsCollapsed: true, ...(keepTab ? {} : { tab: 'estimator' as const }) })
    useApp.getState().setStatus('')
    useApp.getState().bump()
    void refreshStatus()
    if (useApp.getState().compare) void startAlternatives(runs[0])
  } catch (e) {
    console.error(e)
    useApp.getState().setStatus((e as Error).message, true)
  } finally {
    useApp.getState().set({ busy: false })
  }
}

export async function startAlternatives(main: PricedRun) {
  const app = useApp.getState()
  const before = app.rate
  const cur = normSel(main.profId, main.ctx.guide)
  const list = planOptions(main.profId).filter((o) => o.sel !== cur)
  app.set({ alts: { for: main, list, loading: true, points: 0 } })
  const priced = await computeAlternatives(source(), main)
  if (useApp.getState().runs?.[0] !== main) return // a newer calculation started meanwhile
  const after = useApp.getState().rate
  useApp.getState().set({
    alts: {
      for: main,
      list: priced,
      loading: false,
      points: before != null && after != null ? Math.max(0, before - after) : null,
    },
  })
  useApp.getState().bump()
}
