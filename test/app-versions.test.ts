import {Client, createRestAppClient, expect, givenHttpServerConfig} from '@loopback/testlab';
import crypto from 'crypto';
import {promises as fs} from 'fs';
import os from 'os';
import path from 'path';
import {Pool} from 'pg';
import {SyriaOmApiApplication} from '../src/application';
import {config} from '../src/config';
import {compareReleases, readLatestReleases, releaseOf, summarizeVersions} from '../src/services/app-versions';

describe('app versions', () => {
  it('keeps the release of a version name', () => {
    expect(releaseOf('2026.12.30-6-Google')).to.equal('2026.12.30-6');
    expect(releaseOf('2026.12.30-6-Huawei-debug')).to.equal('2026.12.30-6');
    expect(releaseOf('test')).to.be.null();
    expect(releaseOf(null)).to.be.null();
  });

  it('orders releases by date, then by the build number of that day', () => {
    expect(compareReleases('2026.12.30-10', '2026.12.30-9')).to.be.greaterThan(0);
    expect(compareReleases('2026.12.04-2', '2026.11.29-3')).to.be.greaterThan(0);
    expect(compareReleases('2026.12.30-6', '2026.12.30-6')).to.equal(0);
  });

  it('compares each device with the latest release of its build, and lists the releases in use', () => {
    const latest = {google: '2026.12.30-6', huawei: '2026.12.30-6'};
    const summary = summarizeVersions(
      [
        {version: '2026.12.30-6', flavor: 'google', active: 2, total: 2},
        {version: '2026.12.30-6', flavor: 'huawei', active: 1, total: 1},
        {version: '2026.12.04-2', flavor: 'google', active: 5, total: 6},
        {version: null, flavor: 'google', active: 1, total: 1},
      ],
      latest,
    );
    expect(summary).to.containDeep({active: 9, total: 10, onLatest: 3, noVersion: 1});
    expect(summary.versions).to.eql([
      {version: '2026.12.30-6', devices: 3},
      {version: '2026.12.04-2', devices: 5},
      {version: null, devices: 1},
    ]);
    // Without version.json nothing can be called latest.
    expect(summarizeVersions([], {}).onLatest).to.be.null();
  });

  it('reads the latest releases from version.json, and nothing when it is missing', async () => {
    const file = path.join(os.tmpdir(), `version-${crypto.randomUUID()}.json`);
    await fs.writeFile(file, JSON.stringify({google: {versionName: '2026.12.30-6-Google'}, huawei: {}}));
    try {
      expect(await readLatestReleases(file)).to.eql({google: '2026.12.30-6'});
    } finally {
      await fs.unlink(file);
    }
    expect(await readLatestReleases(file)).to.eql({});
  });
});

