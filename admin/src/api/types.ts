export interface Page<T> {
  items: T[];
  total: number;
}

export interface Totals {
  users: number;
  active_users_7d: number;
  devices: number;
  sessions: number;
  open_sessions: number;
  distance_m: number;
  moving_time_s: string | number;
  points: string | number;
  map_updates: number;
  last_sync_at: string | null;
}

export interface DailyStat {
  day: string;
  sessions: number;
  distance_m: number;
  moving_time_s: string | number;
  users: number;
}

/** Places sent between the devices of one account, and the bookmark lists kept on the server (counts only). */
export interface DevicePlacesStats {
  places_sent: number;
  senders: number;
  lists: number;
  list_users: number;
}

/** Trips by battery setting at their start (GET /admin/stats), for the app's "Unrestricted" notice. */
export interface BatteryStat {
  mode: 'unrestricted' | 'optimized' | 'restricted' | 'unknown';
  trips: number;
  /** Users whose latest trip over these days started with this setting. */
  users: number;
  trips_with_gaps: number;
  gaps: number;
  restarts: number;
}

/** Devices with the app and their releases (GET /admin/devices/versions), over the last 30 days. */
export interface DeviceVersions {
  /** The latest release per build, from the website's version.json. */
  latest: {google?: string; huawei?: string};
  active: number;
  total: number;
  /** Null when version.json could not be read. */
  onLatest: number | null;
  noVersion: number;
  /** Newest first; a null version is a device that never sent one. */
  versions: {version: string | null; devices: number}[];
}

/** What a notification or one of its buttons opens in the app, and what the admin gives with it. */
export type TargetKind = 'none' | 'place' | 'text' | 'category' | 'path' | 'url';
export interface NotificationTarget {
  key: string;
  value: TargetKind;
  /** The first app version that has it; null: the first version with app messages. */
  since: string | null;
}
export interface NotificationOptions {
  targets: NotificationTarget[];
  categories: string[];
  defaultLifetimeDays: number;
  quietHours: {from: number; until: number; timeZone: string};
}
export interface NotificationAction {
  target: string;
  value?: string;
  lat?: number;
  lon?: number;
}
export interface NotificationButton extends NotificationAction {
  labelAr: string;
  labelEn?: string;
}
export type SignIn = 'phone' | 'telegram' | 'pin' | 'anonymous' | 'none';
/** Filters the server checks. */
export interface NotificationAudience {
  audience?: 'everyone' | 'users';
  userIds?: string[];
  signIn?: SignIn[];
}
/** Filters checked on the phone; only the ones set are sent. */
export interface NotificationRules {
  installedAfter?: string;
  installedBefore?: string;
  installedWithinDays?: number;
  notOpenedForDays?: number;
  battery?: 'unrestricted' | 'limited';
  appOlderThan?: string;
  builds?: ('play' | 'apk' | 'huawei')[];
  mapOutdated?: true;
  tripsNever?: true;
  tripsAtLeast?: number;
  recordingNow?: true;
  androidMin?: number;
  androidMax?: number;
  modelContains?: string;
  carScreen?: true;
  language?: 'ar' | 'en';
}
export interface NotificationBody {
  requestId: string;
  titleAr: string;
  titleEn: string;
  bodyAr: string;
  bodyEn: string;
  tap: NotificationAction;
  buttons: NotificationButton[];
  audience: NotificationAudience;
  rules: NotificationRules;
  sendAt?: string;
  expiresAt?: string;
  test?: boolean;
}
export interface NotificationReach {
  users: number;
  devices: number;
  got_one_today: number;
  /** Installs that never signed in get it too (they cannot be counted). */
  signedOut: boolean;
}
export type NotificationStatus = 'scheduled' | 'active' | 'expired' | 'cancelled';
export type NotificationCountKind =
  | 'received'
  | 'shown'
  | 'tap'
  | 'button1'
  | 'button2'
  | 'not_matching'
  | 'notifications_off';
