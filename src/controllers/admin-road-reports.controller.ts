import {authenticate} from '@loopback/authentication';
import {inject, service} from '@loopback/core';
import {del, get, HttpErrors, param} from '@loopback/rest';
import {SecurityBindings, securityId, UserProfile} from '@loopback/security';
import {requireAdmin} from '../auth/jwt.strategy';
import {DbService} from '../services/db.service';
import {ROAD_REPORT_TYPES} from '../services/road-reports.rules';
import {PERIOD_START, statsDays} from '../services/stats-period';
import {UserService} from '../services/user.service';

const clamp = (v: number | undefined, def: number, max: number) => Math.min(Math.max(v ?? def, 1), max);
// An active report past its time is expired, before the daily job marks it.
const STATUS = `CASE WHEN r.status = 'active' AND r.expires_at <= now() THEN 'expired' ELSE r.status END`;
const STATUSES = ['active', 'expired', 'removed', 'late', 'merged'];

/** Road reports in the dashboard: map and list, the answers of each, removing one, statistics. */
@authenticate('jwt')
export class AdminRoadReportsController {
  constructor(
    @inject(SecurityBindings.USER) private profile: UserProfile,
    @service(DbService) private db: DbService,
    @service(UserService) private users: UserService,
  ) {
    requireAdmin(profile);
  }

  @get('/admin/road-reports')
  async list(
    @param.query.string('type') type?: string,
    @param.query.string('status') status?: string,
    @param.query.dateTime('from') from?: Date,
    @param.query.dateTime('to') to?: Date,
    @param.query.integer('limit') limit?: number,
    @param.query.integer('offset') offset?: number,
  ) {
    if (type && !(ROAD_REPORT_TYPES as readonly string[]).includes(type))
      throw new HttpErrors.BadRequest('Unknown type');
    if (status && !STATUSES.includes(status)) throw new HttpErrors.BadRequest('Unknown status');
    const where = `($1::text IS NULL OR r.type = $1) AND ($2::text IS NULL OR ${STATUS} = $2)
      AND ($3::timestamptz IS NULL OR r.created_at >= $3) AND ($4::timestamptz IS NULL OR r.created_at < $4)`;
    const params = [type ?? null, status ?? null, from ?? null, to ?? null];
    const items = await this.db.query(
      `SELECT r.id, r.type, r.lat, r.lon, r.accuracy_m AS accuracy, r.bearing, r.speed_kmh AS speed,
              r.other_side AS "otherSide", r.navigating, r.note, r.reported_at AS "reportedAt",
              r.created_at AS "createdAt", ${STATUS} AS status, r.merged_into AS "mergedInto",
              r.removed_by AS "removedBy", r.confirmations, r.denials, r.last_confirmed_at AS "lastConfirmedAt",
              r.expires_at AS "expiresAt", r.ended_at AS "endedAt",
              u.id AS "userId", u.phone_e164 AS phone, u.display_name AS "userName", u.anonymous,
              u.status AS "userStatus"
       FROM road_reports r JOIN users u ON u.id = r.user_id
       WHERE ${where} ORDER BY r.created_at DESC LIMIT $5 OFFSET $6`,
      [...params, clamp(limit, 100, 1000), Math.max(offset ?? 0, 0)],
    );
    const total = await this.db.one<{n: number}>(
      `SELECT count(*)::int AS n FROM road_reports r WHERE ${where}`,
      params,
    );
    return {items, total: total?.n ?? 0};
  }

  /** The answers of the drivers who passed it, with who answered (admins only). */
  @get('/admin/road-reports/{id}/answers')
  async answers(@param.path.string('id') id: string) {
    return this.db.query(
      `SELECT a.still_there AS "stillThere", a.lat, a.lon, a.created_at AS "createdAt", u.id AS "userId",
              u.phone_e164 AS phone, u.display_name AS "userName", u.anonymous
       FROM road_report_answers a JOIN users u ON u.id = a.user_id WHERE a.report_id = $1 ORDER BY a.created_at`,
      [id],
    );
  }

  /** Takes a report off the map; it stays in the statistics. */
  @del('/admin/road-reports/{id}')
  async remove(@param.path.string('id') id: string) {
    const row = await this.db.one(
      `UPDATE road_reports SET status = 'removed', removed_by = 'admin', ended_at = now()
       WHERE id = $1 AND status = 'active' RETURNING id`,
      [id],
    );
    if (!row) throw new HttpErrors.NotFound('No active report with this id');
    await this.users.logEvent(this.profile[securityId], null, 'admin_road_report_remove', {report: id});
    return {removed: true};
  }

  /** Reports per type and day, the users whose reports are often denied, and the first day with reports. */
  @get('/admin/road-reports/stats')
  async stats(@param.query.string('days') days?: string) {
    const span = statsDays(days);
    const perDay = await this.db.query<{day: string; type: string; n: number}>(
      `SELECT to_char(date_trunc('day', created_at), 'YYYY-MM-DD') AS day, type, count(*)::int AS n
       FROM road_reports WHERE created_at > ${PERIOD_START} AND status <> 'merged'
       GROUP BY 1, 2 ORDER BY 1, 2`,
      [span],
    );
    const perType = await this.db.query(
      `SELECT r.type, count(*)::int AS reports, sum(r.confirmations)::int AS confirmations,
              sum(r.denials)::int AS denials,
              count(*) FILTER (WHERE r.removed_by = 'answers')::int AS "removedByAnswers"
       FROM road_reports r WHERE r.created_at > ${PERIOD_START} AND r.status <> 'merged'
       GROUP BY 1 ORDER BY 2 DESC`,
      [span],
    );
    // At least 3 reports, and more denials than confirmations on most of them.
    const denied = await this.db.query(
      `SELECT u.id AS "userId", u.phone_e164 AS phone, u.display_name AS "userName", u.anonymous,
              u.status AS "userStatus", count(*)::int AS reports,
              count(*) FILTER (WHERE r.denials > r.confirmations)::int AS denied
       FROM road_reports r JOIN users u ON u.id = r.user_id
       WHERE r.created_at > ${PERIOD_START} AND r.status <> 'late'
       GROUP BY u.id HAVING count(*) >= 3 AND count(*) FILTER (WHERE r.denials > r.confirmations) * 2 > count(*)
       ORDER BY denied DESC LIMIT 50`,
      [span],
    );
    // The first day with reports in the period (perDay is in day order), for "since 12 March 2026".
    return {perDay, perType, denied, since: perDay[0]?.day ?? null};
  }
}
