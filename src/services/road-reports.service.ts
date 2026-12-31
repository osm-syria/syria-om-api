import {BindingScope, injectable, service} from '@loopback/core';
import {HttpErrors} from '@loopback/rest';
import {PoolClient} from 'pg';
import {DbService} from './db.service';
import {
  applyAnswer,
  isSameReport,
  LATE_AFTER_MS,
  MERGE_DISTANCE_M,
  REPORTS_PER_HOUR,
  ReportState,
  ROAD_REPORT_TTL_MS,
  RoadReportType,
} from './road-reports.rules';

export interface RoadReportInput {
  id: string;
  type: RoadReportType;
  lat: number;
  lon: number;
  accuracy?: number;
  bearing?: number;
  speed?: number;
  otherSide?: boolean;
  navigating?: boolean;
  note?: string;
  reportedAt: string;
  deviceId?: string;
}

/** A report as other drivers see it: what, where, how sure; never who. */
export interface PublicRoadReport {
  id: string;
  type: RoadReportType;
  lat: number;
  lon: number;
  bearing: number | null;
  otherSide: boolean;
  createdAt: string;
  lastConfirmedAt: string;
  expiresAt: string;
  confirmations: number;
  /** Sent by this user (or merged with their report): they are not asked about it. */
  mine: boolean;
  answered: boolean;
}

/** The biggest box the app may ask for, in degrees (about 110 km). */
export const MAX_BOX_DEG = 1;
const MAX_LIST = 300;
const MAX_NOTE = 300;
// About MERGE_DISTANCE_M in degrees of latitude, to find merge candidates with the index first.
const MERGE_BOX_DEG = (MERGE_DISTANCE_M * 1.5) / 111000;

interface Row {
  id: string;
  user_id: string;
  type: RoadReportType;
  lat: number;
  lon: number;
  bearing: number | null;
  other_side: boolean;
  status: ReportState['status'] | 'late' | 'merged';
  confirmations: number;
  denials: number;
  denials_in_row: number;
  last_confirmed_at: Date;
  expires_at: Date;
}

const tooMany = () => {
  const err = new HttpErrors.TooManyRequests('Too many road reports, try again later');
  Object.assign(err, {code: 'too_many_reports'});
  return err;
};

@injectable({scope: BindingScope.SINGLETON})
export class RoadReportsService {
  constructor(@service(DbService) private db: DbService) {}

  /**
   * Stores a report of [userId]. The same id again changes nothing (a resend). A report of the same thing as an
   * active report is stored as merged into it and confirms it; one that reaches us late is stored, not shown.
   */
  async add(
    userId: string,
    input: RoadReportInput,
    now = Date.now(),
  ): Promise<{id: string; status: string; reportId: string}> {
    const existing = await this.db.one<{user_id: string; status: string; merged_into: string | null}>(
      `SELECT user_id, status, merged_into FROM road_reports WHERE id = $1`,
      [input.id],
    );
    if (existing) {
      if (existing.user_id !== userId) throw new HttpErrors.Conflict('This report id is already used');
      return {id: input.id, status: existing.status, reportId: existing.merged_into ?? input.id};
    }
    const recent = await this.db.one<{n: number}>(
      `SELECT count(*)::int AS n FROM road_reports WHERE user_id = $1 AND created_at > now() - interval '1 hour'`,
      [userId],
    );
    if ((recent?.n ?? 0) >= REPORTS_PER_HOUR) throw tooMany();

    const reportedAt = Math.min(Date.parse(input.reportedAt), now);
    const late = now - reportedAt > LATE_AFTER_MS;
    const bearing = input.bearing ?? null;
    const otherSide = input.otherSide ?? false;
    return this.db.tx(async c => {
      const target = late
        ? undefined
        : await this.mergeTarget(c, {type: input.type, lat: input.lat, lon: input.lon, bearing, otherSide});
      const status = late ? 'late' : target ? 'merged' : 'active';
      const ttl = ROAD_REPORT_TTL_MS[input.type];
      const inserted = await c.query(
        `INSERT INTO road_reports (id, user_id, device_id, type, lat, lon, accuracy_m, bearing, speed_kmh, other_side,
                                   navigating, note, reported_at, status, merged_into, last_confirmed_at, expires_at,
                                   ended_at)
         VALUES ($1, $2, (SELECT id FROM devices WHERE id = $3 AND user_id = $2), $4, $5, $6, $7, $8, $9, $10, $11,
                 $12, to_timestamp($13::float8 / 1000), $14::text, $15, to_timestamp($13::float8 / 1000),
                 to_timestamp(($13::float8 + $16::float8) / 1000),
                 CASE WHEN $14::text = 'active' THEN NULL ELSE now() END)
         ON CONFLICT (id) DO NOTHING`,
        [
          input.id,
          userId,
          input.deviceId ?? null,
          input.type,
          input.lat,
          input.lon,
          input.accuracy ?? null,
          bearing,
          input.speed ?? null,
          otherSide,
          input.navigating ?? false,
          input.note?.trim().slice(0, MAX_NOTE) || null,
          reportedAt,
          status,
          target?.id ?? null,
          ttl,
        ],
      );
      // Sent twice at once: the first one is stored.
      if (!inserted.rowCount) throw new HttpErrors.Conflict('This report id is already used');
      // Another driver saw it too: a confirmation, once per user.
      if (target && target.user_id !== userId) await this.answerIn(c, target, userId, true, input.lat, input.lon, now);
      return {id: input.id, status, reportId: target?.id ?? input.id};
    });
  }

