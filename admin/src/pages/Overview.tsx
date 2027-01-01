import {useQuery} from '@tanstack/react-query';
import {useState} from 'react';
import {Link, useNavigate} from 'react-router';
import {q} from '../api/queries';
import type {BatteryStat, DeviceVersions, MapState} from '../api/types';
import {Kpi, PageHeader, PeriodNote, PeriodPicker, Segmented, SessionStatusPill, UserLabel} from '../components/Bits';
import {Road, Roundabout} from '../components/Brand';
import {DailyChart, useChartBars} from '../components/DailyChart';
import {Icon} from '../components/Icon';
import {ErrorState} from '../components/States';
import {usePrefs} from '../i18n/prefs';
import type {Period} from '../stats/period';

const CHART_TITLE = {
  sessions: {day: 'perDay', week: 'perWeek', month: 'perMonth'},
  km: {day: 'distancePerDay', week: 'distancePerWeek', month: 'distancePerMonth'},
} as const;

const RECENT = {page: 1, pageSize: 6, userId: '', status: '', from: '', to: '', sort: 'started', order: 'desc' as const, tz: ''};

export default function Overview() {
  const {t, fmt} = usePrefs();
  const navigate = useNavigate();
  const [period, setPeriod] = useState<Period>(30);
  const [metric, setMetric] = useState<'sessions' | 'km'>('sessions');
  const stats = useQuery(q.stats(period));
  const recent = useQuery(q.sessions(RECENT));
  const live = useQuery(q.live(15));
  const maps = useQuery(q.maps());
  const deviceVersions = useQuery(q.deviceVersions());
  const totals = stats.data?.totals;
  const links = stats.data?.shareLinks;
  const places = stats.data?.devicePlaces;
  const since = stats.data?.since;
  const chart = useChartBars(stats.data?.daily, period, since, metric);
  const chartTitle = t(CHART_TITLE[metric][chart.unit]);

  const dash = <span className="skeleton" style={{width: 64, height: 26}} />;
  const val = (v: React.ReactNode) => (totals ? v : dash);

  return (
    <div className="page">
      <PageHeader title={t('overviewTitle')} text={t('overviewText')} />

      <section className="hero-band">
        <div className="hero-stat">
          <span>{t('kDistance')}</span>
          <b>{val(fmt.km(totals?.distance_m ?? 0, 0))}</b>
        </div>
        <div className="hero-stat">
          <span>{t('kSessions')}</span>
          <b>{val(fmt.num(totals?.sessions))}</b>
        </div>
        <div className="hero-stat">
          <span>{t('kMoving')}</span>
          <b>{val(fmt.duration(totals?.moving_time_s))}</b>
        </div>
        <div className="hero-stat small">
          <span>{t('kLastSync')}</span>
          <b>{val(fmt.relative(totals?.last_sync_at))}</b>
        </div>
        <Link to="/live" className="hero-live">
          <Roundabout size={18} pulse={!!live.data?.length} />
          <span>
            <b>{live.data ? fmt.num(live.data.length) : '–'}</b> {t('liveNow')}
          </span>
          <Icon name="chevron" size={16} className="flip-rtl" />
        </Link>
        <Road className="hero-road" />
      </section>

      {stats.error && <ErrorState error={stats.error} onRetry={() => stats.refetch()} />}

      <section className="kpis">
        <Kpi icon="users" label={t('kUsers')} value={val(fmt.num(totals?.users))} />
        <Kpi icon="activity" label={t('kActive7d')} value={val(fmt.num(totals?.active_users_7d))} />
        <Kpi icon="route" label={t('kOpen')} value={val(fmt.num(totals?.open_sessions))} accent />
        <Kpi icon="live" label={t('kPoints')} value={val(fmt.num(totals?.points))} />
        <Kpi icon="leaf" label={t('kMapUpdates')} value={val(fmt.num(totals?.map_updates))} />
      </section>

      <DevicesCard data={deviceVersions.data} />

      <section className="card">
        <header className="card-head">
          <h2>{t('shareLinks')}</h2>
          <PeriodNote period={period} since={since} />
        </header>
        <div className="kpis">
          <Kpi icon="link" label={t('slViews')} value={val(fmt.num(links?.views))} />
          <Kpi icon="download" label={t('slDownloads')} value={val(fmt.num(links?.downloads))} />
          <Kpi icon="phone" label={t('slAppOpens')} value={val(fmt.num(links?.app_opens))} />
          <Kpi icon="users" label={t('slInstalls')} value={val(fmt.num(links?.installs))} hint={t('slInstallsHint')} accent />
        </div>
      </section>

      <section className="card">
        <header className="card-head">
          <h2>{t('devicePlaces')}</h2>
          <PeriodNote period={period} since={since} />
        </header>
        <div className="kpis">
          <Kpi icon="phone" label={t('dpSent')} value={val(fmt.num(places?.places_sent))} accent />
          <Kpi icon="users" label={t('dpSenders')} value={val(fmt.num(places?.senders))} />
          <Kpi icon="sync" label={t('dpLists')} value={val(fmt.num(places?.lists))} hint={t('dpListsHint')} />
          <Kpi icon="user" label={t('dpListUsers')} value={val(fmt.num(places?.list_users))} />
        </div>
      </section>

      <BatteryCard rows={stats.data?.battery} period={period} since={since} />

      <MapDataCard state={maps.data} />

      <div className="grid-2">
        <section className="card">
          <header className="card-head">
            <h2>{chartTitle}</h2>
            <div className="card-tools">
              <Segmented
                label={t('perDay')}
                value={metric}
                onChange={setMetric}
                options={[
                  {value: 'sessions', label: t('kSessions')},
                  {value: 'km', label: t('km')},
                ]}
              />
              <PeriodPicker value={period} onChange={setPeriod} />
            </div>
          </header>
          {stats.data ? (
            <DailyChart bars={chart.bars} unit={chart.unit} metric={metric} label={chartTitle} />
          ) : (
            <div className="skeleton" style={{height: 220}} />
          )}
        </section>

        <section className="card">
          <header className="card-head">
            <h2>{t('recentSessions')}</h2>
            <Link to="/sessions" className="link">
              {t('seeAll')}
            </Link>
          </header>
          <ol className="timeline">
            {recent.data?.items.map(s => (
              <li key={s.id}>
                <button type="button" onClick={() => navigate(`/sessions?selected=${s.id}`)}>
                  <span className="tl-stop" aria-hidden="true" />
                  <span className="tl-main">
                    <UserLabel phone={s.userPhone} name={s.userDisplayName} />
                    <small>{fmt.relative(s.startedAt)}</small>
                  </span>
                  <span className="tl-side">
                    <b>{fmt.km(s.distanceM)}</b>
                    <SessionStatusPill status={s.status} stopReason={s.stopReason} />
                  </span>
                </button>
              </li>
            )) ??
              Array.from({length: 5}, (_, i) => (
                <li key={i}>
                  <span className="skeleton" style={{height: 40}} />
                </li>
              ))}
          </ol>
        </section>
      </div>
    </div>
  );
}

