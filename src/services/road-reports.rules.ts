/**
 * Rules of the road reports that do not need the database: how long each type lives, when a new report is the same
 * as an active one, and what an answer from a driver who passed does to a report.
 */

export const ROAD_REPORT_TYPES = [
  'jam',
  'accident',
  'closed',
  'works',
  'pothole',
  'flood',
  'object',
  'breakdown',
  'fuel_queue',
] as const;
export type RoadReportType = (typeof ROAD_REPORT_TYPES)[number];

const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

/** How long a report stays without a confirmation; each confirmation starts it again. */
export const ROAD_REPORT_TTL_MS: Record<RoadReportType, number> = {
  jam: 45 * MIN,
  accident: 2 * HOUR,
  closed: DAY,
  works: 3 * DAY,
  pothole: 30 * DAY,
  flood: 6 * HOUR,
  object: HOUR,
  breakdown: HOUR,
  fuel_queue: 3 * HOUR,
};

/** A report that reaches us later than this after it was made (the phone was offline) is not shown to others. */
export const LATE_AFTER_MS = 30 * MIN;
export const REPORTS_PER_HOUR = 10;
/** A new report of the same type this close, in the same direction, is the same report. */
export const MERGE_DISTANCE_M = 150;
export const SAME_DIRECTION_DEG = 45;
/** "No" answers in a row that remove a report. */
export const DENIALS_TO_REMOVE = 2;

/** Distance in metres between two points (haversine). */
export function distanceM(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad;
  const dLon = (lon2 - lon1) * rad;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.min(1, Math.sqrt(a)));
}

/** The difference between two bearings, 0 to 180 degrees. */
export function bearingDiff(a: number, b: number): number {
  const d = Math.abs((((a - b) % 360) + 360) % 360);
  return d > 180 ? 360 - d : d;
}

/** Same direction of travel; a report without a direction matches any direction. */
export function sameDirection(a: number | null | undefined, b: number | null | undefined): boolean {
  if (a == null || b == null) return true;
  return bearingDiff(a, b) <= SAME_DIRECTION_DEG;
}

export interface MergeCandidate {
  type: RoadReportType;
  lat: number;
  lon: number;
  bearing: number | null;
  otherSide: boolean;
}

/** Whether [incoming] is the same thing on the road as the active report [existing]. */
export function isSameReport(existing: MergeCandidate, incoming: MergeCandidate): boolean {
  if (existing.type !== incoming.type || existing.otherSide !== incoming.otherSide) return false;
  if (distanceM(existing.lat, existing.lon, incoming.lat, incoming.lon) > MERGE_DISTANCE_M) return false;
  return sameDirection(existing.bearing, incoming.bearing);
}

export interface ReportState {
  type: RoadReportType;
  status: 'active' | 'removed' | 'expired';
  confirmations: number;
  denials: number;
  denialsInRow: number;
  lastConfirmedAt: number;
  expiresAt: number;
}

/** A driver who passed answered "still there" ([yes]) or not, at [now]. */
export function applyAnswer(report: ReportState, yes: boolean, now: number): ReportState {
  if (yes) {
    return {
      ...report,
      confirmations: report.confirmations + 1,
      denialsInRow: 0,
      lastConfirmedAt: now,
      expiresAt: Math.max(report.expiresAt, now + ROAD_REPORT_TTL_MS[report.type]),
    };
  }
  const denialsInRow = report.denialsInRow + 1;
  return {
    ...report,
    denials: report.denials + 1,
    denialsInRow,
    status: denialsInRow >= DENIALS_TO_REMOVE ? 'removed' : report.status,
  };
}