export interface SentNotification {
  id: string;
  titleAr: string;
  titleEn: string;
  bodyAr: string;
  bodyEn: string;
  tap: NotificationAction;
  buttons: NotificationButton[];
  audience: NotificationAudience;
  rules: NotificationRules;
  sendAt: string;
  expiresAt: string;
  test: boolean;
  createdAt: string;
  cancelledAt: string | null;
  status: NotificationStatus;
  createdBy: {phone: string | null; name: string | null};
  counts: Partial<Record<NotificationCountKind, number>>;
}
export interface NotificationFilterSet {
  id: string;
  name: string;
  audience: NotificationAudience;
  rules: NotificationRules;
  createdAt: string;
}

export interface ShareLinkStats {
  views: number;
  downloads: number;
  app_opens: number;
  installs: number;
}

/** The map data the app downloads and the last run of its weekly update (GET /admin/maps). */
export interface MapState {
  publishedVersion: number | null;
  publishedDate: string | null;
  lastRun: {
    ranAt: string;
    result: 'published' | 'up_to_date' | 'not_published' | 'error';
    upstreamVersion?: number;
    message?: string;
    newTypes?: string[];
  } | null;
  problem: 'failed' | 'not_published' | 'no_recent_run' | null;
}

export interface Stats {
  totals: Totals;
  daily: DailyStat[];
  shareLinks: ShareLinkStats;
  devicePlaces: DevicePlacesStats;
  battery: BatteryStat[];
  /** The first day (yyyy-mm-dd) with data in the period, null when there is none. */
  since: string | null;
}

export type UserStatus = 'active' | 'blocked';
export type Role = 'user' | 'admin';

export interface User {
  id: string;
  phone: string | null;
  displayName: string | null;
  role: Role;
  status: UserStatus;
  createdAt: string;
  lastSeenAt: string | null;
  phoneVerified: boolean;
  hasPin: boolean;
  anonymous?: boolean;
  stats: {sessions: number; distanceM: number; movingTimeS: number; devices: number; lastSessionAt: string | null};
}

export interface Device {
  id: string;
  flavor: string | null;
  model: string | null;
  osVersion: string | null;
  appVersion: string | null;
  createdAt: string;
  lastSeenAt: string | null;
  lastSyncAt: string | null;
}

export interface UserDetail extends User {
  devices: Device[];
}

/** The signed-in admin (GET /admin/me). */
export type Profile = Omit<User, 'stats'>;

/** POST /admin/users/{id}/password: the generated PIN or password, returned only when generated. */
export interface PasswordResult {
  kind: 'pin' | 'password';
  generated: string | null;
}

export type SessionStatus = 'active' | 'paused' | 'stopped';

export interface Session {
  id: string;
  userId: string;
  deviceId: string | null;
  status: SessionStatus;
  /** 'user' (Stop button) or 'not_moving' (auto stopped by the app); null for older apps and open trips. */
  stopReason: string | null;
  name: string | null;
  startedAt: string;
  endedAt: string | null;
  clientDistanceM: number | null;
  clientMovingTimeS: number | null;
  distanceM: number | null;
  movingTimeS: number | null;
  pointCount: number;
  userPhone?: string | null;
  userDisplayName?: string | null;
}

export interface Segment {
  id: string;
  seq: number;
  startedAt: string;
  endedAt: string | null;
  distanceM: number | null;
}

export type BatteryMode = 'unrestricted' | 'optimized' | 'restricted';

/** The phone's battery settings when the trip started and ended (see recording_battery on the server). */
export interface SessionBattery {
  atStart: BatteryMode | null;
  atStop: BatteryMode | null;
  powerSaverAtStart: boolean | null;
  powerSaverAtStop: boolean | null;
  standbyBucketAtStop: number | null;
  locationPowerSaveAtStop: string | null;
  /** Android stopped the app and the recording was restarted: a likely gap in the route. */
  restarts: number;
}

export interface SessionDetail extends Session {
  segments: Segment[];
  battery: SessionBattery;
}

/** One recorded location of a trip. */
export interface TrackPoint {
  id: string;
  segmentId: string | null;
  recordedAt: string;
  lat: number;
  lon: number;
  accuracyM: number | null;
  speedMps: number | null;
  bearingDeg: number | null;
}