/** How many releases are listed by name; the rest are counted as "older". */
const SHOWN_VERSIONS = 4;

/** Devices seen in the last 30 days, how many have the latest release of their build, and the releases in use. */
function DevicesCard({data}: {data: DeviceVersions | undefined}) {
  const {t, fmt} = usePrefs();
  const dash = <span className="skeleton" style={{width: 64, height: 26}} />;
  const named = data?.versions.filter(v => v.version) ?? [];
  const shown = named.slice(0, SHOWN_VERSIONS);
  const older = named.slice(SHOWN_VERSIONS).reduce((s, v) => s + v.devices, 0);
  const lastShown = shown[shown.length - 1]?.version;
  const latest = data?.latest.google ?? data?.latest.huawei;
  const percent = data?.onLatest != null && data.active ? Math.round((data.onLatest * 100) / data.active) : null;
  return (
    <section className="card">
      <header className="card-head">
        <h2>{t('dvCard')}</h2>
        <small>
          {fmt.num(30)} {t('days')}
        </small>
      </header>
      <p className="muted">{t('dvCardHint')}</p>
      <div className="kpis">
        <Kpi
          icon="phone"
          label={t('dvActive')}
          value={data ? fmt.num(data.active) : dash}
          hint={data && `${fmt.num(data.total)} ${t('dvTotal')}`}
        />
        <Kpi
          icon="download"
          label={t('dvLatest')}
          accent
          value={
            !data ? (
              dash
            ) : data.onLatest == null ? (
              '–'
            ) : (
              <bdi>
                {fmt.num(data.onLatest)} <small>{`${t('dvOf')} ${fmt.num(data.active)} (${fmt.num(percent)}%)`}</small>
              </bdi>
            )
          }
          hint={
            data &&
            (latest ? (
              <>
                {t('dvLatestIs')} <bdi>{latest}</bdi>
              </>
            ) : (
              t('dvNoLatest')
            ))
          }
        />
      </div>
      {percent != null && (
        <div className="progress" role="progressbar" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}>
          <span style={{width: `${percent}%`}} />
        </div>
      )}
      {data && data.versions.length > 0 && (
        <>
          <h3 className="card-sub">{t('dvVersions')}</h3>
          <div className="version-chips">
            {shown.map(v => (
              <Link
                key={v.version}
                to={`/users?version=${v.version}`}
                className={`pill${v.version === latest ? ' green' : ''}`}
              >
                <span>
                  <bdi>{v.version}</bdi>: {fmt.num(v.devices)}
                </span>
              </Link>
            ))}
            {older > 0 && lastShown && (
              <Link to={`/users?versionBefore=${lastShown}`} className="pill amber">
                {t('dvOlder')}: {fmt.num(older)}
              </Link>
            )}
            {data.noVersion > 0 && (
              <span className="pill">
                {t('dvNoVersion')}: {fmt.num(data.noVersion)}
              </span>
            )}
          </div>
          {latest && (
            <Link to={`/users?versionBefore=${latest}`} className="link">
              {t('dvSeeOld')}
            </Link>
          )}
        </>
      )}
    </section>
  );
}

