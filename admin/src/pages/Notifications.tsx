import {useQuery} from '@tanstack/react-query';
import {useMemo, useState, type ReactNode} from 'react';
import {
  q,
  useCancelNotification,
  useDeleteFilterSet,
  usePagedQuery,
  useSaveFilterSet,
  useSendNotification,
} from '../api/queries';
import type {
  NotificationCountKind,
  NotificationOptions,
  NotificationReach,
  SentNotification,
  SignIn,
  TargetKind,
} from '../api/types';
import {PageHeader, Pill, Segmented, UserLabel} from '../components/Bits';
import {Mark} from '../components/Brand';
import {DataTable, type Column} from '../components/DataTable';
import {Icon} from '../components/Icon';
import {ErrorState} from '../components/States';
import {useDebounced} from '../hooks/useDebounced';
import {usePrefs} from '../i18n/prefs';
import type {StringKey} from '../i18n/strings';
import {
  emptyButton,
  emptyDraft,
  fromRules,
  toAudience,
  toBody,
  toRules,
  type ActionDraft,
  type ButtonDraft,
  type Draft,
  type RulesDraft,
} from '../notifications/draft';

const SIGN_INS: SignIn[] = ['phone', 'telegram', 'pin', 'anonymous', 'none'];
const BUILDS = ['play', 'apk', 'huawei'] as const;
const COUNTS: NotificationCountKind[] = ['received', 'shown', 'tap', 'button1', 'button2', 'not_matching', 'notifications_off'];
const STATUS_TONE = {scheduled: 'blue', active: 'green', expired: 'neutral', cancelled: 'red'} as const;

