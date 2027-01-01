// The period of the dashboard statistics and the bars of the daily chart. No React here, so that `npm test`
// (Node's test runner) can check it.
import {addDays} from '../i18n/time.ts';

/** Days, or all the data kept ("since the start"). Sent to the API as `days`. */
export type Period = 7 | 30 | 90 | 'all';
export const PERIODS: Period[] = [7, 30, 90, 'all'];

export type BarUnit = 'day' | 'week' | 'month';
/** A chart over more days than this has a bar per week. */
export const WEEKLY_ABOVE = 120;
/** A chart over more days than this (two years) has a bar per month. */
export const MONTHLY_ABOVE = 730;

const dayNumber = (day: string) => Date.parse(`${day.slice(0, 10)}T00:00:00Z`) / 86_400_000;

export const barUnit = (days: number): BarUnit =>
  days > MONTHLY_ABOVE ? 'month' : days > WEEKLY_ABOVE ? 'week' : 'day';

/** The first day of the bar that holds the day: itself, the Monday of its week, or the 1st of its month. */
export function barStart(day: string, unit: BarUnit): string {
  if (unit === 'month') return `${day.slice(0, 7)}-01`;
  if (unit === 'day') return day.slice(0, 10);
  const weekday = (new Date(`${day.slice(0, 10)}T00:00:00Z`).getUTCDay() + 6) % 7; // Monday 0
  return addDays(day.slice(0, 10), -weekday);
}

/**
 * The chart's bars from [first] to [last] (yyyy-mm-dd, both included), per day, week or month by the length, with
 * the values of the days added up; zero where there is no data, so gaps show as gaps. Each bar is named by its
 * first day (the first bar may start before [first]).
 */
export function chartBars(values: Map<string, number>, first: string, last: string) {
  const from = first > last ? last : first;
  const unit = barUnit(dayNumber(last) - dayNumber(from) + 1);
  const bars: {day: string; value: number}[] = [];
  for (let day = from; day <= last; day = addDays(day, 1)) {
    const start = barStart(day, unit);
    if (bars[bars.length - 1]?.day !== start) bars.push({day: start, value: 0});
    bars[bars.length - 1].value += values.get(day) ?? 0;
  }
  return {unit, bars};
}

/** The first and last day of the chart: the last [period] days, or from the first day with data for all time. */
export function chartRange(period: Period, since: string | null | undefined, today: string) {
  if (period !== 'all') return {first: addDays(today, 1 - period), last: today};
  return {first: since && since < today ? since.slice(0, 10) : today, last: today};
}