  private async mergeTarget(c: PoolClient, incoming: Parameters<typeof isSameReport>[1]): Promise<Row | undefined> {
    const lonBox = MERGE_BOX_DEG / Math.cos((incoming.lat * Math.PI) / 180);
    const near = await c.query<Row>(
      `SELECT * FROM road_reports
       WHERE status = 'active' AND expires_at > now() AND type = $1
         AND lat BETWEEN $2::float8 - $4::float8 AND $2::float8 + $4::float8
         AND lon BETWEEN $3::float8 - $5::float8 AND $3::float8 + $5::float8
       ORDER BY created_at FOR UPDATE`,
      [incoming.type, incoming.lat, incoming.lon, MERGE_BOX_DEG, lonBox],
    );
    return near.rows.find(r =>
      isSameReport({type: r.type, lat: r.lat, lon: r.lon, bearing: r.bearing, otherSide: r.other_side}, incoming),
    );
  }

  /** The active reports in a box, nearest the newest first; [userId] tells which are theirs or answered. */
  async inBox(
    userId: string,
    box: {minLat: number; minLon: number; maxLat: number; maxLon: number},
  ): Promise<PublicRoadReport[]> {
    if (box.maxLat < box.minLat || box.maxLon < box.minLon) throw new HttpErrors.BadRequest('Empty box');
    if (box.maxLat - box.minLat > MAX_BOX_DEG || box.maxLon - box.minLon > MAX_BOX_DEG)
      throw new HttpErrors.BadRequest(`The box is larger than ${MAX_BOX_DEG} degree`);
    return this.db.query<PublicRoadReport>(
      `SELECT r.id, r.type, r.lat, r.lon, r.bearing, r.other_side AS "otherSide", r.created_at AS "createdAt",
              r.last_confirmed_at AS "lastConfirmedAt", r.expires_at AS "expiresAt", r.confirmations,
              (r.user_id = $5 OR EXISTS (SELECT 1 FROM road_reports m WHERE m.merged_into = r.id AND m.user_id = $5))
                AS mine,
              EXISTS (SELECT 1 FROM road_report_answers a WHERE a.report_id = r.id AND a.user_id = $5) AS answered
       FROM road_reports r
       WHERE r.status = 'active' AND r.expires_at > now()
         AND r.lat BETWEEN $1 AND $3 AND r.lon BETWEEN $2 AND $4
       ORDER BY r.last_confirmed_at DESC LIMIT ${MAX_LIST}`,
      [box.minLat, box.minLon, box.maxLat, box.maxLon, userId],
    );
  }

  /** A driver who passed the report answers whether it is still there. */
  async answer(
    reportId: string,
    userId: string,
    stillThere: boolean,
    lat?: number,
    lon?: number,
    now = Date.now(),
  ): Promise<{status: string; confirmations: number; denials: number}> {
    return this.db.tx(async c => {
      const report = (await c.query<Row>(`SELECT * FROM road_reports WHERE id = $1 FOR UPDATE`, [reportId])).rows[0];
      if (!report || report.status === 'late' || report.status === 'merged')
        throw new HttpErrors.NotFound('No such report');
      if (report.user_id === userId) throw new HttpErrors.UnprocessableEntity('This is your own report');
      if (report.status !== 'active' || report.expires_at.getTime() <= now) {
        return {status: report.status === 'active' ? 'expired' : report.status, confirmations: report.confirmations,
          denials: report.denials};
      }
      const state = await this.answerIn(c, report, userId, stillThere, lat ?? null, lon ?? null, now);
      if (!state) throw new HttpErrors.Conflict('Already answered');
      return {status: state.status, confirmations: state.confirmations, denials: state.denials};
    });
  }

  /** Records the answer and its effect on the report; undefined when this user already answered. */
  private async answerIn(
    c: PoolClient,
    report: Row,
    userId: string,
    yes: boolean,
    lat: number | null,
    lon: number | null,
    now: number,
  ): Promise<ReportState | undefined> {
    const added = await c.query(
      `INSERT INTO road_report_answers (report_id, user_id, still_there, lat, lon) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT DO NOTHING`,
      [report.id, userId, yes, lat, lon],
    );
    if (!added.rowCount) return undefined;
    const next = applyAnswer(
      {
        type: report.type,
        // Only active reports are answered.
        status: 'active',
        confirmations: report.confirmations,
        denials: report.denials,
        denialsInRow: report.denials_in_row,
        lastConfirmedAt: report.last_confirmed_at.getTime(),
        expiresAt: report.expires_at.getTime(),
      },
      yes,
      now,
    );
    await c.query(
      `UPDATE road_reports SET confirmations = $2, denials = $3, denials_in_row = $4,
              last_confirmed_at = to_timestamp($5::float8 / 1000), expires_at = to_timestamp($6::float8 / 1000),
              status = $7::text,
              removed_by = CASE WHEN $7 = 'removed' THEN 'answers' ELSE removed_by END,
              ended_at = CASE WHEN $7 = 'active' THEN NULL ELSE now() END
       WHERE id = $1`,
      [
        report.id,
        next.confirmations,
        next.denials,
        next.denialsInRow,
        next.lastConfirmedAt,
        next.expiresAt,
        next.status,
      ],
    );
    return next;
  }

  /** Ends the reports past their time; the lists already hide them, this keeps the statistics right. */
  async expire(): Promise<number> {
    const rows = await this.db.query(
      `UPDATE road_reports SET status = 'expired', ended_at = expires_at
       WHERE status = 'active' AND expires_at <= now() RETURNING id`,
    );
    return rows.length;
  }
}
