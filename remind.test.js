// node --test ~/.claude/tracker/remind.test.js
const test = require('node:test');
const assert = require('node:assert');
const { pendingItems, shouldRing, summary } = require('./remind');

const MIN = 60_000;
const streams = [
  { id: 'a', title: 'A', status: 'active',
    decisions: [{ id: 'D-1', answer: null }, { id: 'D-2', answer: 'B' }],
    tasks: [{ id: 'T1', children: [{ id: 'T1.1', status: 'done', verify: { status: 'needed' } }] }] },
  { id: 'b', title: 'B', status: 'done', decisions: [{ id: 'D-3', answer: null }], tasks: [] },
];
const fresh = () => ({ times: 0, last: 0, seen: new Set() });
const item = (key, stream = 'A', kind = 'decide') => ({ key, stream, kind });

test('only unanswered decisions and needed tests in unfinished streams are pending', () => {
  assert.deepStrictEqual(pendingItems(streams).map((i) => i.key), ['a:d:D-1', 'a:t:T1.1']);
});

test('many items share one schedule: rings at once, then after 1, 2, 3, 5 minutes', () => {
  const items = [item('x'), item('y', 'B'), item('z', 'C', 'test')];
  const state = fresh();
  const ringsAt = [];
  for (let m = 0; m <= 12; m += 0.25) if (shouldRing(items, state, m * MIN)) ringsAt.push(m);
  assert.deepStrictEqual(ringsAt, [0, 1, 3, 6, 11]);
});

test('a new item rings at once and restarts the schedule; answering one does not ring', () => {
  const state = fresh();
  shouldRing([item('x')], state, 0);
  assert.strictEqual(shouldRing([], state, 0.5 * MIN) || shouldRing([item('x')], state, 0.6 * MIN), true, 'x is new again after a reset');
  assert.strictEqual(shouldRing([item('x'), item('y')], state, 0.7 * MIN), true, 'y is new');
  assert.strictEqual(shouldRing([item('y')], state, 0.8 * MIN), false, 'answering x is not news');
});

test('summary groups by workstream', () => {
  assert.strictEqual(summary([item('1'), item('2', 'A', 'test'), item('3', 'A', 'test'), item('4', 'B')]),
    'A: 1 to decide, 2 to test · B: 1 to decide');
});
