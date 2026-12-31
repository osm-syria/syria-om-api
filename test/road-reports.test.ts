import {Client, createRestAppClient, expect, givenHttpServerConfig} from '@loopback/testlab';
import crypto from 'crypto';
import {Pool} from 'pg';
import {SyriaOmApiApplication} from '../src/application';
import {config} from '../src/config';
import {
  applyAnswer,
  bearingDiff,
  distanceM,
  isSameReport,
  ReportState,
  REPORTS_PER_HOUR,
  ROAD_REPORT_TTL_MS,
} from '../src/services/road-reports.rules';

describe('road report rules', () => {
  it('measures distances and directions', () => {
    // 0.001 degree of latitude is about 111 m.
    expect(Math.round(distanceM(33.5, 36.3, 33.501, 36.3))).to.equal(111);
    expect(bearingDiff(350, 10)).to.equal(20);
    expect(bearingDiff(10, 350)).to.equal(20);
    expect(bearingDiff(90, 270)).to.equal(180);
  });

  it('merges the same type close by in the same direction only', () => {
    const a = {type: 'accident' as const, lat: 33.5, lon: 36.3, bearing: 90, otherSide: false};
    expect(isSameReport(a, {...a, lat: 33.501})).to.be.true();
    expect(isSameReport(a, {...a, lat: 33.502})).to.be.false(); // 222 m
    expect(isSameReport(a, {...a, bearing: 130})).to.be.true(); // 40°
    expect(isSameReport(a, {...a, bearing: 140})).to.be.false(); // 50°
    expect(isSameReport(a, {...a, bearing: 270})).to.be.false(); // the other direction
    expect(isSameReport(a, {...a, bearing: null})).to.be.true();
    expect(isSameReport(a, {...a, type: 'jam'})).to.be.false();
    expect(isSameReport(a, {...a, otherSide: true})).to.be.false();
  });

  it('keeps a confirmed report alive and removes it after two "No" in a row', () => {
    const t0 = Date.UTC(2026, 0, 1);
    const report: ReportState = {
      type: 'accident',
      status: 'active',
      confirmations: 0,
      denials: 0,
      denialsInRow: 0,
      lastConfirmedAt: t0,
      expiresAt: t0 + ROAD_REPORT_TTL_MS.accident,
    };
    const later = t0 + 90 * 60 * 1000;
    const yes = applyAnswer(report, true, later);
    const expiresAt = later + ROAD_REPORT_TTL_MS.accident;
    expect(yes).to.containDeep({confirmations: 1, lastConfirmedAt: later, expiresAt});
    const no = applyAnswer(yes, false, later);
    expect(no).to.containDeep({status: 'active', denials: 1, denialsInRow: 1});
    // A "yes" between two "No" starts the count again.
    expect(applyAnswer(applyAnswer(no, true, later), false, later).status).to.equal('active');
    expect(applyAnswer(no, false, later)).to.containDeep({status: 'removed', denials: 2});
    // A confirmation never shortens a long report.
    const pothole = {...report, type: 'pothole' as const, expiresAt: t0 + ROAD_REPORT_TTL_MS.pothole};
    expect(applyAnswer(pothole, true, t0 + 1000).expiresAt).to.equal(t0 + ROAD_REPORT_TTL_MS.pothole + 1000);
  });
});

