// Run with `npm test` (Node's own test runner, which strips the TypeScript types).
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {reportsPerDay, ROAD_REPORT_TYPES, TYPE_EMOJI} from './kinds.ts';

const perDay = [
  {day: '2026-12-30', type: 'jam' as const, n: 2},
  {day: '2026-12-30', type: 'accident' as const, n: 1},
  {day: '2026-12-31', type: 'jam' as const, n: 4},
];

test('all types add up per day', () => {
  assert.deepEqual(
    reportsPerDay(perDay, '').map(d => [d.day, d.sessions]),
    [
      ['2026-12-30', 3],
      ['2026-12-31', 4],
    ],
  );
});

test('one type counts only its reports', () => {
  assert.deepEqual(
    reportsPerDay(perDay, 'accident').map(d => [d.day, d.sessions]),
    [['2026-12-30', 1]],
  );
  assert.deepEqual(reportsPerDay(perDay, 'flood'), []);
});

test('every type has an emoji', () => {
  for (const type of ROAD_REPORT_TYPES) assert.ok(TYPE_EMOJI[type]);
});
