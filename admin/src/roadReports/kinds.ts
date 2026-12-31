import type {DailyStat, RoadReportStats, RoadReportType} from '../api/types';

/** In the app's order, with the app's emoji. */
export const ROAD_REPORT_TYPES: RoadReportType[] = [
  'jam',
  'accident',
  'closed',
  'works',
  'pothole',
  'flood',
  'object',
  'breakdown',
  'fuel_queue',
];

export const TYPE_EMOJI: Record<RoadReportType, string> = {
  jam: '🚗',
  accident: '💥',
  closed: '⛔',
  works: '🚧',
  pothole: '🕳️',
  flood: '🌊',
  object: '📦',
  breakdown: '🔧',
  fuel_queue: '⛽',
};

/** Reports per day of one type, or of all types ('' type), in the shape of the daily chart. */
export function reportsPerDay(perDay: RoadReportStats['perDay'], type: RoadReportType | ''): DailyStat[] {
  const byDay = new Map<string, number>();
  for (const r of perDay) if (!type || r.type === type) byDay.set(r.day, (byDay.get(r.day) ?? 0) + r.n);
  return [...byDay].map(([day, n]) => ({day, sessions: n, distance_m: 0, moving_time_s: 0, users: 0}));
}