describe('road reports (integration)', function () {
  let app: SyriaOmApiApplication;
  let client: Client;
  let pool: Pool;
  let admin = '';
  const users: {auth: string; id: string; device: string}[] = [];
  // A road east of Damascus, far from other tests' data.
  const lat = 33.3 + Math.random() / 10;
  const lon = 36.6 + Math.random() / 10;
  const box = {minLat: lat - 0.01, minLon: lon - 0.01, maxLat: lat + 0.01, maxLon: lon + 0.01};

  const report = (over: Record<string, unknown> = {}) => ({
    id: crypto.randomUUID(),
    type: 'accident',
    lat,
    lon,
    accuracy: 6,
    bearing: 90,
    speed: 50,
    reportedAt: new Date().toISOString(),
    ...over,
  });
  const send = (user: number, body: object) =>
    client.post('/road-reports').set('Authorization', users[user].auth).send(body);
  const list = async (user: number) =>
    (await client.get('/road-reports').query(box).set('Authorization', users[user].auth).expect(200)).body.reports;
  const answer = (user: number, id: string, stillThere: boolean) =>
    client.post(`/road-reports/${id}/answers`).set('Authorization', users[user].auth).send({stillThere});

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
    // Anonymous accounts, like most drivers who do not sign in.
    for (let i = 0; i < 5; i++) {
      const device = crypto.randomUUID();
      const res = await client
        .post('/auth/device')
        .send({secret: crypto.randomBytes(32).toString('base64url'), device: {id: device}})
        .expect(200);
      users.push({auth: `Bearer ${res.body.accessToken}`, id: res.body.user.id, device});
    }
    const adminLogin = await client
      .post('/auth/admin/login')
      .send({phone: config.adminPhone, password: config.adminPassword})
      .expect(200);
    admin = `Bearer ${adminLogin.body.accessToken}`;
  });

  after(async () => {
    if (!app) return;
    for (const u of users) await client.delete('/me').set('Authorization', u.auth);
    await pool.end();
    await app.stop();
  });

  it('needs a sign-in and checks the report', async () => {
    await client.post('/road-reports').send(report()).expect(401);
    await send(0, report({type: 'checkpoint'})).expect(422);
    await send(0, report({bearing: 400})).expect(422);
    await client.get('/road-reports').query({...box, maxLat: lat + 2}).set('Authorization', users[0].auth).expect(400);
  });

  it('stores a report once, shows it without its reporter, and merges the same accident', async () => {
    const first = report({deviceId: users[0].device});
    const sent = await send(0, first).expect(200);
    expect(sent.body).to.eql({id: first.id, status: 'active', reportId: first.id});
    await send(0, first).expect(200);
    // The same id from someone else.
    await send(1, first).expect(409);

    const seen = (await list(1)).find((r: {id: string}) => r.id === first.id);
    expect(seen).to.containDeep({type: 'accident', confirmations: 0, mine: false, answered: false, bearing: 90});
    expect(seen).to.not.have.property('userId');
    expect((await list(0)).find((r: {id: string}) => r.id === first.id).mine).to.be.true();

    // Another driver 50 m further, same direction: the same accident, confirmed once.
    const same = report({lon: lon + 0.0005, bearing: 100});
    const merged = await send(1, same).expect(200);
    expect(merged.body).to.eql({id: same.id, status: 'merged', reportId: first.id});
    const after = (await list(1)).filter((r: {type: string}) => r.type === 'accident');
    expect(after.length).to.equal(1);
    expect(after[0]).to.containDeep({confirmations: 1, mine: true, answered: true});

    // The other direction of the road: a report of its own.
    const opposite = await send(2, report({bearing: 270})).expect(200);
    expect(opposite.body.status).to.equal('active');
  });

  it('keeps one answer per user, refuses own reports, and removes a report after two "No"', async () => {
    const jam = report({type: 'jam', lat: lat + 0.005});
    await send(0, jam).expect(200);
    await answer(0, jam.id, true).expect(422);
    expect((await answer(1, jam.id, true).expect(200)).body).to.eql({status: 'active', confirmations: 1, denials: 0});
    await answer(1, jam.id, false).expect(409);
    expect((await answer(2, jam.id, false).expect(200)).body.status).to.equal('active');
    expect((await answer(3, jam.id, false).expect(200)).body).to.eql({status: 'removed', confirmations: 1, denials: 2});
    expect((await list(4)).some((r: {id: string}) => r.id === jam.id)).to.be.false();
    // Answering a removed report changes nothing.
    expect((await answer(4, jam.id, true).expect(200)).body.status).to.equal('removed');
    await answer(4, crypto.randomUUID(), true).expect(404);
  });

  it('does not show late reports, and expires old ones', async () => {
    const reportedAt = new Date(Date.now() - 31 * 60_000).toISOString();
    const late = report({type: 'flood', lat: lat - 0.005, reportedAt});
    expect((await send(3, late).expect(200)).body.status).to.equal('late');
    expect((await list(4)).some((r: {id: string}) => r.id === late.id)).to.be.false();

    const pothole = report({type: 'pothole', lat: lat - 0.006});
    await send(3, pothole).expect(200);
    await pool.query(`UPDATE road_reports SET expires_at = now() - interval '1 minute' WHERE id = $1`, [pothole.id]);
    expect((await list(4)).some((r: {id: string}) => r.id === pothole.id)).to.be.false();
    await app.get<{runOnce(): Promise<void>}>('services.MaintenanceService').then(m => m.runOnce());
    const row = await pool.query(`SELECT status, ended_at IS NOT NULL AS ended FROM road_reports WHERE id = $1`, [
      pothole.id,
    ]);
    expect(row.rows[0]).to.eql({status: 'expired', ended: true});
  });

  it('limits the reports an hour per user', async () => {
    const user = 4;
    for (let i = 0; i < REPORTS_PER_HOUR; i++)
      await send(user, report({type: 'object', lat: lat + 0.002 * i, lon: lon + 0.003})).expect(200);
    const res = await send(user, report({type: 'object', lat: lat - 0.009})).expect(429);
    expect(res.body.error.code).to.equal('too_many_reports');
  });

  it('lists, explains and removes reports in the dashboard, with statistics', async () => {
    await client.get('/admin/road-reports').set('Authorization', users[0].auth).expect(403);
    const res = await client
      .get('/admin/road-reports')
      .query({type: 'accident'})
      .set('Authorization', admin)
      .expect(200);
    const accident = res.body.items.find((r: {userId: string}) => r.userId === users[0].id);
    expect(accident).to.containDeep({status: 'active', confirmations: 1, anonymous: true});
    const answers = await client
      .get(`/admin/road-reports/${accident.id}/answers`)
      .set('Authorization', admin)
      .expect(200);
    expect(answers.body).to.containDeep([{stillThere: true, userId: users[1].id}]);

    await client.delete(`/admin/road-reports/${accident.id}`).set('Authorization', admin).expect(200);
    await client.delete(`/admin/road-reports/${accident.id}`).set('Authorization', admin).expect(404);
    expect((await list(2)).some((r: {id: string}) => r.id === accident.id)).to.be.false();

    const stats = await client.get('/admin/road-reports/stats').set('Authorization', admin).expect(200);
    expect(stats.body.perType.map((t: {type: string}) => t.type)).to.containDeep(['accident', 'jam']);
    expect(stats.body.perDay.length).to.be.greaterThan(0);
  });

  it('deletes the reports and answers with the account', async () => {
    await client.delete('/me').set('Authorization', users[1].auth).expect(200);
    const left = await pool.query(
      `SELECT (SELECT count(*)::int FROM road_reports WHERE user_id = $1) AS reports,
              (SELECT count(*)::int FROM road_report_answers WHERE user_id = $1) AS answers`,
      [users[1].id],
    );
    expect(left.rows[0]).to.eql({reports: 0, answers: 0});
  });
});
