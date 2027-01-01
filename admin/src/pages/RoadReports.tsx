import {useQuery, useQueryClient} from '@tanstack/react-query';
import {lazy, Suspense, useCallback, useMemo, useState} from 'react';
import {Link} from 'react-router';
import {q, usePagedQuery, useRemoveRoadReport, useUpdateUser} from '../api/queries';
import type {RoadReport, RoadReportStatus, RoadReportType, UserStatus} from '../api/types';
import {PageHeader, PeriodNote, PeriodPicker, Pill, Segmented, ShortId, UserLabel} from '../components/Bits';
import {DailyChart, useChartBars} from '../components/DailyChart';
import {DataTable, type Column} from '../components/DataTable';
import {Icon} from '../components/Icon';
import {EmptyState, ErrorState} from '../components/States';
import {useUrlState} from '../hooks/useUrlState';
import {usePrefs} from '../i18n/prefs';
import {reportsPerDay, ROAD_REPORT_TYPES, TYPE_EMOJI} from '../roadReports/kinds';
import type {Period} from '../stats/period';

// Leaflet and its CSS are only downloaded with this page's map.
const RoadReportsMap = lazy(() => import('../components/map/RoadReportsMap'));

const DEFAULTS = {page: 1, pageSize: 25, type: '', status: '', from: '', to: '', selected: ''};
const STATUSES: RoadReportStatus[] = ['active', 'expired', 'removed', 'late', 'merged'];
const STATUS_TONE = {active: 'amber', expired: 'neutral', removed: 'red', late: 'blue', merged: 'teal'} as const;

function TypeLabel({type}: {type: RoadReportType}) {
  const {t} = usePrefs();
  return (
    <span className="rr-type">
      <span aria-hidden="true">{TYPE_EMOJI[type]}</span> {t(`rrType_${type}`)}
    </span>
  );
}

function StatusPill({r}: {r: RoadReport}) {
  const {t} = usePrefs();
  const hint =
    r.status === 'late'
      ? t('rrLateHint')
      : r.status === 'merged'
        ? t('rrMergedHint')
        : r.removedBy === 'answers'
          ? t('rrRemovedByAnswers')
          : r.removedBy === 'admin'
            ? t('rrRemovedByAdmin')
            : undefined;
  return (
    <Pill tone={STATUS_TONE[r.status]} title={hint}>
      {r.status === 'active' && <span className="live-dot" />}
      {t(`rrSt_${r.status}`)}
    </Pill>
  );
}

/** "✓ 2 ✗ 1": the answers of the drivers who passed. */
function Votes({yes, no}: {yes: number; no: number}) {
  const {t, fmt} = usePrefs();
  return (
    <span className="rr-votes">
      <span className="yes" title={t('rrConfirmations')}>
        <Icon name="check" size={14} /> {fmt.num(yes)}
      </span>
      <span className="no" title={t('rrDenials')}>
        <Icon name="close" size={14} /> {fmt.num(no)}
      </span>
    </span>
  );
}

/** Blocks or unblocks a reporter; the reports and statistics show the new status at once. */
function BlockButton({userId, status, label}: {userId: string; status: UserStatus; label?: string}) {
  const {t} = usePrefs();
  const client = useQueryClient();
  const updateUser = useUpdateUser();
  const active = status === 'active';
  return (
    <button
      type="button"
      className={`btn small ${active ? 'danger' : 'ghost'}`}
      disabled={updateUser.isPending}
      onClick={() => {
        if (active && !confirm(t('confirmBlock'))) return;
        updateUser.mutate(
          {id: userId, status: active ? 'blocked' : 'active'},
          {onSettled: () => void client.invalidateQueries({queryKey: ['roadReports']})},
        );
      }}
    >
      {active ? (label ?? t('block')) : t('unblock')}
    </button>
  );
}

