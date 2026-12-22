import { describe, expect, it } from 'vitest'
import { questRec, questRows, type QuestLevels } from './questLevels'

const t: QuestLevels = {
  source: 'test',
  quests: {
    'Sweet Amber': [
      [48, 44, 40, 44, 1, 1],
      [53, 44, 40, 44, 5, 1],
    ],
    Both: [
      [1, 20, 15, 28, 3, 0],
      [2, 22, 15, 22, 1, 2],
    ],
  },
}

describe('quest levels', () => {
  it('keeps the faction and takes the last part of a same-named chain', () => {
    expect(questRows(t, 'Sweet Amber', 'H')).toEqual([])
    expect(questRec(t, 'Sweet Amber', 'A')).toEqual({ ql: 44, rl: 40, chainQl: 44, steps: 5 })
    expect(questRec(t, 'Both', 'H')).toEqual({ ql: 20, rl: 15, chainQl: 28, steps: 3 })
    expect(questRec(t, 'Nope', 'A')).toBeNull()
    expect(questRec(null, 'Both', 'A')).toBeNull()
  })
})
