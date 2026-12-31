import {Client, createRestAppClient, expect, givenHttpServerConfig} from '@loopback/testlab';
import crypto from 'crypto';
import {Pool} from 'pg';
import {SyriaOmApiApplication} from '../src/application';
import {config} from '../src/config';
import {checkFeedback, MAX_VOICE_BYTES, sniffMedia, USER_MESSAGES_PER_HOUR} from '../src/services/feedback.service';

const pad = (head: number[], size = 64) => Buffer.concat([Buffer.from(head), Buffer.alloc(size - head.length)]);
const JPEG = pad([0xff, 0xd8, 0xff, 0xe0]);
const PNG = pad([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const M4A = pad([0, 0, 0, 0x18, ...Buffer.from('ftypM4A ')]);
const WEBM = pad([0x1a, 0x45, 0xdf, 0xa3]);

describe('feedback media and checks', () => {
  it('reads the type of a file from its first bytes', () => {
    expect(sniffMedia(JPEG)).to.eql({kind: 'image', type: 'image/jpeg'});
    expect(sniffMedia(PNG)).to.eql({kind: 'image', type: 'image/png'});
    expect(sniffMedia(M4A)).to.eql({kind: 'voice', type: 'audio/mp4'});
    expect(sniffMedia(WEBM)).to.eql({kind: 'voice', type: 'audio/webm'});
    expect(sniffMedia(pad([...Buffer.from('OggS')]))).to.eql({kind: 'voice', type: 'audio/ogg'});
    expect(sniffMedia(pad([...Buffer.from('%PDF-1.7')])))
      .to.be.null();
    expect(sniffMedia(Buffer.from([0xff, 0xd8]))).to.be.null();
  });

  it('checks the text, the size and the type of the file', () => {
    const id = crypto.randomUUID();
    expect(checkFeedback({id, kind: 'text', text: '  hello  '}).text).to.equal('hello');
    expect(() => checkFeedback({id, kind: 'text', text: '   '})).to.throw(/needs a text/);
    expect(() => checkFeedback({id, kind: 'voice'})).to.throw(/needs its file/);
    expect(checkFeedback({id, kind: 'voice', media: M4A.toString('base64')}).mediaType).to.equal('audio/mp4');
    // A photo sent as a voice note.
    expect(() => checkFeedback({id, kind: 'voice', media: PNG.toString('base64')})).to.throw(/voice note is/);
    expect(() => checkFeedback({id, kind: 'image', media: M4A.toString('base64')})).to.throw(/photo is/);
    const big = Buffer.concat([M4A, Buffer.alloc(MAX_VOICE_BYTES)]).toString('base64');
    expect(() => checkFeedback({id, kind: 'voice', media: big})).to.throw(/too large/);
    expect(() => checkFeedback({id, kind: 'voice', media: M4A.toString('base64'), durationMs: 10 * 60_000})).to.throw(
      /2 minutes/,
    );
  });
});

describe('feedback chat (integration)', function () {
  let app: SyriaOmApiApplication;
  let client: Client;
  let pool: Pool;
  let admin = '';
  let user = '';
  let other = '';
  let anonymous = '';
  let userId = '';
  const deviceId = crypto.randomUUID();
  const otherDevice = crypto.randomUUID();
  const anonymousDevice = crypto.randomUUID();
  const phone = '+963959' + String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
  const otherPhone = '+963957' + String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');

  const pinLogin = async (p: string, device: string) => {
    const res = await client
      .post('/auth/pin/login')
      .send({phone: p, pin: '246813', device: {id: device, model: 'Test phone', flavor: 'google'}})
      .expect(200);
    return res;
  };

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
    const login = await pinLogin(phone, deviceId);
    user = `Bearer ${login.body.accessToken}`;
    userId = login.body.user.id;
    other = `Bearer ${(await pinLogin(otherPhone, otherDevice)).body.accessToken}`;
    const anon = await client
      .post('/auth/device')
      .send({secret: crypto.randomBytes(32).toString('base64url'), device: {id: anonymousDevice}})
      .expect(200);
    anonymous = `Bearer ${anon.body.accessToken}`;
    const adminLogin = await client
      .post('/auth/admin/login')
      .send({phone: config.adminPhone, password: config.adminPassword})
      .expect(200);
    admin = `Bearer ${adminLogin.body.accessToken}`;
  });

  after(async () => {
    if (!app) return;
    await client.delete('/me').set('Authorization', anonymous);
    await pool.query('DELETE FROM devices WHERE id = ANY($1::uuid[])', [[deviceId, otherDevice]]);
    await pool.query('DELETE FROM users WHERE phone_e164 = ANY($1)', [[phone, otherPhone]]);
    await pool.end();
    await app.stop();
  });

  it('needs a sign-in, and a phone account', async () => {
    await client.get('/me/feedback').expect(401);
    const res = await client.get('/me/feedback').set('Authorization', anonymous).expect(403);
    expect(res.body.error.code).to.equal('phone_account_required');
    await client
      .post('/me/feedback')
      .set('Authorization', anonymous)
      .send({id: crypto.randomUUID(), kind: 'text', text: 'hi'})
      .expect(403);
  });

  it('stores a message once when it is sent twice, with its place', async () => {
    const msg = {
      id: crypto.randomUUID(),
      kind: 'text',
      text: 'The road at https://example.org is closed',
      lat: 33.5138,
      lon: 36.2765,
      accuracy: 8,
      locatedAt: new Date().toISOString(),
      clientAt: new Date().toISOString(),
      deviceId,
    };
    const first = await client.post('/me/feedback').set('Authorization', user).send(msg).expect(200);
    const again = await client.post('/me/feedback').set('Authorization', user).send(msg).expect(200);
    expect(again.body.seq).to.equal(first.body.seq);
    expect(first.body).to.containDeep({sender: 'user', kind: 'text', lat: 33.5138, lon: 36.2765, seenAt: null});
    const n = await pool.query('SELECT count(*)::int AS n, max(device_id::text) AS device FROM feedback_messages WHERE id = $1', [
      msg.id,
    ]);
    expect(n.rows[0]).to.eql({n: 1, device: deviceId});
    // The same id in another conversation.
    await client.post('/me/feedback').set('Authorization', other).send(msg).expect(409);
  });

  it('checks the size and the type of voice notes and photos', async () => {
    const voice = {id: crypto.randomUUID(), kind: 'voice', media: M4A.toString('base64'), durationMs: 4200};
    const res = await client.post('/me/feedback').set('Authorization', user).send(voice).expect(200);
    expect(res.body).to.containDeep({kind: 'voice', mediaType: 'audio/mp4', mediaSize: M4A.length, durationMs: 4200});
    await client
      .post('/me/feedback')
      .set('Authorization', user)
      .send({id: crypto.randomUUID(), kind: 'image', media: M4A.toString('base64')})
      .expect(415);
    const big = Buffer.concat([JPEG, Buffer.alloc(3 * 1024 * 1024)]).toString('base64');
    const tooBig = await client
      .post('/me/feedback')
      .set('Authorization', user)
      .send({id: crypto.randomUUID(), kind: 'image', media: big})
      .expect(413);
    expect(tooBig.body.error.code).to.equal('media_too_large');
  });

  it('serves a file only to its user and to admins', async () => {
    const photo = {id: crypto.randomUUID(), kind: 'image', media: JPEG.toString('base64')};
    await client.post('/me/feedback').set('Authorization', user).send(photo).expect(200);
    const mine = await client.get(`/feedback/media/${photo.id}`).set('Authorization', user).expect(200);
    expect(mine.headers['content-type']).to.match(/image\/jpeg/);
    expect(Buffer.compare(mine.body as Buffer, JPEG)).to.equal(0);
    await client.get(`/feedback/media/${photo.id}`).set('Authorization', admin).expect(200);
    await client.get(`/feedback/media/${photo.id}`).set('Authorization', other).expect(404);
    await client.get(`/feedback/media/${photo.id}`).expect(401);
  });

  it('shows the conversation to admins, with replies, seen and read status', async () => {
    const list = await client.get('/admin/feedback').set('Authorization', admin).expect(200);
    const conversation = list.body.items.find((c: {userId: string}) => c.userId === userId);
    expect(conversation).to.containDeep({phone, total: 3, unseen: 3});
    const unseen = await client.get('/admin/feedback/unseen').set('Authorization', admin).expect(200);
    expect(unseen.body.messages).to.be.greaterThanOrEqual(3);

    // Users cannot use the admin side.
    await client.get('/admin/feedback').set('Authorization', user).expect(403);

    const open = await client.get(`/admin/feedback/${userId}`).set('Authorization', admin).expect(200);
    expect(open.body.user.phone).to.equal(phone);
    expect(open.body.messages).to.have.length(3);
    await client.post(`/admin/feedback/${userId}/seen`).set('Authorization', admin).send({}).expect(200);
    const mine = await client.get('/me/feedback').set('Authorization', user).expect(200);
    expect(mine.body.messages.every((m: {seenAt: string | null}) => m.seenAt !== null)).to.be.true();
    expect(mine.body.seenUpTo).to.equal(mine.body.messages.at(-1).seq);

    const reply = {id: crypto.randomUUID(), kind: 'text', text: 'Thanks, we will look at it.'};
    const sent = await client.post(`/admin/feedback/${userId}`).set('Authorization', admin).send(reply).expect(200);
    expect(sent.body.sender).to.equal('admin');
    await client
      .post(`/admin/feedback/${userId}`)
      .set('Authorization', admin)
      .send({id: crypto.randomUUID(), kind: 'voice', media: WEBM.toString('base64'), durationMs: 2000})
      .expect(200);

    const after = mine.body.messages.at(-1).seq;
    const fresh = await client.get('/me/feedback').query({after}).set('Authorization', user).expect(200);
    expect(fresh.body.messages.map((m: {sender: string}) => m.sender)).to.eql(['admin', 'admin']);
    expect(fresh.body.unread).to.equal(2);
    // Seen messages before the cursor are still reported.
    expect(fresh.body.seenUpTo).to.equal(after);
    const read = await client
      .post('/me/feedback/read')
      .set('Authorization', user)
      .send({upTo: fresh.body.messages[0].seq})
      .expect(200);
    expect(read.body).to.eql({read: 1, unread: 1});
    // An admin reply id cannot be reused by the user.
    await client.post('/me/feedback').set('Authorization', user).send(reply).expect(409);
  });

  it('limits the messages of a user per hour', async () => {
    const sent = await pool.query(
      `SELECT count(*)::int AS n FROM feedback_messages WHERE user_id = $1 AND sender = 'user'`,
      [userId],
    );
    for (let i = sent.rows[0].n; i < USER_MESSAGES_PER_HOUR; i++) {
      await client
        .post('/me/feedback')
        .set('Authorization', user)
        .send({id: crypto.randomUUID(), kind: 'text', text: `message ${i}`})
        .expect(200);
    }
    const res = await client
      .post('/me/feedback')
      .set('Authorization', user)
      .send({id: crypto.randomUUID(), kind: 'text', text: 'one too many'})
      .expect(429);
    expect(res.body.error.code).to.equal('too_many_messages');
  });

  it('deletes the messages and their files with the account', async () => {
    const res = await pinLogin(otherPhone, otherDevice);
    const token = `Bearer ${res.body.accessToken}`;
    const id = crypto.randomUUID();
    await client
      .post('/me/feedback')
      .set('Authorization', token)
      .send({id, kind: 'image', media: JPEG.toString('base64')})
      .expect(200);
    await client.delete('/me').set('Authorization', token).expect(200);
    const left = await pool.query(
      `SELECT (SELECT count(*) FROM feedback_messages WHERE id = $1)::int AS m,
              (SELECT count(*) FROM feedback_media WHERE message_id = $1)::int AS f`,
      [id],
    );
    expect(left.rows[0]).to.eql({m: 0, f: 0});
  });
});