export interface ActivityEvent {
  id: string;
  /** Null for an account_deleted event: the account is gone, its old id is in the payload. */
  userId: string | null;
  userPhone: string | null;
  deviceId: string | null;
  sessionId: string | null;
  type: string;
  occurredAt: string;
  receivedAt: string;
  payload: unknown;
}

export interface ActivityType {
  type: string;
  count: number;
}

export interface SyncBatch {
  id: string;
  userId: string;
  userPhone: string | null;
  deviceId: string | null;
  receivedAt: string;
  clientSentAt: string | null;
  sessions: number;
  segments: number;
  points: number;
  events: number;
  durationMs: number | null;
  appVersion: string | null;
}

export interface LivePosition {
  userId: string;
  userPhone: string | null;
  userDisplayName: string | null;
  recordedAt: string;
  lat: number;
  lon: number;
  accuracyM: number | null;
  speedMps: number | null;
  bearingDeg: number | null;
  batteryPct: number | null;
}

export type Order = 'asc' | 'desc';

export type FeedbackKind = 'text' | 'voice' | 'image';

/** A message of the feedback chat: from the user, or a reply of the team. */
export interface FeedbackMessage {
  id: string;
  seq: number;
  sender: 'user' | 'admin';
  kind: FeedbackKind;
  text: string | null;
  mediaType: string | null;
  mediaSize: number | null;
  durationMs: number | null;
  lat: number | null;
  lon: number | null;
  accuracy: number | null;
  locatedAt: string | null;
  clientAt: string | null;
  createdAt: string;
  seenAt: string | null;
  adminName: string | null;
}

export interface FeedbackConversation {
  userId: string;
  phone: string | null;
  name: string | null;
  unseen: number;
  total: number;
  lastAt: string;
  lastSender: 'user' | 'admin';
  lastKind: FeedbackKind;
  lastText: string | null;
}

export interface FeedbackReply {
  id: string;
  kind: FeedbackKind;
  text?: string;
  media?: string;
  durationMs?: number;
}

export type RoadReportType =
  | 'jam'
  | 'accident'
  | 'closed'
  | 'works'
  | 'pothole'
  | 'flood'
  | 'object'
  | 'breakdown'
  | 'fuel_queue';
/** late: reached the server too late to be shown; merged: the same as the active report mergedInto. */
export type RoadReportStatus = 'active' | 'expired' | 'removed' | 'late' | 'merged';

/** A road report from a driver (GET /admin/road-reports), with who sent it (admins only). */
export interface RoadReport {
  id: string;
  type: RoadReportType;
  lat: number;
  lon: number;
  accuracy: number | null;
  bearing: number | null;
  speed: number | null;
  otherSide: boolean;
  navigating: boolean;
  note: string | null;
  reportedAt: string;
  createdAt: string;
  status: RoadReportStatus;
  mergedInto: string | null;
  removedBy: 'answers' | 'admin' | null;
  confirmations: number;
  denials: number;
  lastConfirmedAt: string;
  expiresAt: string;
  endedAt: string | null;
  userId: string;
  phone: string | null;
  userName: string | null;
  anonymous: boolean;
  userStatus: UserStatus;
}

/** A driver who passed a report and answered whether it is still there. */
export interface RoadReportAnswer {
  stillThere: boolean;
  lat: number | null;
  lon: number | null;
  createdAt: string;
  userId: string;
  phone: string | null;
  userName: string | null;
  anonymous: boolean;
}

export interface RoadReportStats {
  perDay: {day: string; type: RoadReportType; n: number}[];
  perType: {type: RoadReportType; reports: number; confirmations: number; denials: number; removedByAnswers: number}[];
  /** Users with at least 3 reports, most of them denied more than confirmed. */
  denied: {
    userId: string;
    phone: string | null;
    userName: string | null;
    anonymous: boolean;
    userStatus: UserStatus;
    reports: number;
    denied: number;
  }[];
  /** The first day (yyyy-mm-dd) with reports in the period, null when there is none. */
  since: string | null;
}
