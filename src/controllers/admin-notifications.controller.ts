import {authenticate} from '@loopback/authentication';
import {inject, service} from '@loopback/core';
import {del, get, HttpErrors, param, post, requestBody} from '@loopback/rest';
import {SecurityBindings, securityId, UserProfile} from '@loopback/security';
import {requireAdmin} from '../auth/jwt.strategy';
import {DbService} from '../services/db.service';
import {
  Audience,
  checkAudience,
  checkNotification,
  DEFAULT_LIFETIME_DAYS,
  NOTIFICATION_CATEGORIES,
  NOTIFICATION_TARGETS,
  NotificationInput,
  NotificationsService,
  QUIET_FROM_HOUR,
  QUIET_UNTIL_HOUR,
} from '../services/notifications.service';
import {json} from './schemas';

const clamp = (v: number | undefined, def: number, max: number) => Math.min(Math.max(v ?? def, 1), max);
const object = {type: 'object'} as const;

/** Notifications written in the dashboard: reach before sending, a test, sending, the list with counts, cancelling. */
@authenticate('jwt')
export class AdminNotificationsController {
  constructor(
    @inject(SecurityBindings.USER) private profile: UserProfile,
    @service(DbService) private db: DbService,
    @service(NotificationsService) private notifications: NotificationsService,
  ) {
    requireAdmin(profile);
  }

  /** The fixed lists the form chooses from, and the limits it explains. */
  @get('/admin/notifications/options')
  options() {
    return {
      targets: Object.entries(NOTIFICATION_TARGETS).map(([key, t]) => ({key, value: t.value, since: null})),
      categories: NOTIFICATION_CATEGORIES,
      defaultLifetimeDays: DEFAULT_LIFETIME_DAYS,
      quietHours: {from: QUIET_FROM_HOUR, until: QUIET_UNTIL_HOUR, timeZone: 'Asia/Damascus'},
    };
  }

  @post('/admin/notifications/reach')
  async reach(@requestBody(json({type: 'object', properties: {audience: object}})) body: {audience?: Audience}) {
    return this.notifications.reach(checkAudience(body.audience ?? {}));
  }

  /**
   * Sends a notification (at sendAt, or now). With `test`, only the devices of the admin who sends it get it, at
   * once and for a day. The same requestId twice gives the first notification back instead of a second one.
   */
  @post('/admin/notifications')
  async create(
    @requestBody(
      json({
        type: 'object',
        required: ['requestId', 'titleAr', 'bodyAr', 'tap'],
        properties: {
          requestId: {type: 'string', format: 'uuid'},
          titleAr: {type: 'string'},
          titleEn: {type: 'string'},
          bodyAr: {type: 'string'},
          bodyEn: {type: 'string'},
          tap: object,
          buttons: {type: 'array', items: object},
          audience: object,
          rules: object,
          sendAt: {type: 'string', format: 'date-time'},
          expiresAt: {type: 'string', format: 'date-time'},
          test: {type: 'boolean'},
        },
      }),
    )
    body: NotificationInput & {test?: boolean},
  ) {
    const me = this.profile[securityId];
    const n = checkNotification(
      body.test ? {...body, sendAt: undefined, expiresAt: new Date(Date.now() + 86_400_000).toISOString()} : body,
    );
    const row = await this.db.one<{id: string; created: boolean}>(
      `INSERT INTO notifications (request_id, title_ar, title_en, body_ar, body_en, tap, buttons, audience, rules,
                                  send_at, expires_at, test, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
       ON CONFLICT (request_id) DO UPDATE SET request_id = EXCLUDED.request_id
       RETURNING id, (xmax = 0) AS created`,
      [
        body.requestId,
        n.titleAr,
        n.titleEn,
        n.bodyAr,
        n.bodyEn,
        JSON.stringify(n.tap),
        JSON.stringify(n.buttons),
        JSON.stringify(body.test ? {audience: 'users', userIds: [me], signIn: []} : n.audience),
        JSON.stringify(n.rules),
        n.sendAt,
        n.expiresAt,
        !!body.test,
        me,
      ],
    );
    return {id: row!.id, created: row!.created};
  }

  @get('/admin/notifications')
  async list(@param.query.integer('limit') limit?: number, @param.query.integer('offset') offset?: number) {
    const rows = await this.db.query(
      `SELECT count(*) OVER ()::int AS total_count, n.id, n.title_ar AS "titleAr", n.title_en AS "titleEn",
              n.body_ar AS "bodyAr", n.body_en AS "bodyEn", n.tap, n.buttons, n.audience, n.rules,
              n.send_at AS "sendAt", n.expires_at AS "expiresAt", n.test, n.created_at AS "createdAt",
              n.cancelled_at AS "cancelledAt",
              CASE WHEN n.cancelled_at IS NOT NULL THEN 'cancelled' WHEN n.expires_at <= now() THEN 'expired'
                   WHEN n.send_at > now() THEN 'scheduled' ELSE 'active' END AS status,
              json_build_object('phone', u.phone_e164, 'name', u.display_name) AS "createdBy",
              COALESCE((SELECT json_object_agg(c.kind, c.count) FROM notification_counts c WHERE c.notification_id = n.id),
                       '{}') AS counts
       FROM notifications n LEFT JOIN users u ON u.id = n.created_by
       ORDER BY n.created_at DESC LIMIT $1 OFFSET $2`,
      [clamp(limit, 25, 200), Math.max(offset ?? 0, 0)],
    );
    return {
      items: rows.map(({total_count: _, ...r}: Record<string, unknown>) => r),
      total: (rows[0] as {total_count?: number} | undefined)?.total_count ?? 0,
    };
  }

  /** Stops a notification that has not reached everyone yet: installs that did not get it never will. */
  @post('/admin/notifications/{id}/cancel')
  async cancel(@param.path.string('id') id: string) {
    const row = await this.db.one<{id: string}>(
      `UPDATE notifications SET cancelled_at = now()
       WHERE id = $1 AND cancelled_at IS NULL AND expires_at > now() RETURNING id`,
      [id],
    );
    if (!row) throw new HttpErrors.Conflict('Already cancelled or expired');
    return {cancelled: true};
  }

  @get('/admin/notification-filters')
  async filterSets() {
    return this.db.query(
      `SELECT id, name, audience, rules, created_at AS "createdAt" FROM notification_filter_sets ORDER BY name`,
    );
  }

  @post('/admin/notification-filters')
  async saveFilterSet(
    @requestBody(
      json({
        type: 'object',
        required: ['name'],
        properties: {name: {type: 'string', minLength: 1, maxLength: 60}, audience: object, rules: object},
      }),
    )
    body: {name: string; audience?: Audience; rules?: Record<string, unknown>},
  ) {
    // The same checks as a notification, with a placeholder text.
    const n = checkNotification({
      requestId: '00000000-0000-0000-0000-000000000000',
      titleAr: '-',
      bodyAr: '-',
      tap: {target: 'map'},
      audience: body.audience,
      rules: body.rules,
    });
    return this.db.one(
      `INSERT INTO notification_filter_sets (name, audience, rules, created_by) VALUES ($1, $2, $3, $4)
       RETURNING id, name, audience, rules, created_at AS "createdAt"`,
      [body.name.trim(), JSON.stringify(n.audience), JSON.stringify(n.rules), this.profile[securityId]],
    );
  }

  @del('/admin/notification-filters/{id}', {responses: {'204': {description: 'Deleted'}}})
  async deleteFilterSet(@param.path.string('id') id: string): Promise<void> {
    await this.db.query('DELETE FROM notification_filter_sets WHERE id = $1', [id]);
  }
}
