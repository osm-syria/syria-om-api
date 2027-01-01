import {Client, createRestAppClient, expect, givenHttpServerConfig} from '@loopback/testlab';
import crypto from 'crypto';
import {Pool} from 'pg';
import {SyriaOmApiApplication} from '../src/application';
import {config} from '../src/config';

/**
 * Sending places between the devices of one account and the bookmark lists kept on the server, against a real
 * database (skipped without one, like api.test.ts).
 */
describe('Places between devices and bookmark lists (integration)', function () {
  let app: SyriaOmApiApplication;
  let client: Client;
  const phone = '+963933' + String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
  const otherPhone = '+963934' + String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
  const deviceA = crypto.randomUUID();
  const deviceB = crypto.randomUUID();
  const deviceC = crypto.randomUUID();
  const oldDevice = crypto.randomUUID();
  let authA = '';
  let authB = '';
  let authC = '';
  let authAnonymous = '';
  let anonymousDevice = '';
  const place = {lat: 33.5138, lon: 36.2765, name: 'ساحة الأمويين', note: 'Meet here'};

  const pinLogin = async (p: string, device: string, model: string) => {
    const res = await client
      .post('/auth/pin/login')
      .send({phone: p, pin: '135790', device: {id: device, model, flavor: 'google'}})
      .expect(200);
    return `Bearer ${res.body.accessToken}`;
  };

  before(async function () {
    const pool = new Pool({connectionString: config.databaseUrl, connectionTimeoutMillis: 2000});
    let reachable = false;
    try {
      await pool.query('SELECT 1');
      reachable = true;
    } catch {
      console.log('    (database not reachable, integration tests skipped)');
    } finally {
      await pool.end();
    }
    if (!reachable) return this.skip();
    app = new SyriaOmApiApplication({rest: givenHttpServerConfig()});
    await app.boot();
    await app.migrateAndSeed();
    await app.start();
    client = createRestAppClient(app);

    authA = await pinLogin(phone, deviceA, 'Pixel 5');
    authB = await pinLogin(phone, deviceB, 'Galaxy Tab');
    authC = await pinLogin(otherPhone, deviceC, 'Other phone');
    anonymousDevice = crypto.randomUUID();
    const anon = await client
      .post('/auth/device')
      .send({secret: crypto.randomBytes(32).toString('base64url'), device: {id: anonymousDevice}})
      .expect(200);
    authAnonymous = `Bearer ${anon.body.accessToken}`;
  });

  after(async () => {
    if (!app) return;
    const pool = new Pool({connectionString: config.databaseUrl});
    await pool.query('DELETE FROM devices WHERE id = ANY($1::uuid[])', [
      [deviceA, deviceB, deviceC, oldDevice, anonymousDevice],
    ]);
    await pool.query('DELETE FROM users WHERE phone_e164 = ANY($1)', [[phone, otherPhone]]);
    await pool.end();
    await client.delete('/me').set('Authorization', authAnonymous);
    await app.stop();
  });

  it('refuses anonymous accounts with phone_account_required', async () => {
    const res = await client.get(`/me/devices?deviceId=${anonymousDevice}`).set('Authorization', authAnonymous).expect(403);
    expect(res.body.error.code).to.equal('phone_account_required');
    await client.get('/me/lists').set('Authorization', authAnonymous).expect(403);
    await client.get('/me/lists').expect(401);
  });

  it('lists the devices signed in to the account, and renames one', async () => {
    const res = await client.get(`/me/devices?deviceId=${deviceA}`).set('Authorization', authA).expect(200);
    const ids = res.body.devices.map((d: {id: string}) => d.id);
    expect(ids).to.containDeep([deviceA, deviceB]);
    expect(ids).to.not.containEql(deviceC);
    expect(res.body.devices.find((d: {id: string}) => d.id === deviceA).current).to.be.true();

    await client.patch(`/me/devices/${deviceB}`).set('Authorization', authA).send({name: 'Tablet at home'}).expect(200);
    await client.patch(`/me/devices/${deviceA}`).set('Authorization', authC).send({name: 'Mine now'}).expect(404);
    const again = await client.get(`/me/devices?deviceId=${deviceA}`).set('Authorization', authA).expect(200);
    expect(again.body.devices.find((d: {id: string}) => d.id === deviceB).name).to.equal('Tablet at home');
    // Another user's device cannot be used as "this device".
    await client.get(`/me/devices?deviceId=${deviceC}`).set('Authorization', authA).expect(400);
  });

  it('sends a place to another device of the account, delivered once', async () => {
    await client
      .post('/me/places/send')
      .set('Authorization', authA)
      .send({deviceId: deviceA, toDeviceIds: [deviceC], place})
      .expect(400);
    const sent = await client
      .post('/me/places/send')
      .set('Authorization', authA)
      .send({deviceId: deviceA, toDeviceIds: [deviceB], place})
      .expect(200);
    expect(sent.body.sent).to.equal(1);

    // Nothing for the sender, the place for B, with the name B was given.
    const none = await client.get(`/me/places/incoming?deviceId=${deviceA}`).set('Authorization', authA).expect(200);
    expect(none.body.places).to.have.length(0);
    const inbox = await client.get(`/me/places/incoming?deviceId=${deviceB}`).set('Authorization', authB).expect(200);
    expect(inbox.body.places).to.have.length(1);
    expect(inbox.body.places[0]).to.containDeep({lat: place.lat, lon: place.lon, name: place.name, note: place.note, fromDeviceName: 'Pixel 5'});

    // Another user cannot take it; B's ack deletes it.
    const id = inbox.body.places[0].id;
    const stolen = await client.post('/me/places/incoming/ack').set('Authorization', authC).send({deviceId: deviceC, ids: [id]}).expect(200);
    expect(stolen.body.acked).to.equal(0);
    const acked = await client.post('/me/places/incoming/ack').set('Authorization', authB).send({deviceId: deviceB, ids: [id]}).expect(200);
    expect(acked.body.acked).to.equal(1);
    const after = await client.get(`/me/places/incoming?deviceId=${deviceB}`).set('Authorization', authB).expect(200);
    expect(after.body.places).to.have.length(0);
  });

  it('stops listing a device once it signs out', async () => {
    const device = crypto.randomUUID();
    const res = await client
      .post('/auth/pin/login')
      .send({phone, pin: '135790', device: {id: device, model: 'Old phone'}})
      .expect(200);
    const listed = async () =>
      (await client.get(`/me/devices?deviceId=${deviceA}`).set('Authorization', authA).expect(200)).body.devices.map(
        (d: {id: string}) => d.id,
      );
    expect(await listed()).to.containEql(device);
    await client.post('/auth/logout').send({refreshToken: res.body.refreshToken}).expect(200);
    expect(await listed()).to.not.containEql(device);
    await client
      .post('/me/places/send')
      .set('Authorization', authA)
      .send({deviceId: deviceA, toDeviceIds: [device], place})
      .expect(400);
  });

  it('removes an old device: signed out, its waiting places deleted, its row kept', async () => {
    const login = await client
      .post('/auth/pin/login')
      .send({phone, pin: '135790', device: {id: oldDevice, model: 'Galaxy A52'}})
      .expect(200);
    const listed = async () =>
      (await client.get(`/me/devices?deviceId=${deviceA}`).set('Authorization', authA).expect(200)).body.devices.map(
        (d: {id: string}) => d.id,
      );
    const sendToOld = () =>
      client
        .post('/me/places/send')
        .set('Authorization', authA)
        .send({deviceId: deviceA, toDeviceIds: [oldDevice], place});
    const remove = (id: string, auth = authA, from: string = deviceA) =>
      client.delete(`/me/devices/${id}?deviceId=${from}`).set('Authorization', auth);
    expect(await listed()).to.containEql(oldDevice);
    await sendToOld().expect(200);

    // Not the device asking, not another account's device, not an anonymous account.
    await remove(deviceA).expect(400);
    await remove(deviceC).expect(404);
    await remove('not-a-uuid').expect(404);
    await remove(oldDevice, authAnonymous, anonymousDevice).expect(403);

    const res = await remove(oldDevice).expect(200);
    expect(res.body).to.containDeep({id: oldDevice, removed: true, placesDeleted: 1});
    expect(await listed()).to.not.containEql(oldDevice);
    await sendToOld().expect(400);
    await client.post('/auth/refresh').send({refreshToken: login.body.refreshToken}).expect(401);

    const pool = new Pool({connectionString: config.databaseUrl});
    try {
      expect((await pool.query('SELECT 1 FROM devices WHERE id = $1', [oldDevice])).rowCount).to.equal(1);
      expect((await pool.query('SELECT 1 FROM shared_places WHERE to_device_id = $1', [oldDevice])).rowCount).to.equal(0);
      const event = await pool.query(
        "SELECT device_id, payload FROM activity_events WHERE type = 'device_removed' AND payload->>'device' = $1",
        [oldDevice],
      );
      expect(event.rows[0]).to.containDeep({device_id: deviceA, payload: {device: oldDevice, places: 1}});
    } finally {
      await pool.end();
    }

    // Still in use, it signs in again and is back in the list.
    await client
      .post('/auth/pin/login')
      .send({phone, pin: '135790', device: {id: oldDevice, model: 'Galaxy A52'}})
      .expect(200);
    expect(await listed()).to.containEql(oldDevice);
  });

  it('keeps lists by file name with versions, and refuses to overwrite another device change', async () => {
    const file = encodeURIComponent('أماكني.kml');
    const kml1 = '<?xml version="1.0"?><kml><Document><name>أماكني</name></Document></kml>';
    const kml2 = kml1.replace('</Document>', '<Placemark/></Document>');

    const put1 = await client.put(`/me/lists/${file}`).set('Authorization', authA).send({deviceId: deviceA, kml: kml1}).expect(200);
    expect(put1.body.version).to.equal(1);
    // B also made a list with that name without knowing A's: a conflict, not an overwrite.
    const clash = await client.put(`/me/lists/${file}`).set('Authorization', authB).send({deviceId: deviceB, kml: kml2}).expect(409);
    expect(clash.body.error.code).to.equal('version_conflict');

    const lists = await client.get('/me/lists').set('Authorization', authB).expect(200);
    const entry = lists.body.lists.find((l: {fileName: string}) => l.fileName === 'أماكني.kml');
    expect(entry).to.containDeep({version: 1, deleted: false, modifiedByName: 'Pixel 5'});
    const got = await client.get(`/me/lists/${file}`).set('Authorization', authB).expect(200);
    expect(got.body.kml).to.equal(kml1);

    const put2 = await client
      .put(`/me/lists/${file}`)
      .set('Authorization', authB)
      .send({deviceId: deviceB, baseVersion: 1, kml: kml2})
      .expect(200);
    expect(put2.body.version).to.equal(2);
    // A still had version 1.
    await client.put(`/me/lists/${file}`).set('Authorization', authA).send({deviceId: deviceA, baseVersion: 1, kml: kml1}).expect(409);
    await client.delete(`/me/lists/${file}?deviceId=${deviceA}&baseVersion=1`).set('Authorization', authA).expect(409);

    const deleted = await client.delete(`/me/lists/${file}?deviceId=${deviceA}&baseVersion=2`).set('Authorization', authA).expect(200);
    expect(deleted.body.version).to.equal(3);
    const gone = await client.get('/me/lists').set('Authorization', authB).expect(200);
    expect(gone.body.lists.find((l: {fileName: string}) => l.fileName === 'أماكني.kml')).to.containDeep({version: 3, deleted: true});
    await client.get(`/me/lists/${file}`).set('Authorization', authB).expect(404);
    // A device that never had it may bring it back.
    const back = await client.put(`/me/lists/${file}`).set('Authorization', authB).send({deviceId: deviceB, kml: kml2}).expect(200);
    expect(back.body.version).to.equal(4);

    // The other user does not see these lists; no folders in names.
    const other = await client.get('/me/lists').set('Authorization', authC).expect(200);
    expect(other.body.lists).to.have.length(0);
    await client.get(`/me/lists/${encodeURIComponent('../x.kml')}`).set('Authorization', authA).expect(400);
    await client.put('/me/lists/notes.txt').set('Authorization', authA).send({deviceId: deviceA, kml: kml1}).expect(400);
  });

  it('takes a large list and counts it for the admin, never showing the places', async () => {
    const big = '<kml><Document>' + '<Placemark><name>x</name></Placemark>'.repeat(60_000) + '</Document></kml>';
    expect(big.length).to.be.greaterThan(2_000_000);
    await client.put('/me/lists/big.kml').set('Authorization', authA).send({deviceId: deviceA, kml: big}).expect(200);

    const admin = await client
      .post('/auth/admin/login')
      .send({phone: config.adminPhone, password: config.adminPassword})
      .expect(200);
    const stats = await client.get('/admin/stats').set('Authorization', `Bearer ${admin.body.accessToken}`).expect(200);
    expect(stats.body.devicePlaces.places_sent).to.be.greaterThanOrEqual(1);
    expect(stats.body.devicePlaces.lists).to.be.greaterThanOrEqual(2);
    expect(JSON.stringify(stats.body)).to.not.containEql('ساحة الأمويين');
  });

  it('deletes places and lists with the account', async () => {
    await client
      .post('/me/places/send')
      .set('Authorization', authB)
      .send({deviceId: deviceB, toDeviceIds: [deviceA], place})
      .expect(200);
    const me = await client.get('/me').set('Authorization', authA).expect(200);
    await client.delete('/me').set('Authorization', authA).expect(200);
    const pool = new Pool({connectionString: config.databaseUrl});
    try {
      const left = await pool.query(
        `SELECT (SELECT count(*) FROM shared_places WHERE user_id = $1)
              + (SELECT count(*) FROM bookmark_lists WHERE user_id = $1) AS n`,
        [me.body.user.id],
      );
      expect(Number(left.rows[0].n)).to.equal(0);
    } finally {
      await pool.end();
    }
  });
});
