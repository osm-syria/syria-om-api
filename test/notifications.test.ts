import {Client, createRestAppClient, expect, givenHttpServerConfig} from '@loopback/testlab';
import crypto from 'crypto';
import {Pool} from 'pg';
import {SyriaOmApiApplication} from '../src/application';
import {config} from '../src/config';
import {
  checkNotification,
  isQuietHour,
  NotificationInput,
  NotificationsService,
  reachesSignedOut,
} from '../src/services/notifications.service';

const base: NotificationInput = {
  requestId: crypto.randomUUID(),
  titleAr: 'عنوان',
  bodyAr: 'نص',
  tap: {target: 'map'},
};

describe('notifications: checks', () => {
  it('knows the quiet hours of Damascus (22:00 to 08:00, UTC+3)', () => {
    expect(isQuietHour(new Date('2026-12-30T19:00:00Z'))).to.be.true(); // 22:00
    expect(isQuietHour(new Date('2026-12-30T04:59:00Z'))).to.be.true(); // 07:59
    expect(isQuietHour(new Date('2026-12-30T05:00:00Z'))).to.be.false(); // 08:00
    expect(isQuietHour(new Date('2026-12-30T18:59:00Z'))).to.be.false(); // 21:59
  });

  it('keeps only what each target needs, and refuses targets the app does not know', () => {
    const n = checkNotification({
      ...base,
      tap: {target: 'search', value: ' صيدلية '},
      buttons: [{target: 'place', lat: 33.51, lon: 36.29, value: 'الأمويين', labelAr: 'افتح'}],
    });
    expect(n.tap).to.eql({target: 'search', value: 'صيدلية'});
    expect(n.buttons[0]).to.containDeep({target: 'place', lat: 33.51, lon: 36.29, labelAr: 'افتح', labelEn: ''});
    expect(() => checkNotification({...base, tap: {target: 'nowhere' as never}})).to.throw(/unknown target/);
    expect(() => checkNotification({...base, tap: {target: 'web_link', value: 'http://example.com'}})).to.throw(/https/);
    expect(() => checkNotification({...base, tap: {target: 'category', value: 'casino'}})).to.throw(/categories/);
    expect(() => checkNotification({...base, tap: {target: 'website_page', value: '//evil.example'}})).to.throw(/path/);
    expect(() => checkNotification({...base, tap: {target: 'place'}})).to.throw(/coordinates/);
  });

  it('refuses a third button, unknown phone rules and a notification already expired', () => {
    const b = {target: 'map' as const, labelAr: 'زر'};
    expect(() => checkNotification({...base, buttons: [b, b, b]})).to.throw(/two buttons/);
    expect(() => checkNotification({...base, rules: {favouriteColour: 'red'}})).to.throw(/Unknown phone rule/);
    expect(() => checkNotification({...base, rules: {battery: 'full'}})).to.throw(/Invalid value/);
    expect(() => checkNotification({...base, expiresAt: '2020-01-01T00:00:00Z'})).to.throw(/still be valid/);
    expect(checkNotification({...base, rules: {battery: 'limited', appOlderThan: '2026.12.30-6'}}).rules).to.eql({
      battery: 'limited',
      appOlderThan: '2026.12.30-6',
    });
  });

  it('lasts 7 days by default', () => {
    const now = new Date('2026-12-30T10:00:00Z');
    const n = checkNotification(base, now);
    expect(n.expiresAt.getTime() - now.getTime()).to.equal(7 * 86_400_000);
  });

  it('reaches installs without an account only for everyone, or when "not signed in" is chosen', () => {
    expect(reachesSignedOut({audience: 'everyone', userIds: [], signIn: []})).to.be.true();
    expect(reachesSignedOut({audience: 'everyone', userIds: [], signIn: ['phone']})).to.be.false();
    expect(reachesSignedOut({audience: 'everyone', userIds: [], signIn: ['none']})).to.be.true();
    expect(reachesSignedOut({audience: 'users', userIds: ['x'], signIn: []})).to.be.false();
  });
});

