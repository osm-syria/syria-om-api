import {HttpErrors} from '@loopback/rest';

/**
 * The days a dashboard statistic covers, from the `days` query parameter: 30 when missing, 1..365 (out of range
 * values are clamped), or null for all the data kept ("all" or 0).
 */
export function statsDays(days: string | undefined): number | null {
  if (days === undefined || days === '') return 30;
  if (days === 'all') return null;
  if (!/^-?\d+$/.test(days)) throw new HttpErrors.BadRequest('days must be a number of days or "all"');
  const n = Number(days);
  return n === 0 ? null : Math.min(Math.max(n, 1), 365);
}

/** SQL: the start of the period, with the days (or null for no limit) in $1. */
export const PERIOD_START = `COALESCE(now() - make_interval(days => $1::int), '-infinity')`;
/** SQL: the first calendar day of the period, with the days (or null for no limit) in $1. */
export const PERIOD_FIRST_DAY = `(${PERIOD_START})::date`;