/** Seeded devices on releases of a far year, so other test data never matches them. */
describe('devices with the app (integration)', function () {
  let app: SyriaOmApiApplication;
  let client: Client;
  let pool: Pool;
  let auth = '';
  const phoneA = '+963955' + String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
  const phoneB = '+963956' + String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
  let userA = '';
  let userB = '';
  const orphan = crypto.randomUUID();
  const versionFile = path.join(os.tmpdir(), `version-${crypto.randomUUID()}.json`);
  const savedVersionFile = config.appVersionFile;

  before(async function () {
    pool = new Pool({connectionString: config.databaseUrl, connectionTimeoutMillis: 2000});
    try {
      await pool.query('SELECT 1');
    } catch {
      await pool.end();
      return this.skip();
    }
    app = new SyriaOmApiApplication({rest: givenHttpServerConfig()});
    await app.boot();
    await app.migrateAndSeed();
    await app.start();
    client = createRestAppClient(app);

    await fs.writeFile(
      versionFile,
      JSON.stringify({google: {versionName: '2099.01.01-3-Google'}, huawei: {versionName: '2099.01.01-3-Huawei'}}),
    );
    config.appVersionFile = versionFile;

    const user = async (phone: string) =>
      (await pool.query<{id: string}>('INSERT INTO users (phone_e164) VALUES ($1) RETURNING id', [phone])).rows[0].id;
    userA = await user(phoneA);
    userB = await user(phoneB);
    const device = async (userId: string | null, flavor: string, version: string | null, daysAgo = 0) => {
      const id = crypto.randomUUID();
      await pool.query(
        `INSERT INTO devices (id, user_id, flavor, app_version, last_seen_at)
         VALUES ($1, $2, $3, $4, now() - ($5 || ' days')::interval)`,
        [id, userId, flavor, version, String(daysAgo)],
      );
      return id;
    };
    const sync = (userId: string, deviceId: string, version: string) =>
      pool.query('INSERT INTO sync_batches (user_id, device_id, app_version) VALUES ($1, $2, $3)', [
        userId,
        deviceId,
        version,
      ]);
    // Updated the app without signing in again: the newer version comes from its syncs.
    await sync(userA, await device(userA, 'google', '2099.01.01-2-Google'), '2099.01.01-3-Google');
    // -10 is newer than -9 (an older sync after the sign-in does not take it back).
    await sync(userA, await device(userA, 'google', '2099.01.01-10-Google'), '2099.01.01-9-Google');
    await device(userA, 'huawei', '2099.01.01-3-Huawei');
    await device(userA, 'google', null);
    // Not seen for 40 days: counted in the total only.
    await device(userA, 'google', '2099.01.01-1-Google', 40);
    await device(userB, 'google', '2099.01.01-3-Google');
    // The account was deleted: its device keeps no user and is not counted.
    await pool.query(`INSERT INTO devices (id, user_id, flavor, app_version) VALUES ($1, NULL, 'google', '2099.01.01-3-Google')`, [
      orphan,
    ]);

    const login = await client
      .post('/auth/admin/login')
      .send({phone: config.adminPhone, password: config.adminPassword})
      .expect(200);
    auth = `Bearer ${login.body.accessToken}`;
  });

  after(async () => {
    config.appVersionFile = savedVersionFile;
    if (!app) return;
    await pool.query('DELETE FROM devices WHERE user_id IN ($1, $2) OR id = $3', [userA, userB, orphan]);
    await pool.query('DELETE FROM users WHERE id IN ($1, $2)', [userA, userB]);
    await pool.end();
    await fs.unlink(versionFile).catch(() => undefined);
    await app.stop();
  });

  it('counts the devices seen in 30 days on each release, and those on the latest one', async () => {
    const res = await client.get('/admin/devices/versions').set('Authorization', auth).expect(200);
    expect(res.body.latest).to.eql({google: '2099.01.01-3', huawei: '2099.01.01-3'});
    const devices = (v: string) => res.body.versions.find((r: {version: string}) => r.version === v)?.devices;
    // Two of user A (the newer version from the sync, and Huawei) and one of user B; not the deleted account's.
    expect(devices('2099.01.01-3')).to.equal(3);
    expect(devices('2099.01.01-10')).to.equal(1);
    expect(devices('2099.01.01-2')).to.be.undefined();
    expect(devices('2099.01.01-9')).to.be.undefined();
    // Not seen for 40 days.
    expect(devices('2099.01.01-1')).to.be.undefined();
    // The newest releases come first, and only the seeded devices are on the latest one (or newer).
    expect(res.body.versions[0].version).to.equal('2099.01.01-10');
    expect(res.body.onLatest).to.equal(4);
    expect(res.body.noVersion).to.be.greaterThanOrEqual(1);
    expect(res.body.total).to.be.greaterThanOrEqual(res.body.active + 1);
  });

  it('filters users by the release of their devices, or by a release they are older than', async () => {
    const ids = async (query: string) =>
      (await client.get(`/admin/users?${query}`).set('Authorization', auth).expect(200)).body.items.map(
        (u: {id: string}) => u.id,
      );
    expect(await ids('version=2099.01.01-10')).to.eql([userA]);
    const onLatest = await ids('version=2099.01.01-3-Google');
    expect(onLatest).to.containDeep([userA, userB]);
    // User A still has a device on -1; user B is up to date.
    const older = await ids('versionBefore=2099.01.01-3&q=' + phoneA.slice(-6));
    expect(older).to.eql([userA]);
    expect(await ids('versionBefore=2099.01.01-3&q=' + phoneB.slice(-6))).to.eql([]);
  });
});
