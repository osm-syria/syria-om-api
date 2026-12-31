// The notification being written in the dashboard, and its conversion to the API body. No React here, so that
// `npm test` (Node's test runner) can check it.
import type {
  NotificationAction,
  NotificationAudience,
  NotificationBody,
  NotificationRules,
  SignIn,
  TargetKind,
} from '../api/types.ts';

/** Damascus has kept UTC+3 all year since 2022. */
const DAMASCUS_OFFSET = '+03:00';

/** A date and time typed in Damascus time ("2026-12-31T09:30", from <input type="datetime-local">) as an instant. */
export function damascusToIso(local: string): string {
  return new Date(`${local}:00${DAMASCUS_OFFSET}`).toISOString();
}

/** An instant as Damascus time for <input type="datetime-local">. */
export function isoToDamascus(iso: string): string {
  return new Date(new Date(iso).getTime() + 3 * 3_600_000).toISOString().slice(0, 16);
}

export interface ActionDraft {
  target: string;
  value: string;
  lat: string;
  lon: string;
}
export interface ButtonDraft extends ActionDraft {
  labelAr: string;
  labelEn: string;
}

/** Phone rules as typed in the form: every field a string or a flag, empty when not used. */
export interface RulesDraft {
  installedAfter: string;
  installedBefore: string;
  installedWithinDays: string;
  notOpenedForDays: string;
  battery: '' | 'unrestricted' | 'limited';
  appOlderThan: string;
  builds: ('play' | 'apk' | 'huawei')[];
  mapOutdated: boolean;
  tripsNever: boolean;
  tripsAtLeast: string;
  recordingNow: boolean;
  androidMin: string;
  androidMax: string;
  modelContains: string;
  carScreen: boolean;
  language: '' | 'ar' | 'en';
}

export interface Draft {
  requestId: string;
  titleAr: string;
  titleEn: string;
  bodyAr: string;
  bodyEn: string;
  tap: ActionDraft;
  buttons: ButtonDraft[];
  audience: 'everyone' | 'users';
  userIds: string[];
  signIn: SignIn[];
  rules: RulesDraft;
  /** Empty: now. Otherwise Damascus time. */
  sendAt: string;
  /** Damascus time; empty: the default lifetime after sending. */
  expiresAt: string;
}

export const emptyAction = (): ActionDraft => ({target: 'map', value: '', lat: '', lon: ''});
export const emptyButton = (): ButtonDraft => ({...emptyAction(), labelAr: '', labelEn: ''});

export const emptyRules = (): RulesDraft => ({
  installedAfter: '',
  installedBefore: '',
  installedWithinDays: '',
  notOpenedForDays: '',
  battery: '',
  appOlderThan: '',
  builds: [],
  mapOutdated: false,
  tripsNever: false,
  tripsAtLeast: '',
  recordingNow: false,
  androidMin: '',
  androidMax: '',
  modelContains: '',
  carScreen: false,
  language: '',
});

export const emptyDraft = (requestId: string): Draft => ({
  requestId,
  titleAr: '',
  titleEn: '',
  bodyAr: '',
  bodyEn: '',
  tap: emptyAction(),
  buttons: [],
  audience: 'everyone',
  userIds: [],
  signIn: [],
  rules: emptyRules(),
  sendAt: '',
  expiresAt: '',
});

/** The action for the API: only what its target needs (the API checks it again). */
export function toAction(a: ActionDraft, kind: TargetKind | undefined): NotificationAction {
  switch (kind) {
    case 'place':
      return {target: a.target, lat: Number(a.lat), lon: Number(a.lon), ...(a.value.trim() ? {value: a.value.trim()} : {})};
    case 'text':
    case 'category':
    case 'path':
    case 'url':
      return {target: a.target, value: a.value.trim()};
    default:
      return {target: a.target};
  }
}

const int = (s: string) => (s.trim() === '' ? undefined : Number(s));

/** Only the rules that are set. */
export function toRules(r: RulesDraft): NotificationRules {
  const rules: NotificationRules = {
    installedAfter: r.installedAfter || undefined,
    installedBefore: r.installedBefore || undefined,
    installedWithinDays: int(r.installedWithinDays),
    notOpenedForDays: int(r.notOpenedForDays),
    battery: r.battery || undefined,
    appOlderThan: r.appOlderThan.trim() || undefined,
    builds: r.builds.length ? r.builds : undefined,
    mapOutdated: r.mapOutdated || undefined,
    tripsNever: r.tripsNever || undefined,
    tripsAtLeast: int(r.tripsAtLeast),
    recordingNow: r.recordingNow || undefined,
    androidMin: int(r.androidMin),
    androidMax: int(r.androidMax),
    modelContains: r.modelContains.trim() || undefined,
    carScreen: r.carScreen || undefined,
    language: r.language || undefined,
  };
  return Object.fromEntries(Object.entries(rules).filter(([, v]) => v !== undefined)) as NotificationRules;
}

/** Rules from a saved set back into the form. */
export function fromRules(rules: NotificationRules): RulesDraft {
  const str = (n: number | undefined) => (n === undefined ? '' : String(n));
  return {
    ...emptyRules(),
    installedAfter: rules.installedAfter ?? '',
    installedBefore: rules.installedBefore ?? '',
    installedWithinDays: str(rules.installedWithinDays),
    notOpenedForDays: str(rules.notOpenedForDays),
    battery: rules.battery ?? '',
    appOlderThan: rules.appOlderThan ?? '',
    builds: rules.builds ?? [],
    mapOutdated: !!rules.mapOutdated,
    tripsNever: !!rules.tripsNever,
    tripsAtLeast: str(rules.tripsAtLeast),
    recordingNow: !!rules.recordingNow,
    androidMin: str(rules.androidMin),
    androidMax: str(rules.androidMax),
    modelContains: rules.modelContains ?? '',
    carScreen: !!rules.carScreen,
    language: rules.language ?? '',
  };
}

export function toAudience(d: Pick<Draft, 'audience' | 'userIds' | 'signIn'>): NotificationAudience {
  return {audience: d.audience, userIds: d.audience === 'users' ? d.userIds : [], signIn: d.signIn};
}

export function toBody(d: Draft, kinds: Record<string, TargetKind>, test = false): NotificationBody {
  return {
    requestId: d.requestId,
    titleAr: d.titleAr,
    titleEn: d.titleEn,
    bodyAr: d.bodyAr,
    bodyEn: d.bodyEn,
    tap: toAction(d.tap, kinds[d.tap.target]),
    buttons: d.buttons.map(b => ({
      ...toAction(b, kinds[b.target]),
      labelAr: b.labelAr,
      labelEn: b.labelEn,
    })),
    audience: toAudience(d),
    rules: toRules(d.rules),
    ...(d.sendAt && !test ? {sendAt: damascusToIso(d.sendAt)} : {}),
    ...(d.expiresAt && !test ? {expiresAt: damascusToIso(d.expiresAt)} : {}),
    ...(test ? {test: true} : {}),
  };
}

/** Android versions by API level, for the hint next to the Android filters. */
export const ANDROID_VERSIONS: Record<number, string> = {
  21: '5',
  23: '6',
  24: '7',
  26: '8',
  28: '9',
  29: '10',
  30: '11',
  31: '12',
  33: '13',
  34: '14',
  35: '15',
  36: '16',
};
