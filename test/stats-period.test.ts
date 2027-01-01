import {Client, createRestAppClient, expect, givenHttpServerConfig} from '@loopback/testlab';
import crypto from 'crypto';
import {Pool} from 'pg';
import {SyriaOmApiApplication} from '../src/application';
import {config} from '../src/config';
import {statsDays} from '../src/services/stats-period';

describe('dashboard statistics period', () => {
  it('is 30 days when missing, clamped to 1..365, and unlimited for "all" or 0', () => {
    expect(statsDays(undefined)).to.equal(30);
    expect(statsDays('')).to.equal(30);
    expect(statsDays('7')).to.equal(7);
    expect(statsDays('30')).to.equal(30);
    expect(statsDays('90')).to.equal(90);
    expect(statsDays('1000')).to.equal(365);
    expect(statsDays('-5')).to.equal(1);
    expect(statsDays('all')).to.be.null();
    expect(statsDays('0')).to.be.null();
  });

  it('refuses other values', () => {
    for (const v of ['abc', '7.5', 'ALL', '30days']) expect(() => statsDays(v)).to.throw(/days must be/);
  });
});

/** A trip, a road report and a place sent 500 days ago: only "all" shows them. */
describe('dashboard statistics for all time (integration)', function () {
  let app: SyriaOmApiApplication;
  let client: Client;
  let pool: Pool;
  let admin = '';
  const userId = crypto.randomUUID();
  const oldDay = new Date(Date.now() - 500 * 86400_000).toISOString().slice(0, 10);
  const oldAt = `${oldDay}T12:00:00Z`;

  before(async function () {
    pool = new Pool({connectionString: config.databaseUrl, connectionTimeoutMillis: 2000});
    try {
      await pool.query('SELECT 1');
    } catch {
      console.log('    (database not reachable, integration tests skipped)');
      await pool.end();
      return this.skip();
    }
    app = new SyriaOmApiApplication({rest: givenHttpServerConfig()});
    await app.boot();
    await app.migrateAndSeed();
    await app.start();
    client = createRestAppClient(app);
    const login = await client
      .post('/auth/admin/login')
      .send({phone: config.adminPhone, password: config.adminPassword})
      .expect(200);
    admin = `Bearer ${login.body.accessToken}`;

    await pool.query(`INSERT INTO users (id, display_name, anonymous) VALUES ($1, 'test-all-time', true)`, [userId]);
    await pool.query(
      `INSERT INTO tracking_sessions (id, user_id, status, started_at, ended_at, distance_m, moving_time_s)
       VALUES ($1, $2, 'stopped', $3, $3::timestamptz + interval '1 hour', 12000, 3000)`,
      [crypto.randomUUID(), userId, oldAt],
    );
    await pool.query(
      `INSERT INTO road_reports (id, user_id, type, lat, lon, reported_at, created_at, status, last_confirmed_at,
                                 expires_at, ended_at)
       VALUES ($1, $2, 'works', 33.5, 36.3, $3, $3, 'expired', $3, $3, $3)`,
      [crypto.randomUUID(), userId, oldAt],
    );
    await pool.query(
      `INSERT INTO activity_events (user_id, type, occurred_at, payload)
       VALUES ($1, 'place_sent', $2, '{"devices": 1}')`,
      [userId, oldAt],
    );
  });

  after(async () => {
    if (!app) return;
    await pool.query('DELETE FROM users WHERE id = $1', [userId]);
    await pool.end();
    await app.stop();
  });

  const stats = (path: string, days?: string) =>
    client
      .get(path)
      .query(days === undefined ? {} : {days})
      .set('Authorization', admin);

  it('shows data older than a year only for all time, with the first day', async () => {
    const hasOldDay = (daily: {day: string}[]) => daily.some(d => d.day === oldDay);
    const all = (await stats('/admin/stats', 'all').expect(200)).body;
    expect(hasOldDay(all.daily)).to.be.true();
    expect(all.since <= oldDay).to.be.true();
    expect(all.devicePlaces.places_sent).to.be.greaterThanOrEqual(1);
    const zero = (await stats('/admin/stats', '0').expect(200)).body;
    expect(hasOldDay(zero.daily)).to.be.true();
    for (const days of [undefined, '7', '30', '90', '1000']) {
      const body = (await stats('/admin/stats', days).expect(200)).body;
      expect(hasOldDay(body.daily)).to.be.false();
      expect(body.since === null || body.since > oldDay).to.be.true();
    }
    await stats('/admin/stats', 'abc').expect(400);
  });

  it('counts road reports older than a year only for all time, with the first day', async () => {
    const all = (await stats('/admin/road-reports/stats', 'all').expect(200)).body;
    expect(all.perDay.some((d: {day: string; type: string}) => d.day === oldDay && d.type === 'works')).to.be.true();
    expect(all.since <= oldDay).to.be.true();
    const year = (await stats('/admin/road-reports/stats', '365').expect(200)).body;
    expect(year.perDay.some((d: {day: string}) => d.day === oldDay)).to.be.false();
    await stats('/admin/road-reports/stats', 'forever').expect(400);
  });

  it('keeps the recording gaps with the trip: over a minute between two points of one segment', async () => {
    const sessionId = crypto.randomUUID();
    const start = Date.now() - 3600_000;
    await pool.query(
      `INSERT INTO tracking_sessions (id, user_id, status, started_at) VALUES ($1, $2, 'stopped', $3)`,
      [sessionId, userId, new Date(start)],
    );
    // A gap of 90 s in the first segment; the pause before the second one is not a gap.
    const segments = [crypto.randomUUID(), crypto.randomUUID()];
    const points: [number, number][] = [
      [0, 0],
      [0, 30],
      [0, 120],
      [0, 150],
      [1, 600],
      [1, 630],
    ];
    for (const [i, seg] of segments.entries())
      await pool.query(
        `INSERT INTO tracking_segments (id, session_id, user_id, seq, started_at) VALUES ($1, $2, $3, $4, $5)`,
        [seg, sessionId, userId, i, new Date(start)],
      );
    for (const [seg, s] of points)
      await pool.query(
        `INSERT INTO location_points (id, session_id, segment_id, user_id, recorded_at, geom)
         VALUES ($1, $2, $3, $4, $5, ST_SetSRID(ST_MakePoint(36.3 + $6 * 0.0001, 33.5, 0), 4326)::geography)`,
        [crypto.randomUUID(), sessionId, segments[seg], userId, new Date(start + s * 1000), s],
      );
    await pool.query('SELECT rebuild_session_route($1)', [sessionId]);
    const {rows} = await pool.query(
      'SELECT gap_count, point_count FROM recording_battery WHERE session_id = $1',
      [sessionId],
    );
    expect(rows[0]).to.eql({gap_count: 1, point_count: 6});
  });
});