/** Road reports: map and list with filters, one report with its answers, and the statistics. */
export default function RoadReports() {
  const {t, fmt, timeZone} = usePrefs();
  const [state, update] = useUrlState(DEFAULTS);
  const filters = {
    page: state.page,
    pageSize: state.pageSize,
    type: state.type,
    status: state.status,
    from: state.from,
    to: state.to,
    tz: timeZone,
  };
  const reports = usePagedQuery(q.roadReports, filters);
  const items = reports.data?.items;
  const selected = items?.find(r => r.id === state.selected) ?? null;
  const answers = useQuery({...q.roadReportAnswers(state.selected), enabled: !!selected});
  const select = useCallback((id: string) => update({selected: id, page: state.page}), [update, state.page]);
  const filtered = !!(state.type || state.status || state.from || state.to);

  const columns = useMemo<Column<RoadReport>[]>(
    () => [
      {
        key: 'when',
        header: t('colWhen'),
        cell: r => (
          <span className="cell-when">
            <b>{fmt.dateTime(r.reportedAt)}</b>
            <small>{fmt.relative(r.reportedAt)}</small>
          </span>
        ),
      },
      {key: 'type', header: t('colType'), className: 'rr-wrap', cell: r => <TypeLabel type={r.type} />},
      {
        key: 'status',
        header: t('colStatus'),
        cell: r => (
          <span className="rr-status">
            <StatusPill r={r} />
            <Votes yes={r.confirmations} no={r.denials} />
          </span>
        ),
      },
      {
        key: 'user',
        header: t('rrReporter'),
        cell: r => (
          <span className="rr-reporter">
            <UserLabel phone={r.phone} name={r.userName} />
            {r.userStatus === 'blocked' && <Pill tone="red">{t('statusBlocked')}</Pill>}
          </span>
        ),
      },
    ],
    [t, fmt],
  );

  return (
    <div className="page">
      <PageHeader title={t('rrTitle')} text={t('rrText')} />
      <div className="toolbar">
        <label className="select-field">
          <span>{t('colType')}</span>
          <select value={state.type} onChange={e => update({type: e.target.value})}>
            <option value="">{t('anyType')}</option>
            {ROAD_REPORT_TYPES.map(type => (
              <option key={type} value={type}>
                {TYPE_EMOJI[type]} {t(`rrType_${type}`)}
              </option>
            ))}
          </select>
        </label>
        <Segmented
          label={t('colStatus')}
          value={state.status}
          onChange={status => update({status})}
          options={[
            {value: '', label: t('anyStatus')},
            ...STATUSES.map(s => ({value: s as string, label: t(`rrSt_${s}`)})),
          ]}
        />
        <label className="date-field">
          <span>{t('from')}</span>
          <input type="date" value={state.from} max={state.to || undefined} onChange={e => update({from: e.target.value})} />
        </label>
        <label className="date-field">
          <span>{t('to')}</span>
          <input type="date" value={state.to} min={state.from || undefined} onChange={e => update({to: e.target.value})} />
        </label>
        {filtered && (
          <button
            type="button"
            className="btn ghost small"
            onClick={() => update({type: '', status: '', from: '', to: ''})}
          >
            {t('clearFilters')}
          </button>
        )}
        {reports.isFetching && <span className="spinner" aria-hidden="true" />}
      </div>

      <div className="split">
        <DataTable
          caption={t('rrTitle')}
          columns={columns}
          rows={items}
          rowKey={r => r.id}
          loading={reports.isPending}
          refreshing={reports.isPlaceholderData}
          error={reports.error}
          onRetry={() => reports.refetch()}
          onRowClick={r => select(r.id)}
          selectedKey={state.selected || null}
          page={state.page}
          pageSize={state.pageSize}
          total={reports.data?.total}
          onPage={page => update({page})}
          onPageSize={pageSize => update({pageSize})}
          empty={<EmptyState title={t('rrNone')} text={t('rrNoneText')} />}
        />
        <aside className="card map-card">
          <div className="map-box">
            <Suspense fallback={<div className="skeleton map-skeleton" />}>
              <RoadReportsMap
                reports={items ?? []}
                focus={selected?.id ?? null}
                answers={answers.data}
                onSelect={select}
              />
            </Suspense>
          </div>
          {selected ? (
            <ReportPanel key={selected.id} r={selected} />
          ) : (
            <EmptyState title={t('rrPick')} text={t('rrPickText')} />
          )}
        </aside>
      </div>

      <Stats type={state.type as RoadReportType | ''} />
    </div>
  );
}

