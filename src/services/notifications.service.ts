import {BindingScope, injectable, service} from '@loopback/core';
import {HttpErrors} from '@loopback/rest';
import {DbService} from './db.service';

/**
 * What a notification or one of its buttons opens in the app. The app keeps the same list
 * (app.organicmaps.syria.messages.MessageTarget): a target it does not know opens the map. `value` says what the
 * admin gives with it. `since` is the first app version that has the target (null: the first version with app
 * messages).
 */
export const NOTIFICATION_TARGETS = {
  map: {value: 'none'},
  place: {value: 'place'},
  search: {value: 'text'},
  category: {value: 'category'},
  download_maps: {value: 'none'},
  update_maps: {value: 'none'},
  recording: {value: 'none'},
  my_trips: {value: 'none'},
  my_places: {value: 'none'},
  incoming_places: {value: 'none'},
  send_to_devices: {value: 'none'},
  settings: {value: 'none'},
  battery_setting: {value: 'none'},
  notification_settings: {value: 'none'},
  sign_in: {value: 'none'},
  account: {value: 'none'},
  about: {value: 'none'},
  version_history: {value: 'none'},
  app_update: {value: 'none'},
  privacy: {value: 'none'},
  website_page: {value: 'path'},
  web_link: {value: 'url'},
} as const;
export type TargetKey = keyof typeof NOTIFICATION_TARGETS;
/** Search categories the app has a chip for (SyriaSearchCategories). */
export const NOTIFICATION_CATEGORIES = [
  'fuel',
  'bakery',
  'pharmacy',
  'hospital',
  'restaurant',
  'atm',
  'exchange',
  'mosque',
  'hotel',
  'car_repair',
] as const;

/** A recording is never interrupted by a message that is not about it. */
export const RECORDING_TARGETS: TargetKey[] = ['recording', 'my_trips', 'battery_setting'];

export interface Action {
  target: TargetKey;
  value?: string;
  lat?: number;
  lon?: number;
}
export interface Button extends Action {
  labelAr: string;
  labelEn?: string;
}
export type SignIn = 'phone' | 'telegram' | 'pin' | 'anonymous' | 'none';
export interface Audience {
  audience?: 'everyone' | 'users';
  userIds?: string[];
  signIn?: SignIn[];
}
export interface NotificationInput {
  requestId: string;
  titleAr: string;
  titleEn?: string;
  bodyAr: string;
  bodyEn?: string;
  tap: Action;
  buttons?: Button[];
  audience?: Audience;
  rules?: Record<string, unknown>;
  sendAt?: string;
  expiresAt?: string;
}

export const DEFAULT_LIFETIME_DAYS = 7;
const TIME_ZONE = 'Asia/Damascus';
/** No notification shows between 22:00 and 08:00 in Damascus: they wait until the morning. */
export const QUIET_FROM_HOUR = 22;
export const QUIET_UNTIL_HOUR = 8;

/** The hour in Damascus at [time]. */
export function damascusHour(time: Date): number {
  return Number(new Intl.DateTimeFormat('en-GB', {timeZone: TIME_ZONE, hour: '2-digit', hourCycle: 'h23'}).format(time));
}

export const isQuietHour = (time: Date): boolean => {
  const hour = damascusHour(time);
  return hour >= QUIET_FROM_HOUR || hour < QUIET_UNTIL_HOUR;
};

const RELEASE_RE = /^\d{4}\.\d{2}\.\d{2}-\d+$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** The phone rules the app understands, with a check of each value. Unknown rules are refused. */
const RULES: Record<string, (v: unknown) => boolean> = {
  installedAfter: v => typeof v === 'string' && DATE_RE.test(v),
  installedBefore: v => typeof v === 'string' && DATE_RE.test(v),
  installedWithinDays: v => Number.isInteger(v) && (v as number) > 0,
  notOpenedForDays: v => Number.isInteger(v) && (v as number) > 0,
  battery: v => v === 'unrestricted' || v === 'limited',
  appOlderThan: v => typeof v === 'string' && RELEASE_RE.test(v),
  builds: v => Array.isArray(v) && v.length > 0 && v.every(b => b === 'play' || b === 'apk' || b === 'huawei'),
  mapOutdated: v => v === true,
  tripsNever: v => v === true,
  tripsAtLeast: v => Number.isInteger(v) && (v as number) > 0,
  recordingNow: v => v === true,
  androidMin: v => Number.isInteger(v) && (v as number) >= 21,
  androidMax: v => Number.isInteger(v) && (v as number) >= 21,
  modelContains: v => typeof v === 'string' && v.trim().length > 0 && v.length <= 40,
  carScreen: v => v === true,
  language: v => v === 'ar' || v === 'en',
};

