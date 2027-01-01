// Run with `npm test` (Node's own test runner, which strips the TypeScript types).
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {barStart, barUnit, chartBars, chartRange} from './period.ts';

const values = (entries: [string, number][]) => new Map(entries);

test('a bar per day up to 120 days, per week up to two years, per month above', () => {
  assert.equal(barUnit(7), 'day');
  assert.equal(barUnit(90), 'day');
  assert.equal(barUnit(120), 'day');
  assert.equal(barUnit(121), 'week');
  assert.equal(barUnit(730), 'week');
  assert.equal(barUnit(731), 'month');
});

test('weeks start on Monday, months on the 1st', () => {
  assert.equal(barStart('2027-01-01', 'week'), '2026-12-28'); // a Friday
  assert.equal(barStart('2026-12-28', 'week'), '2026-12-28'); // a Monday
  assert.equal(barStart('2027-01-03', 'week'), '2026-12-28'); // a Sunday
  assert.equal(barStart('2026-03-12', 'month'), '2026-03-01');
  assert.equal(barStart('2026-03-12T00:00:00.000Z', 'day'), '2026-03-12');
});

test('per day: one bar per day of the period, zero on days without data', () => {
  const {unit, bars} = chartBars(values([['2026-12-30', 3]]), '2026-12-29', '2026-12-31');
  assert.equal(unit, 'day');
  assert.deepEqual(bars, [
    {day: '2026-12-29', value: 0},
    {day: '2026-12-30', value: 3},
    {day: '2026-12-31', value: 0},
  ]);
});

test('per week: the days of each week add up, the first week may start before the first day', () => {
  const first = '2026-06-03'; // a Wednesday, 212 days before the last
  const {unit, bars} = chartBars(
    values([
      [first, 1],
      ['2026-06-07', 2], // Sunday, same week
      ['2026-06-08', 5], // Monday, next week
      ['2026-12-31', 4],
    ]),
    first,
    '2026-12-31',
  );
  assert.equal(unit, 'week');
  assert.deepEqual(bars[0], {day: '2026-06-01', value: 3});
  assert.deepEqual(bars[1], {day: '2026-06-08', value: 5});
  assert.deepEqual(bars[bars.length - 1], {day: '2026-12-28', value: 4});
  assert.equal(bars.length, 31);
  assert.equal(bars.reduce((s, b) => s + b.value, 0), 12);
});

test('per month above two years', () => {
  const {unit, bars} = chartBars(
    values([
      ['2024-11-20', 1],
      ['2024-11-30', 1],
      ['2026-12-01', 7],
    ]),
    '2024-11-20',
    '2027-01-01',
  );
  assert.equal(unit, 'month');
  assert.equal(bars.length, 27); // Nov 2024 .. Jan 2027
  assert.deepEqual(bars[0], {day: '2024-11-01', value: 2});
  assert.deepEqual(bars[25], {day: '2026-12-01', value: 7});
});

test('the chart covers the last days of the period, or all days since the first with data', () => {
  assert.deepEqual(chartRange(7, '2020-01-01', '2027-01-01'), {first: '2026-12-26', last: '2027-01-01'});
  const month = chartRange(30, null, '2027-01-01');
  assert.equal(chartBars(new Map(), month.first, month.last).bars.length, 30);
  assert.deepEqual(chartRange('all', '2025-08-19', '2027-01-01'), {first: '2025-08-19', last: '2027-01-01'});
  // No data yet: just today.
  assert.deepEqual(chartRange('all', null, '2027-01-01'), {first: '2027-01-01', last: '2027-01-01'});
});