describe('notifications (integration)', function () {
  let app: SyriaOmApiApplication;
  let client: Client;
  let pool: Pool;
  let admin = '';
  let user = '';
  let userId = '';
  const deviceId = crypto.randomUUID();
  const phone = '+963958' + String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
  const ids: Record<string, string> = {};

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
    // Noon in Damascus today: away from the quiet hours, inside every notification below.
    const service = await app.get<NotificationsService>('services.NotificationsService');
    const noon = new Date();
    noon.setUTCHours(9, 0, 0, 0);
    service.clock = () => noon;

    const login = await client
      .post('/auth/admin/login')
      .send({phone: config.adminPhone, password: config.adminPassword})
      .expect(200);
    admin = `Bearer ${login.body.accessToken}`;
    await client.post('/auth/otp/request').send({phone}).expect(200);
    const res = await client
      .post('/auth/otp/verify')
      .send({phone, code: config.fakeOtpCode, device: {id: deviceId, flavor: 'google', appVersion: '2026.12.30-6-Google'}})
      .expect(200);
    user = `Bearer ${res.body.accessToken}`;
    userId = res.body.user.id;

    const window = {
      sendAt: new Date(Date.now() - 86_400_000).toISOString(),
      expiresAt: new Date(Date.now() + 6 * 86_400_000).toISOString(),
    };
    const send = async (name: string, extra: Partial<NotificationInput> & {test?: boolean}) => {
      const r = await client
        .post('/admin/notifications')
        .set('Authorization', admin)
        .send({...base, ...window, requestId: crypto.randomUUID(), titleAr: name, ...extra})
        .expect(200);
      ids[name] = r.body.id;
    };
    await send('everyone', {rules: {battery: 'limited'}});
    await send('chosen', {audience: {audience: 'users', userIds: [userId]}});
    await send('telegram', {audience: {signIn: ['telegram']}});
    await send('signedOut', {audience: {signIn: ['none']}});
    await send('test', {test: true});
    await send('cancelled', {});
    await client.post(`/admin/notifications/${ids.cancelled}/cancel`).set('Authorization', admin).expect(200);
  });

  after(async () => {
    if (!app) return;
    await pool.query('DELETE FROM notifications WHERE id = ANY($1::uuid[])', [Object.values(ids)]);
    await pool.query('DELETE FROM users WHERE phone_e164 = $1', [phone]);
    await pool.end();
    await app.stop();
  });

  const titles = (body: {notifications: {id: string; title: {ar: string}}[]}) =>
    body.notifications.filter(n => Object.values(ids).includes(n.id)).map(n => n.title.ar);

  it('gives a signed-in install the notifications of its account, with the phone rules', async () => {
    const res = await client.get('/notifications').set('Authorization', user).expect(200);
    expect(titles(res.body)).to.eql(['everyone', 'chosen']);
    expect(res.body.notifications.find((n: {id: string}) => n.id === ids.everyone).rules).to.eql({battery: 'limited'});
  });

  it('gives installs without an account the notifications for everyone only', async () => {
    const res = await client.get('/notifications').expect(200);
    expect(titles(res.body)).to.eql(['everyone', 'signedOut']);
  });

  it('refuses a token that is not valid, so the app refreshes it', async () => {
    await client.get('/notifications').set('Authorization', 'Bearer nonsense').expect(401);
  });

  it('creates a notification once when the same request is sent twice', async () => {
    const requestId = crypto.randomUUID();
    const first = await client.post('/admin/notifications').set('Authorization', admin).send({...base, requestId}).expect(200);
    const again = await client.post('/admin/notifications').set('Authorization', admin).send({...base, requestId}).expect(200);
    ids.twice = first.body.id;
    expect(again.body).to.eql({id: first.body.id, created: false});
    expect(first.body.created).to.be.true();
  });

  it('counts what the installs did, and warns about users who already got one today', async () => {
    const before = await client
      .post('/admin/notifications/reach')
      .set('Authorization', admin)
      .send({audience: {audience: 'users', userIds: [userId]}})
      .expect(200);
    expect(before.body).to.containDeep({users: 1, devices: 1, got_one_today: 0, signedOut: false});
    await client
      .post('/notifications/events')
      .set('Authorization', user)
      .send({deviceId, events: [{id: ids.everyone, kind: 'received'}, {id: ids.everyone, kind: 'shown'}, {id: ids.everyone, kind: 'button1'}]})
      .expect(204);
    // Without an account: counted, not remembered.
    await client.post('/notifications/events').send({events: [{id: ids.everyone, kind: 'shown'}]}).expect(204);
    const after = await client
      .post('/admin/notifications/reach')
      .set('Authorization', admin)
      .send({audience: {audience: 'users', userIds: [userId]}})
      .expect(200);
    expect(after.body.got_one_today).to.equal(1);
    const list = await client.get('/admin/notifications?limit=50').set('Authorization', admin).expect(200);
    const everyone = list.body.items.find((n: {id: string}) => n.id === ids.everyone);
    expect(everyone).to.containDeep({status: 'active', counts: {received: 1, shown: 2, button1: 1}});
    expect(list.body.items.find((n: {id: string}) => n.id === ids.cancelled).status).to.equal('cancelled');
    expect(list.body.items.find((n: {id: string}) => n.id === ids.test).test).to.be.true();
  });

  it('refuses notifications the app could not open, and keeps them from normal users', async () => {
    await client
      .post('/admin/notifications')
      .set('Authorization', admin)
      .send({...base, requestId: crypto.randomUUID(), tap: {target: 'web_link', value: 'http://example.com'}})
      .expect(422);
    await client.post('/admin/notifications').set('Authorization', user).send(base).expect(403);
    const options = await client.get('/admin/notifications/options').set('Authorization', admin).expect(200);
    expect(options.body.targets.map((t: {key: string}) => t.key)).to.containDeep(['map', 'battery_setting', 'web_link']);
  });

  it('saves a named set of filters', async () => {
    const saved = await client
      .post('/admin/notification-filters')
      .set('Authorization', admin)
      .send({name: 'old versions', audience: {signIn: ['phone']}, rules: {appOlderThan: '2026.12.30-6'}})
      .expect(200);
    const sets = await client.get('/admin/notification-filters').set('Authorization', admin).expect(200);
    expect(sets.body.some((s: {id: string}) => s.id === saved.body.id)).to.be.true();
    await client.del(`/admin/notification-filters/${saved.body.id}`).set('Authorization', admin).expect(204);
  });

  it('sends nothing to a blocked user', async () => {
    await client.patch(`/admin/users/${userId}`).set('Authorization', admin).send({status: 'blocked'}).expect(200);
    const res = await client.get('/notifications').set('Authorization', user).expect(200);
    expect(titles(res.body)).to.eql([]);
  });
});