function checkAction(a: Action, where: string): Action {
  const kind = NOTIFICATION_TARGETS[a.target]?.value;
  if (!kind) throw new HttpErrors.UnprocessableEntity(`${where}: unknown target ${a.target}`);
  const value = a.value?.trim() ?? '';
  const need = (ok: boolean, what: string) => {
    if (!ok) throw new HttpErrors.UnprocessableEntity(`${where}: ${a.target} needs ${what}`);
  };
  switch (kind) {
    case 'none':
      return {target: a.target};
    case 'place':
      need(
        typeof a.lat === 'number' && typeof a.lon === 'number' && Math.abs(a.lat) <= 90 && Math.abs(a.lon) <= 180,
        'coordinates',
      );
      return {target: a.target, lat: a.lat, lon: a.lon, ...(value ? {value} : {})};
    case 'text':
      need(value.length > 0 && value.length <= 100, 'a search text');
      return {target: a.target, value};
    case 'category':
      need((NOTIFICATION_CATEGORIES as readonly string[]).includes(value), 'one of the search categories');
      return {target: a.target, value};
    case 'path':
      need(/^\/[\w\-./#?=&%]*$/.test(value) && !value.startsWith('//'), 'a path of the website starting with /');
      return {target: a.target, value};
    case 'url': {
      let ok = false;
      try {
        ok = new URL(value).protocol === 'https:';
      } catch {
        ok = false;
      }
      need(ok, 'an https link');
      return {target: a.target, value};
    }
  }
}

/** Checks a notification from the dashboard and gives it in its stored shape. */
export function checkNotification(input: NotificationInput, now = new Date()) {
  const text = (s: string | undefined, max: number, what: string, required: boolean) => {
    const v = (s ?? '').trim();
    if (required && !v) throw new HttpErrors.UnprocessableEntity(`${what} is required`);
    if (v.length > max) throw new HttpErrors.UnprocessableEntity(`${what} is longer than ${max} characters`);
    return v;
  };
  const buttons = input.buttons ?? [];
  if (buttons.length > 2) throw new HttpErrors.UnprocessableEntity('At most two buttons');
  const rules = input.rules ?? {};
  for (const [k, v] of Object.entries(rules)) {
    if (!RULES[k]) throw new HttpErrors.UnprocessableEntity(`Unknown phone rule ${k}`);
    if (!RULES[k](v)) throw new HttpErrors.UnprocessableEntity(`Invalid value for the phone rule ${k}`);
  }
  const audience = checkAudience(input.audience ?? {});
  const sendAt = input.sendAt ? new Date(input.sendAt) : now;
  if (isNaN(sendAt.getTime())) throw new HttpErrors.UnprocessableEntity('Invalid send time');
  const expiresAt = input.expiresAt
    ? new Date(input.expiresAt)
    : new Date(Math.max(sendAt.getTime(), now.getTime()) + DEFAULT_LIFETIME_DAYS * 86_400_000);
  if (isNaN(expiresAt.getTime()) || expiresAt <= sendAt || expiresAt <= now)
    throw new HttpErrors.UnprocessableEntity('The notification must still be valid after it is sent');
  return {
    titleAr: text(input.titleAr, 80, 'The Arabic title', true),
    titleEn: text(input.titleEn, 80, 'The English title', false),
    bodyAr: text(input.bodyAr, 400, 'The Arabic text', true),
    bodyEn: text(input.bodyEn, 400, 'The English text', false),
    tap: checkAction(input.tap, 'Tap'),
    buttons: buttons.map((b, i) => ({
      ...checkAction(b, `Button ${i + 1}`),
      labelAr: text(b.labelAr, 30, `The Arabic label of button ${i + 1}`, true),
      labelEn: text(b.labelEn, 30, `The English label of button ${i + 1}`, false),
    })),
    audience,
    rules,
    sendAt,
    expiresAt,
  };
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SIGN_INS: SignIn[] = ['phone', 'telegram', 'pin', 'anonymous', 'none'];

export function checkAudience(a: Audience): Required<Audience> {
  const audience = a.audience ?? 'everyone';
  if (audience !== 'everyone' && audience !== 'users') throw new HttpErrors.UnprocessableEntity('Unknown audience');
  const userIds = audience === 'users' ? (a.userIds ?? []) : [];
  if (audience === 'users' && (userIds.length === 0 || userIds.length > 1000 || !userIds.every(id => UUID_RE.test(id))))
    throw new HttpErrors.UnprocessableEntity('Choose between 1 and 1000 users');
  const signIn = a.signIn ?? [];
  if (!signIn.every(s => SIGN_INS.includes(s))) throw new HttpErrors.UnprocessableEntity('Unknown sign-in');
  return {audience, userIds, signIn};
}

/**
 * SQL condition: the user `u` (alias) matches the audience [a], an SQL jsonb expression (a column, or a parameter
 * cast to jsonb). Blocked users never match.
 */
export const audienceSql = (a: string) => `
  u.status = 'active'
  AND ((${a} ->> 'audience') IS DISTINCT FROM 'users' OR u.id::text IN (SELECT jsonb_array_elements_text(${a} -> 'userIds')))
  AND (jsonb_array_length(COALESCE(${a} -> 'signIn', '[]')) = 0
       OR (${a} -> 'signIn' ? 'anonymous' AND u.anonymous)
       OR (${a} -> 'signIn' ? 'pin' AND u.pin_hash IS NOT NULL)
       OR (${a} -> 'signIn' ? 'phone' AND EXISTS (SELECT 1 FROM auth_identities i WHERE i.user_id = u.id AND i.provider = 'phone'))
       OR (${a} -> 'signIn' ? 'telegram' AND EXISTS (SELECT 1 FROM auth_identities i WHERE i.user_id = u.id AND i.provider = 'telegram')))`;

/** Whether installs that never signed in get it (they ask without an account). */
export function reachesSignedOut(a: Required<Audience>): boolean {
  return a.audience === 'everyone' && (a.signIn.length === 0 || a.signIn.includes('none'));
}

interface NotificationRow {
  id: string;
  title_ar: string;
  title_en: string;
  body_ar: string;
  body_en: string;
  tap: Action;
  buttons: Button[];
  rules: Record<string, unknown>;
  send_at: Date;
  expires_at: Date;
}

/** The notification as the app receives it. */
export const forApp = (r: NotificationRow) => ({
  id: r.id,
  title: {ar: r.title_ar, en: r.title_en},
  body: {ar: r.body_ar, en: r.body_en},
  tap: r.tap,
  buttons: r.buttons,
  rules: r.rules,
  sentAt: r.send_at,
  expiresAt: r.expires_at,
});

export const COUNT_KINDS = ['received', 'shown', 'tap', 'button1', 'button2', 'not_matching', 'notifications_off'];

@injectable({scope: BindingScope.SINGLETON})
export class NotificationsService {
  constructor(@service(DbService) private db: DbService) {}

  /** The time the app's requests are answered at (tests set a day time, away from the quiet hours). */
  clock: () => Date = () => new Date();

  /**
   * The notifications an install may show now: sent, not expired, not cancelled, for this user (or for installs
   * without an account when [userId] is null). Nothing during the quiet hours.
   */
  async forInstall(userId: string | null, now = this.clock()) {
    if (isQuietHour(now)) return {notifications: [], quietUntilHour: QUIET_UNTIL_HOUR};
    const active = `n.cancelled_at IS NULL AND n.send_at <= $1 AND n.expires_at > $1`;
    const rows = userId
      ? await this.db.query<NotificationRow>(
          `SELECT n.* FROM notifications n JOIN users u ON u.id = $2
           WHERE ${active}
             AND (CASE WHEN n.test THEN u.id = n.created_by ELSE ${audienceSql('n.audience')} END)
           ORDER BY n.send_at`,
          [now, userId],
        )
      : await this.db.query<NotificationRow>(
          `SELECT n.* FROM notifications n
           WHERE ${active} AND NOT n.test AND COALESCE(n.audience ->> 'audience', 'everyone') = 'everyone'
             AND (jsonb_array_length(COALESCE(n.audience -> 'signIn', '[]')) = 0 OR n.audience -> 'signIn' ? 'none')
           ORDER BY n.send_at`,
          [now],
        );
    return {notifications: rows.map(forApp), quietUntilHour: null};
  }

  /** Counts sent by the app; shown ones of a signed-in device are kept for the dashboard's daily warning. */
  async addCounts(
    events: {id: string; kind: string}[],
    device: {userId: string; deviceId: string} | null,
  ): Promise<void> {
    for (const e of events) {
      if (!UUID_RE.test(e.id) || !COUNT_KINDS.includes(e.kind)) continue;
      await this.db.query(
        `INSERT INTO notification_counts (notification_id, kind, count)
         SELECT id, $2, 1 FROM notifications WHERE id = $1
         ON CONFLICT (notification_id, kind) DO UPDATE SET count = notification_counts.count + 1`,
        [e.id, e.kind],
      );
      if (device && e.kind === 'shown') {
        await this.db.query(
          `INSERT INTO notification_deliveries (notification_id, device_id, user_id)
           SELECT n.id, d.id, d.user_id FROM notifications n, devices d
           WHERE n.id = $1 AND d.id = $2 AND d.user_id = $3
           ON CONFLICT DO NOTHING`,
          [e.id, device.deviceId, device.userId],
        );
      }
    }
  }

  /**
   * Who a notification would reach, before it is sent: users and their devices seen in the last 30 days, users who
   * already got a notification in the last day, and whether installs without an account get it too.
   */
  async reach(audience: Required<Audience>) {
    const row = await this.db.one<{users: number; devices: number; got_one_today: number}>(
      `SELECT count(DISTINCT u.id)::int AS users,
              count(d.id) FILTER (WHERE GREATEST(d.last_seen_at, d.last_sync_at) > now() - interval '30 days')::int AS devices,
              count(DISTINCT u.id) FILTER (WHERE EXISTS (
                SELECT 1 FROM notification_deliveries x WHERE x.user_id = u.id AND x.shown_at > now() - interval '1 day'))::int
                AS got_one_today
       FROM users u LEFT JOIN devices d ON d.user_id = u.id
       WHERE ${audienceSql('$1::jsonb')}`,
      [JSON.stringify(audience)],
    );
    return {...row!, signedOut: reachesSignedOut(audience)};
  }
}
