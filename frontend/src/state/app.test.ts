// Hub routing: every tool sits in exactly one hub, and old `#tab=` links (and `#hub=`) open the right tool.
import { beforeAll, describe, expect, it, vi } from 'vitest'

let app: typeof import('./app')
beforeAll(async () => {
  vi.stubGlobal('location', { hash: '' })
  app = await import('./app')
})

describe('hubs', () => {
  it('cover every tool exactly once', () => {
    const tools = app.HUBS.flatMap((h) => h.tools)
    expect([...tools].sort()).toEqual(app.TABS.map((t) => t.id).sort())
    expect(new Set(tools).size).toBe(tools.length)
  })
  it('map tools to their hub', () => {
    expect(app.hubOf('overview')).toBe('character')
    expect(app.hubOf('enchants')).toBe('character')
    expect(app.hubOf('legacy')).toBe('leveling')
    expect(app.hubOf('transmute')).toBe('alchemy')
    expect(app.hubOf('favor')).toBe('market')
    expect(app.hubOf('partyEnchants')).toBe('party')
  })
  it('read old and new links', () => {
    expect(app.tabFromHash('#tab=transmute')).toBe('transmute')
    expect(app.tabFromHash('#p=202&tab=watch&item=123')).toBe('watch')
    expect(app.tabFromHash('#tab=market')).toBe('sellers') // the old Market tab
    expect(app.tabFromHash('#hub=leveling')).toBe('estimator')
    expect(app.tabFromHash('#hub=party')).toBe('party')
    expect(app.tabFromHash('#tab=nope')).toBeNull()
    expect(app.tabFromHash('')).toBeNull()
  })
  it('open with the Character hub by default', () => {
    expect(app.useApp.getState().tab).toBe('overview')
  })
})