function ReportPanel({r}: {r: RoadReport}) {
  const {t, fmt} = usePrefs();
  const answers = useQuery(q.roadReportAnswers(r.id));
  const remove = useRemoveRoadReport();
  const ended = r.status !== 'active';

  return (
    <div className="session-facts">
      <div className="facts-head">
        <b className="rr-panel-type">
          <TypeLabel type={r.type} />
        </b>
        <StatusPill r={r} />
      </div>
      <dl className="facts">
        <div>
          <dt>{t('rrReportedAt')}</dt>
          <dd>{fmt.dateTime(r.reportedAt)}</dd>
        </div>
        <div>
          <dt>{ended ? t('rrEndedAt') : t('rrExpiresAt')}</dt>
          <dd>{fmt.dateTime(ended ? (r.endedAt ?? r.expiresAt) : r.expiresAt)}</dd>
        </div>
        <div>
          <dt>{t('rrConfirmations')}</dt>
          <dd>{fmt.num(r.confirmations)}</dd>
        </div>
        <div>
          <dt>{t('rrDenials')}</dt>
          <dd>{fmt.num(r.denials)}</dd>
        </div>
        <div>
          <dt>{t('rrSide')}</dt>
          <dd>{r.otherSide ? t('rrOtherSide') : t('rrSameSide')}</dd>
        </div>
        <div>
          <dt>{t('rrNavigating')}</dt>
          <dd>{r.navigating ? t('rrYes') : t('rrNo')}</dd>
        </div>
        <div>
          <dt>{t('rrSpeed')}</dt>
          <dd>{r.speed === null ? '–' : `${fmt.num(Math.round(r.speed))} ${t('kmh')}`}</dd>
        </div>
        <div>
          <dt>{t('rrAccuracy')}</dt>
          <dd>{r.accuracy === null ? '–' : <bdi dir="ltr">±{Math.round(r.accuracy)} m</bdi>}</dd>
        </div>
        {r.note && (
          <div className="rr-wide">
            <dt>{t('rrNote')}</dt>
            <dd dir="auto">{r.note}</dd>
          </div>
        )}
        {r.mergedInto && (
          <div className="rr-wide">
            <dt>{t('rrSt_merged')}</dt>
            <dd>
              <ShortId id={r.mergedInto} />
            </dd>
          </div>
        )}
      </dl>

      {r.status === 'active' && (
        <div className="danger-zone">
          <button
            type="button"
            className="btn danger"
            disabled={remove.isPending}
            onClick={() => confirm(t('rrConfirmRemove')) && remove.mutate(r.id)}
          >
            <Icon name="trash" size={16} />
            {t('rrRemove')}
          </button>
          {remove.error && (
            <p className="form-error" role="alert" dir="auto">
              {t('rrRemoveFailed')}: {remove.error.message}
            </p>
          )}
        </div>
      )}

      <h3 className="section-title">{t('rrReporter')}</h3>
      <div className="rr-reporter-row">
        <UserLabel phone={r.phone} name={r.userName} />
        {r.userStatus === 'blocked' && <Pill tone="red">{t('statusBlocked')}</Pill>}
        <span className="grow" />
        <Link className="btn ghost small" to={`/users?user=${r.userId}`}>
          {t('rrOpenUser')}
        </Link>
        <BlockButton userId={r.userId} status={r.userStatus} label={t('rrBlockReporter')} />
      </div>

      <h3 className="section-title">
        {t('rrAnswers')} · {fmt.num(answers.data?.length)}
      </h3>
      {answers.error && <ErrorState error={answers.error} onRetry={() => answers.refetch()} />}
      {answers.data?.length === 0 && <p className="muted">{t('rrNoAnswers')}</p>}
      <ul className="rr-answers">
        {answers.data?.map(a => (
          <li key={a.userId}>
            <Pill tone={a.stillThere ? 'green' : 'red'}>{a.stillThere ? t('rrStillThere') : t('rrGone')}</Pill>
            <UserLabel phone={a.phone} name={a.userName} />
            <time dateTime={a.createdAt}>{fmt.dateTime(a.createdAt)}</time>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Reports per day (of the type picked in the filters) and per type, and the reporters drivers often deny. */
function Stats({type}: {type: RoadReportType | ''}) {
  const {t, fmt} = usePrefs();
  const [period, setPeriod] = useState<Period>(30);
  const stats = useQuery(q.roadReportStats(period));
  const s = stats.data;
  const daily = useMemo(() => (s ? reportsPerDay(s.perDay, type) : []), [s, type]);
  const chart = useChartBars(daily, period, s?.since, 'sessions');
  const chartTitle = t(({day: 'rrPerDay', week: 'rrPerWeek', month: 'rrPerMonth'} as const)[chart.unit]);

  return (
    <>
      {stats.error && <ErrorState error={stats.error} onRetry={() => stats.refetch()} />}
      <div className="grid-2 rr-stats">
        <section className="card">
          <header className="card-head">
            <h2>{t('rrPerType')}</h2>
            <PeriodNote period={period} since={s?.since} />
          </header>
          {!s ? (
            <div className="skeleton" style={{height: 160}} />
          ) : s.perType.length === 0 ? (
            <p className="muted">{t('rrStatsEmpty')}</p>
          ) : (
            <div className="table-scroll">
              <table className="table rr-type-table">
                <thead>
                  <tr>
                    <th>{t('colType')}</th>
                    <th>{t('rrReports')}</th>
                    <th>{t('rrConfirmations')}</th>
                    <th>{t('rrDenials')}</th>
                    <th>{t('rrRemovedByAnswers')}</th>
                  </tr>
                </thead>
                <tbody>
                  {s.perType.map(r => (
                    <tr key={r.type}>
                      <td>
                        <TypeLabel type={r.type} />
                      </td>
                      <td>{fmt.num(r.reports)}</td>
                      <td>{fmt.num(r.confirmations)}</td>
                      <td>{fmt.num(r.denials)}</td>
                      <td>{fmt.num(r.removedByAnswers)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className="card">
          <header className="card-head">
            <h2>
              {chartTitle}
              {type && (
                <small className="muted">
                  {' '}
                  · {TYPE_EMOJI[type]} {t(`rrType_${type}`)}
                </small>
              )}
            </h2>
            <div className="card-tools">
              <PeriodPicker value={period} onChange={setPeriod} />
            </div>
          </header>
          {s ? (
            <DailyChart bars={chart.bars} unit={chart.unit} metric="sessions" label={chartTitle} />
          ) : (
            <div className="skeleton" style={{height: 220}} />
          )}
        </section>
      </div>

      <section className="card rr-stats">
        <header className="card-head">
          <h2>{t('rrDenied')}</h2>
          <PeriodNote period={period} since={s?.since} />
        </header>
        <p className="muted">{t('rrDeniedHint')}</p>
        {!s ? (
          <div className="skeleton" style={{height: 80}} />
        ) : s.denied.length === 0 ? (
          <p className="muted">{t('rrDeniedNone')}</p>
        ) : (
          <div className="table-scroll">
            <table className="table">
              <thead>
                <tr>
                  <th>{t('colUser')}</th>
                  <th>{t('rrReports')}</th>
                  <th>{t('rrDeniedCol')}</th>
                  <th>{t('colStatus')}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {s.denied.map(u => (
                  <tr key={u.userId}>
                    <td>
                      <UserLabel phone={u.phone} name={u.userName} />
                    </td>
                    <td>{fmt.num(u.reports)}</td>
                    <td>{fmt.num(u.denied)}</td>
                    <td>
                      <Pill tone={u.userStatus === 'active' ? 'green' : 'red'}>
                        {u.userStatus === 'active' ? t('statusActive') : t('statusBlocked')}
                      </Pill>
                    </td>
                    <td className="al-end">
                      <span className="rr-row-actions">
                        <Link className="btn ghost small" to={`/users?user=${u.userId}`}>
                          {t('rrOpenUser')}
                        </Link>
                        <BlockButton userId={u.userId} status={u.userStatus} />
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}
