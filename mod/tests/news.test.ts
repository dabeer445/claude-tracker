import { expect, test } from 'claude-code/testing'

import type { View } from '../types'
import { newsItems, toAnnounce, wakeText } from '../hooks/news'

const view = (stream: Partial<NonNullable<View['stream']>>): View => ({
  user: 'Sam', repoPath: '/r', repo: 'r', branch: 'b', worktree: null, candidates: [], others: [], text: '',
  stream: { id: 'ws', title: 'WS', goal: 'g', status: 'active', ...stream },
})

test('answered-but-not-acted decisions and failed tests are news; open or acted ones are not', async () => {
  const items = newsItems(view({
    decisions: [
      { id: 'D-1', question: 'q1', answer: 'B', answeredAt: 't1' },
      { id: 'D-2', question: 'q2', answer: null },
      { id: 'D-3', question: 'q3', answer: 'A', answeredAt: 't2', actedOn: true },
      { id: 'D-4', question: 'q4', answer: 'A', answeredAt: 't4', via: { from: 'chat', quote: 'A' } },
    ],
    tasks: [{ id: 'T1', title: 'x', status: 'done', verify: { status: 'failed', note: 'broke', at: 't3' } }],
  }))
  expect(items.map(i => i.key)).toEqual(['ws:t:T1:t3', 'ws:d:D-1:t1'])
  expect(wakeText('ws', items, 'Sam')).toContain('D-1 (q1): B')
  expect(wakeText('ws', items, 'Sam')).toContain('Sam just responded')
})

test('news is held one check, then sent once, together', async () => {
  const a = { key: 'a', line: 'a' }
  const b = { key: 'b', line: 'b' }
  const first = toAnnounce([a], [], [])
  expect(first.send).toEqual([])
  const second = toAnnounce([a, b], [], first.held)
  expect(second.send).toEqual([])
  const third = toAnnounce([a, b], [], second.held)
  expect(third.send.map(i => i.key)).toEqual(['a', 'b'])
  expect(toAnnounce([a, b], ['a', 'b'], third.held).send).toEqual([])
})