const BATTERY_PILL = {unrestricted: 'green', optimized: 'amber', restricted: 'red', unknown: ''} as const;

/** Trips by battery setting at their start, with their gaps: shows whether the app's notice helps. */
function BatteryCard({
  rows,
  period,
  since,
}: {
  rows: BatteryStat[] | undefined;
  period: Period;
  since: string | null | undefined;
}) {
  const {t, fmt} = usePrefs();
  const sum = (k: 'trips' | 'users') => rows?.reduce((s, r) => s + r[k], 0) ?? 0;
  const trips = sum('trips');
  const users = sum('users');
  const share = (n: number, total: number) => (total ? ` (${Math.round((n * 100) / total)}%)` : '');
  return (
    <section className="card">
      <header className="card-head">
        <h2>{t('batteryCard')}</h2>
        <PeriodNote period={period} since={since} />
      </header>
      <p className="muted">{t('batteryCardHint')}</p>
      {!rows ? (
        <div className="skeleton" style={{height: 120}} />
      ) : rows.length === 0 ? (
        <p className="muted">{t('bEmpty')}</p>
      ) : (
        <div className="table-scroll">
          <table className="table">
            <thead>
              <tr>
                <th>{t('bMode')}</th>
                <th>{t('bUsers')}</th>
                <th>{t('bTrips')}</th>
                <th>{t('bTripsWithGaps')}</th>
                <th>{t('bGaps')}</th>
                <th>{t('bRestarts')}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(r => (
                <tr key={r.mode}>
                  <td>
                    <span className={`pill ${BATTERY_PILL[r.mode]}`}>{t(`battery_${r.mode}`)}</span>
                  </td>
                  <td>
                    <bdi>{fmt.num(r.users) + share(r.users, users)}</bdi>
                  </td>
                  <td>
                    <bdi>{fmt.num(r.trips) + share(r.trips, trips)}</bdi>
                  </td>
                  <td>
                    <bdi>{fmt.num(r.trips_with_gaps) + share(r.trips_with_gaps, r.trips)}</bdi>
                  </td>
                  <td>{fmt.num(r.gaps)}</td>
                  <td>{fmt.num(r.restarts)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

const RESULT_PILL = {published: 'green', up_to_date: 'green', not_published: 'amber', error: 'red'} as const;

/** The date in a map data version (YYMMDD, e.g. 261222), as YYYY-MM-DD. */
const versionDate = (v: number) => {
  const m = /^(\d\d)(\d\d)(\d\d)$/.exec(String(v));
  return m ? `20${m[1]}-${m[2]}-${m[3]}` : null;
};

/** The published map version and the last weekly update run, with a warning when it needs a look. */
function MapDataCard({state}: {state: MapState | undefined}) {
  const {t, fmt} = usePrefs();
  const run = state?.lastRun;
  const dash = <span className="skeleton" style={{width: 64, height: 26}} />;
  const version = (v: number | null | undefined) =>
    v ? (
      <>
        {v} <small>{fmt.date(versionDate(v))}</small>
      </>
    ) : (
      '–'
    );
  return (
    <section className="card">
      <header className="card-head">
        <h2>{t('mapData')}</h2>
        <small>{t('mapDataHint')}</small>
      </header>
      {state?.problem && <p className="notice">{t(`mapProblem_${state.problem}` as const)}</p>}
      {run?.message && state?.problem && (
        <p className="notice">
          <code dir="ltr">{run.message}</code>
        </p>
      )}
      <div className="kpis">
        <Kpi icon="leaf" label={t('mapPublished')} value={state ? version(state.publishedVersion) : dash} accent />
        <Kpi icon="download" label={t('mapUpstream')} value={state ? version(run?.upstreamVersion) : dash} />
        <Kpi
          icon="clock"
          label={t('mapLastRun')}
          value={state ? (run ? fmt.relative(run.ranAt) : t('mapNoRun')) : dash}
          hint={
            run && (
              <span className={`pill ${RESULT_PILL[run.result]}`}>{t(`mapResult_${run.result}` as const)}</span>
            )
          }
        />
      </div>
      {!!run?.newTypes?.length && (
        <p className="muted">
          {t('mapNewTypes')} <code>{run.newTypes.join(', ')}</code>
        </p>
      )}
    </section>
  );
}