export default function Notifications() {
  const {t} = usePrefs();
  const options = useQuery(q.notificationOptions());
  const [draft, setDraft] = useState<Draft>(() => emptyDraft(crypto.randomUUID()));
  const [confirming, setConfirming] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const send = useSendNotification();
  const test = useSendNotification();
  const update = (patch: Partial<Draft>) => setDraft(d => ({...d, ...patch}));

  const kinds = useMemo(
    () => Object.fromEntries((options.data?.targets ?? []).map(tg => [tg.key, tg.value])) as Record<string, TargetKind>,
    [options.data],
  );
  const audience = useDebounced(JSON.stringify(toAudience(draft)), 400);
  const reach = useQuery(q.notificationReach(JSON.parse(audience)));
  const hasPhoneRules = Object.keys(toRules(draft.rules)).length > 0;
  const ready = draft.titleAr.trim() !== '' && draft.bodyAr.trim() !== '' && (draft.audience === 'everyone' || draft.userIds.length > 0);
  const error = (send.error ?? test.error)?.message;

  const sendTest = () => {
    setNote(null);
    test.mutate(toBody({...draft, requestId: crypto.randomUUID()}, kinds, true), {
      onSuccess: () => setNote(t('ntTestSent')),
    });
  };
  const confirmSend = () =>
    send.mutate(toBody(draft, kinds), {
      onSuccess: r => {
        setConfirming(false);
        setNote(r.created ? t('ntSent') : t('ntAlreadySent'));
        setDraft(emptyDraft(crypto.randomUUID()));
      },
      onError: () => setConfirming(false),
    });

  if (options.error) return <ErrorState error={options.error} onRetry={() => options.refetch()} />;

  return (
    <div className="page">
      <PageHeader title={t('ntTitle')} text={t('ntText')} />

      <div className="grid-2 nt-layout">
        <section className="card nt-form">
          <header className="card-head">
            <h2>{t('ntCompose')}</h2>
          </header>

          <h3 className="card-sub">{t('ntTextSection')}</h3>
          <div className="nt-grid">
            <Field label={t('ntTitleAr')}>
              <input dir="rtl" maxLength={80} value={draft.titleAr} onChange={e => update({titleAr: e.target.value})} />
            </Field>
            <Field label={t('ntTitleEn')}>
              <input dir="ltr" maxLength={80} value={draft.titleEn} onChange={e => update({titleEn: e.target.value})} />
            </Field>
            <Field label={t('ntBodyAr')}>
              <textarea dir="rtl" rows={3} maxLength={400} value={draft.bodyAr} onChange={e => update({bodyAr: e.target.value})} />
            </Field>
            <Field label={t('ntBodyEn')}>
              <textarea dir="ltr" rows={3} maxLength={400} value={draft.bodyEn} onChange={e => update({bodyEn: e.target.value})} />
            </Field>
          </div>
          <p className="muted small">{t('ntEnHint')}</p>

          <h3 className="card-sub">{t('ntOpens')}</h3>
          <ActionEditor
            title={t('ntTap')}
            action={draft.tap}
            options={options.data}
            onChange={tap => update({tap: {...draft.tap, ...tap}})}
          />
          {draft.buttons.map((b, i) => (
            <ActionEditor
              key={i}
              title={`${t('ntButton')} ${i + 1}`}
              action={b}
              options={options.data}
              onChange={patch => update({buttons: draft.buttons.map((x, j) => (j === i ? {...x, ...patch} : x))})}
              onRemove={() => update({buttons: draft.buttons.filter((_, j) => j !== i)})}
              label
            />
          ))}
          {draft.buttons.length < 2 && (
            <button type="button" className="btn ghost small" onClick={() => update({buttons: [...draft.buttons, emptyButton()]})}>
              <Icon name="plus" size={16} /> {t('ntAddButton')}
            </button>
          )}

          <h3 className="card-sub">{t('ntWhen')}</h3>
          <div className="nt-grid">
            <Field label={t('ntSendAt')}>
              <Segmented
                label={t('ntWhen')}
                value={draft.sendAt ? 'later' : 'now'}
                onChange={v => update({sendAt: v === 'now' ? '' : nextHour()})}
                options={[
                  {value: 'now', label: t('ntNow')},
                  {value: 'later', label: t('ntLater')},
                ]}
              />
              {draft.sendAt && (
                <input type="datetime-local" dir="ltr" value={draft.sendAt} onChange={e => update({sendAt: e.target.value})} />
              )}
            </Field>
            <Field label={t('ntExpiresAt')} hint={t('ntExpiresHint')}>
              <input type="datetime-local" dir="ltr" value={draft.expiresAt} onChange={e => update({expiresAt: e.target.value})} />
            </Field>
          </div>
          <p className="notice">{t('ntLimits')}</p>

          <h3 className="card-sub">{t('ntWho')}</h3>
          <p className="muted small">{t('ntWhoHint')}</p>
          <Who draft={draft} update={update} />
          <SavedFilters draft={draft} update={update} />
        </section>

        <aside className="nt-side">
          <Preview draft={draft} />
          <section className="card">
            <h3 className="card-sub first">{t('ntReach')}</h3>
            <Reach reach={reach.data} upTo={hasPhoneRules} />
            <p className="form-error" role="alert" dir="auto">
              {error}
            </p>
            {note && (
              <p className="saved-note on" role="status">
                <Icon name="leaf" size={16} /> {note}
              </p>
            )}
            <div className="nt-actions">
              <button type="button" className="btn" disabled={!ready || test.isPending} onClick={sendTest} title={t('ntTestHint')}>
                <Icon name="phone" size={16} /> {t('ntTest')}
              </button>
              <button
                type="button"
                className="btn primary"
                disabled={!ready || send.isPending}
                onClick={() => {
                  setNote(null);
                  setConfirming(true);
                }}
              >
                {draft.sendAt ? t('ntSchedule') : t('ntSend')}
              </button>
            </div>
            <p className="muted small">{t('ntTestHint')}</p>
          </section>
        </aside>
      </div>

      <SentList />

      {confirming && (
        <div className="nt-modal" role="dialog" aria-modal="true" aria-labelledby="nt-confirm-title">
          <div className="card nt-dialog">
            <h2 id="nt-confirm-title">{t('ntConfirmTitle')}</h2>
            <p>{t('ntConfirmText')}</p>
            <Reach reach={reach.data} upTo={hasPhoneRules} />
            <div className="nt-actions">
              <button type="button" className="btn ghost" onClick={() => setConfirming(false)} disabled={send.isPending}>
                {t('ntGoBack')}
              </button>
              <button type="button" className="btn primary" onClick={confirmSend} disabled={send.isPending} autoFocus>
                {send.isPending ? t('ntSending') : t('ntConfirmSend')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/** The next full hour in Damascus, as a starting point for a scheduled notification. */
function nextHour(): string {
  const d = new Date(Date.now() + 3 * 3_600_000 + 3_600_000);
  return `${d.toISOString().slice(0, 13)}:00`;
}

function Field({label, hint, children}: {label: string; hint?: string; children: ReactNode}) {
  return (
    <label className="field">
      <span>{label}</span>
      {children}
      {hint && <small className="muted">{hint}</small>}
    </label>
  );
}

/** A target with the value it needs, for the tap or a button. */
function ActionEditor({
  title,
  action,
  options,
  onChange,
  onRemove,
  label,
}: {
  title: string;
  action: ActionDraft | ButtonDraft;
  options: NotificationOptions | undefined;
  onChange: (patch: Partial<ButtonDraft>) => void;
  onRemove?: () => void;
  label?: boolean;
}) {
  const {t} = usePrefs();
  const target = options?.targets.find(tg => tg.key === action.target);
  const kind = target?.value ?? 'none';
  return (
    <fieldset className="nt-action">
      <legend>
        {title}
        {onRemove && (
          <button type="button" className="btn ghost small" onClick={onRemove}>
            {t('ntRemove')}
          </button>
        )}
      </legend>
      {label && 'labelAr' in action && (
        <div className="nt-grid">
          <Field label={t('ntLabelAr')}>
            <input dir="rtl" maxLength={30} value={action.labelAr} onChange={e => onChange({labelAr: e.target.value})} />
          </Field>
          <Field label={t('ntLabelEn')}>
            <input dir="ltr" maxLength={30} value={action.labelEn} onChange={e => onChange({labelEn: e.target.value})} />
          </Field>
        </div>
      )}
      <Field
        label={t('ntTarget')}
        hint={`${t(`tgd_${action.target}` as StringKey) ?? ''} ${target?.since ? `${t('ntSince')} ${target.since}` : t('ntSinceFirst')}`}
      >
        <select value={action.target} onChange={e => onChange({target: e.target.value, value: ''})}>
          {options?.targets.map(tg => (
            <option key={tg.key} value={tg.key}>
              {t(`tgt_${tg.key}` as StringKey) ?? tg.key}
            </option>
          ))}
        </select>
      </Field>
      {kind === 'place' && (
        <div className="nt-grid three">
          <Field label={t('ntLat')}>
            <input dir="ltr" inputMode="decimal" value={action.lat} onChange={e => onChange({lat: e.target.value})} />
          </Field>
          <Field label={t('ntLon')}>
            <input dir="ltr" inputMode="decimal" value={action.lon} onChange={e => onChange({lon: e.target.value})} />
          </Field>
          <Field label={t('ntPlaceName')}>
            <input value={action.value} onChange={e => onChange({value: e.target.value})} />
          </Field>
        </div>
      )}
      {kind === 'text' && (
        <Field label={t('ntSearchText')}>
          <input dir="auto" maxLength={100} value={action.value} onChange={e => onChange({value: e.target.value})} />
        </Field>
      )}
      {kind === 'category' && (
        <Field label={t('ntCategory')}>
          <select value={action.value} onChange={e => onChange({value: e.target.value})}>
            <option value="" />
            {options?.categories.map(c => (
              <option key={c} value={c}>
                {t(`cat_${c}` as StringKey) ?? c}
              </option>
            ))}
          </select>
        </Field>
      )}
      {kind === 'path' && (
        <Field label={t('ntPath')}>
          <input dir="ltr" placeholder="/privacy.html" value={action.value} onChange={e => onChange({value: e.target.value})} />
        </Field>
      )}
      {kind === 'url' && (
        <Field label={t('ntUrl')}>
          <input dir="ltr" type="url" placeholder="https://" value={action.value} onChange={e => onChange({value: e.target.value})} />
        </Field>
      )}
    </fieldset>
  );
}

/** Audience, sign-in and the rules checked on the phone. */
function Who({draft, update}: {draft: Draft; update: (patch: Partial<Draft>) => void}) {
  const {t} = usePrefs();
  const r = draft.rules;
  const setRules = (patch: Partial<RulesDraft>) => update({rules: {...r, ...patch}});
  const toggle = <V,>(list: V[], v: V) => (list.includes(v) ? list.filter(x => x !== v) : [...list, v]);
  const num = (key: keyof RulesDraft, label: StringKey, hint?: StringKey) => (
    <Field label={t(label)} hint={hint && t(hint)}>
      <input
        dir="ltr"
        type="number"
        min={key.startsWith('android') ? 21 : 1}
        value={r[key] as string}
        onChange={e => setRules({[key]: e.target.value} as Partial<RulesDraft>)}
      />
    </Field>
  );
  const flag = (key: keyof RulesDraft, label: StringKey) => (
    <label className="check-row">
      <input type="checkbox" checked={r[key] as boolean} onChange={e => setRules({[key]: e.target.checked} as Partial<RulesDraft>)} />
      {t(label)}
    </label>
  );
  return (
    <>
      <Segmented
        label={t('ntWho')}
        value={draft.audience}
        onChange={audience => update({audience})}
        options={[
          {value: 'everyone', label: t('ntEveryone')},
          {value: 'users', label: t('ntChosenUsers')},
        ]}
      />
      {draft.audience === 'users' && <UserPicker ids={draft.userIds} onChange={userIds => update({userIds})} />}

      <fieldset className="nt-action">
        <legend>{t('ntSignIn')}</legend>
        <div className="nt-checks">
          {SIGN_INS.map(s => (
            <label key={s} className="check-row">
              <input type="checkbox" checked={draft.signIn.includes(s)} onChange={() => update({signIn: toggle(draft.signIn, s)})} />
              {t(`si_${s}`)}
            </label>
          ))}
        </div>
        <small className="muted">{t('ntSignInHint')}</small>
      </fieldset>

      <fieldset className="nt-action">
        <legend>{t('ntPhoneRules')}</legend>
        <p className="muted small">{t('ntPhoneRulesHint')}</p>
        <div className="nt-grid three">
          <Field label={t('r_installedAfter')}>
            <input type="date" dir="ltr" value={r.installedAfter} onChange={e => setRules({installedAfter: e.target.value})} />
          </Field>
          <Field label={t('r_installedBefore')}>
            <input type="date" dir="ltr" value={r.installedBefore} onChange={e => setRules({installedBefore: e.target.value})} />
          </Field>
          {num('installedWithinDays', 'r_installedWithinDays')}
        </div>
        <small className="muted">{t('r_installedHint')}</small>
        <div className="nt-grid three">
          {num('notOpenedForDays', 'r_notOpenedForDays', 'r_notOpenedHint')}
          <Field label={t('r_battery')} hint={t('r_batteryHint')}>
            <select value={r.battery} onChange={e => setRules({battery: e.target.value as RulesDraft['battery']})}>
              <option value="">{t('r_any')}</option>
              <option value="unrestricted">{t('r_unrestricted')}</option>
              <option value="limited">{t('r_limited')}</option>
            </select>
          </Field>
          <Field label={t('r_appOlderThan')} hint={t('r_appOlderHint')}>
            <input
              dir="ltr"
              placeholder="2026.12.30-6"
              pattern="\d{4}\.\d{2}\.\d{2}-\d+"
              value={r.appOlderThan}
              onChange={e => setRules({appOlderThan: e.target.value})}
            />
          </Field>
        </div>
        <div className="nt-row">
          <span className="nt-row-label">{t('r_builds')}</span>
          {BUILDS.map(b => (
            <label key={b} className="check-row">
              <input type="checkbox" checked={r.builds.includes(b)} onChange={() => setRules({builds: toggle(r.builds, b)})} />
              {t(`b_${b}`)}
            </label>
          ))}
        </div>
        <div className="nt-checks">
          {flag('mapOutdated', 'r_mapOutdated')}
          {flag('tripsNever', 'r_tripsNever')}
          {flag('recordingNow', 'r_recordingNow')}
          {flag('carScreen', 'r_carScreen')}
        </div>
        <small className="muted">{t('r_recordingHint')}</small>
        <div className="nt-grid three">
          {num('tripsAtLeast', 'r_tripsAtLeast')}
          {num('androidMin', 'r_androidMin')}
          {num('androidMax', 'r_androidMax')}
        </div>
        <small className="muted">{t('r_androidHint')}</small>
        <div className="nt-grid three">
          <Field label={t('r_modelContains')} hint={t('r_modelHint')}>
            <input dir="ltr" maxLength={40} value={r.modelContains} onChange={e => setRules({modelContains: e.target.value})} />
          </Field>
          <Field label={t('r_language')}>
            <select value={r.language} onChange={e => setRules({language: e.target.value as RulesDraft['language']})}>
              <option value="">{t('r_any')}</option>
              <option value="ar">العربية</option>
              <option value="en">English</option>
            </select>
          </Field>
        </div>
        <p className="muted small">{t('ntGovernorateNote')}</p>
      </fieldset>
    </>
  );
}

/** Chosen users: search, pick, chips. Labels of users loaded from saved filters show as short ids. */
function UserPicker({ids, onChange}: {ids: string[]; onChange: (ids: string[]) => void}) {
  const {t} = usePrefs();
  const [search, setSearch] = useState('');
  const [labels, setLabels] = useState<Record<string, {phone: string | null; name: string | null}>>({});
  const query = useDebounced(search.trim(), 300);
  const users = useQuery({
    ...q.users({q: query, version: '', versionBefore: '', page: 1, pageSize: 8, sort: 'lastSeen', order: 'desc'}),
    enabled: query.length > 0,
  });
  return (
    <div className="nt-picker">
      <div className="nt-checks">
        {ids.map(id => (
          <span key={id} className="filter-chip">
            {labels[id] ? <UserLabel phone={labels[id].phone} name={labels[id].name} /> : <bdi dir="ltr">{id.slice(0, 8)}</bdi>}
            <button type="button" onClick={() => onChange(ids.filter(x => x !== id))} aria-label={t('ntRemove')}>
              <Icon name="close" size={14} />
            </button>
          </span>
        ))}
      </div>
      <label className="search">
        <Icon name="search" />
        <input type="search" value={search} onChange={e => setSearch(e.target.value)} placeholder={t('ntPickUsers')} />
      </label>
      {query && users.data && (
        <ul className="nt-results">
          {users.data.items.length === 0 && <li className="muted">{t('ntNoUsersFound')}</li>}
          {users.data.items
            .filter(u => !ids.includes(u.id))
            .map(u => (
              <li key={u.id}>
                <button
                  type="button"
                  onClick={() => {
                    setLabels(l => ({...l, [u.id]: {phone: u.phone, name: u.displayName}}));
                    onChange([...ids, u.id]);
                    setSearch('');
                  }}
                >
                  <UserLabel phone={u.phone} name={u.displayName} />
                  <Icon name="plus" size={16} />
                </button>
              </li>
            ))}
        </ul>
      )}
    </div>
  );
}

function SavedFilters({draft, update}: {draft: Draft; update: (patch: Partial<Draft>) => void}) {
  const {t} = usePrefs();
  const sets = useQuery(q.notificationFilters());
  const save = useSaveFilterSet();
  const remove = useDeleteFilterSet();
  const [name, setName] = useState('');
  return (
    <fieldset className="nt-action">
      <legend>{t('ntSavedFilters')}</legend>
      {sets.data?.length === 0 && <p className="muted small">{t('ntNoSaved')}</p>}
      <div className="nt-checks">
        {sets.data?.map(s => (
          <span key={s.id} className="filter-chip">
            <button
              type="button"
              className="nt-load"
              onClick={() =>
                update({
                  audience: s.audience.audience ?? 'everyone',
                  userIds: s.audience.userIds ?? [],
                  signIn: s.audience.signIn ?? [],
                  rules: fromRules(s.rules),
                })
              }
            >
              {t('ntLoad')}: {s.name}
            </button>
            <button
              type="button"
              aria-label={t('ntRemove')}
              onClick={() => confirm(t('ntConfirmDeleteFilters')) && remove.mutate(s.id)}
            >
              <Icon name="close" size={14} />
            </button>
          </span>
        ))}
      </div>
      <form
        className="credential-form"
        onSubmit={e => {
          e.preventDefault();
          save.mutate({name, audience: toAudience(draft), rules: toRules(draft.rules)}, {onSuccess: () => setName('')});
        }}
      >
        <input placeholder={t('ntFilterName')} maxLength={60} value={name} onChange={e => setName(e.target.value)} required />
        <button type="submit" className="btn small" disabled={save.isPending || !name.trim()}>
          {t('ntSaveFilters')}
        </button>
      </form>
      <p className="form-error" role="alert" dir="auto">
        {save.error?.message}
      </p>
    </fieldset>
  );
}

/** An Android notification as the phone shows it, in Arabic (right to left) or English. */
function Preview({draft}: {draft: Draft}) {
  const {t, lang} = usePrefs();
  const [shown, setShown] = useState<'ar' | 'en'>(lang);
  const en = shown === 'en';
  // The phone falls back to Arabic when the English text is empty.
  const title = (en && draft.titleEn.trim()) || draft.titleAr;
  const body = (en && draft.bodyEn.trim()) || draft.bodyAr;
  const rtl = !(en && draft.titleEn.trim());
  const label = (b: ButtonDraft) => (en && b.labelEn.trim()) || b.labelAr || t(`tgt_${b.target}` as StringKey);
  return (
    <section className="card">
      <header className="card-head">
        <h3 className="card-sub first">{t('ntPreview')}</h3>
        <Segmented
          label={t('ntPreview')}
          value={shown}
          onChange={setShown}
          options={[
            {value: 'ar', label: 'العربية'},
            {value: 'en', label: 'English'},
          ]}
        />
      </header>
      <div className="nt-phone" dir={rtl ? 'rtl' : 'ltr'}>
        <div className="nt-notif">
          <div className="nt-notif-head">
            <Mark size={18} />
            <span>{rtl ? 'خرائط سوريا' : 'Syria Organic Maps'}</span>
            <span>·</span>
            <span>{rtl ? 'الآن' : 'now'}</span>
          </div>
          <b className={title ? '' : 'muted'}>{title || t('ntPreviewEmptyTitle')}</b>
          <p className={body ? '' : 'muted'}>{body || t('ntPreviewEmptyBody')}</p>
          {draft.buttons.length > 0 && (
            <div className="nt-notif-buttons">
              {draft.buttons.map((b, i) => (
                <span key={i}>{label(b)}</span>
              ))}
            </div>
          )}
        </div>
      </div>
      <p className="muted small">
        {t('ntTap')}: {t(`tgt_${draft.tap.target}` as StringKey)}
      </p>
    </section>
  );
}

function Reach({reach, upTo}: {reach: NotificationReach | undefined; upTo: boolean}) {
  const {t, fmt, lang} = usePrefs();
  if (!reach) return <div className="skeleton" style={{height: 44}} />;
  return (
    <div className="nt-reach">
      <p>
        {upTo && `${t('ntUpTo')} `}
        <b>{fmt.num(reach.users)}</b> {t('ntReachUsers')}
        {lang === 'ar' ? '، ' : ', '}
        <b>{fmt.num(reach.devices)}</b> {t('ntReachDevices')}
        {reach.signedOut && <> {t('ntPlusSignedOut')}</>}
      </p>
      {reach.got_one_today > 0 && (
        <p className="notice">
          {t('ntGotOneToday')} <b>{fmt.num(reach.got_one_today)}</b>
        </p>
      )}
    </div>
  );
}

function SentList() {
  const {t, fmt, lang} = usePrefs();
  const [paging, setPaging] = useState({page: 1, pageSize: 10});
  const list = usePagedQuery(q.notifications, paging);
  const cancel = useCancelNotification();
  const columns = useMemo<Column<SentNotification>[]>(
    () => [
      {
        key: 'notification',
        header: t('ntColNotification'),
        cell: n => (
          <div className="nt-sent" dir="auto">
            <b>{(lang === 'en' && n.titleEn) || n.titleAr}</b>
            <small className="muted">{(lang === 'en' && n.bodyEn) || n.bodyAr}</small>
          </div>
        ),
      },
      {
        key: 'status',
        header: t('ntColStatus'),
        cell: n => (
          <span className="badges">
            <Pill tone={STATUS_TONE[n.status]}>{t(`ns_${n.status}`)}</Pill>
            {n.test && <Pill tone="amber">{t('ntTestBadge')}</Pill>}
          </span>
        ),
      },
      {
        key: 'who',
        header: t('ntColWho'),
        cell: n => (
          <span className="nt-sent">
            <UserLabel phone={n.createdBy.phone} name={n.createdBy.name} />
            <small className="muted">{fmt.dateTime(n.sendAt)}</small>
          </span>
        ),
      },
      {key: 'filters', header: t('ntColFilters'), cell: n => <FilterSummary n={n} />},
      {
        key: 'counts',
        header: t('ntColCounts'),
        cell: n => (
          <span className="nt-counts">
            {COUNTS.filter(k => n.counts[k]).map(k => (
              <span key={k}>
                {t(`nc_${k}`)} <b>{fmt.num(n.counts[k])}</b>
              </span>
            ))}
            {COUNTS.every(k => !n.counts[k]) && <span className="muted">–</span>}
          </span>
        ),
      },
      {
        key: 'actions',
        header: '',
        cell: n =>
          (n.status === 'scheduled' || n.status === 'active') && (
            <button
              type="button"
              className="btn danger small"
              disabled={cancel.isPending}
              onClick={() => confirm(t('ntConfirmCancel')) && cancel.mutate(n.id)}
            >
              {t('ntCancel')}
            </button>
          ),
      },
    ],
    [t, fmt, lang, cancel],
  );
  return (
    <section className="card">
      <header className="card-head">
        <h2>{t('ntSentList')}</h2>
        <small className="muted">{t('ntCountsHint')}</small>
      </header>
      <DataTable
        caption={t('ntSentList')}
        columns={columns}
        rows={list.data?.items}
        rowKey={n => n.id}
        loading={list.isPending}
        refreshing={list.isPlaceholderData}
        error={list.error}
        onRetry={() => list.refetch()}
        page={paging.page}
        pageSize={paging.pageSize}
        total={list.data?.total}
        onPage={page => setPaging(p => ({...p, page}))}
        onPageSize={pageSize => setPaging({page: 1, pageSize})}
        empty={<p className="muted">{t('ntNoneSent')}</p>}
      />
    </section>
  );
}

function FilterSummary({n}: {n: SentNotification}) {
  const {t, fmt} = usePrefs();
  const parts: string[] = [];
  if (n.audience.audience === 'users') parts.push(`${fmt.num(n.audience.userIds?.length ?? 0)} ${t('ntUsersCount')}`);
  else parts.push(t('ntEveryone'));
  if (n.audience.signIn?.length) parts.push(n.audience.signIn.map(s => t(`si_${s}`)).join('، '));
  const rules = Object.keys(n.rules ?? {}).length;
  if (rules) parts.push(`${fmt.num(rules)} ${t('ntRulesCount')}`);
  return <small>{parts.join(' · ')}</small>;
}
