import {BindingScope, injectable, service} from '@loopback/core';
import {HttpErrors} from '@loopback/rest';
import {config} from '../config';
import {DbService} from './db.service';
import {TelegramService} from './telegram.service';

export const FEEDBACK_KINDS = ['text', 'voice', 'image'] as const;
export type FeedbackKind = (typeof FEEDBACK_KINDS)[number];

export const MAX_TEXT = 4000;
export const MAX_VOICE_BYTES = 2 * 1024 * 1024;
export const MAX_IMAGE_BYTES = 3 * 1024 * 1024;
export const MAX_VOICE_MS = 2 * 60 * 1000;
export const USER_MESSAGES_PER_HOUR = 30;
// One alert on Telegram per conversation in this time, however many messages arrive.
const ALERT_EVERY_MS = 10 * 60 * 1000;

/** What a media file is, from its first bytes; null when it is not a voice note or a photo we accept. */
export function sniffMedia(data: Buffer): {kind: 'voice' | 'image'; type: string} | null {
  const ascii = (from: number, to: number) => data.subarray(from, to).toString('latin1');
  if (data.length < 12) return null;
  if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return {kind: 'image', type: 'image/jpeg'};
  if (data[0] === 0x89 && ascii(1, 4) === 'PNG') return {kind: 'image', type: 'image/png'};
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return {kind: 'image', type: 'image/webp'};
  // MP4 / M4A (AAC from the phone, or a browser that records MP4).
  if (ascii(4, 8) === 'ftyp') return {kind: 'voice', type: 'audio/mp4'};
  // WebM (Opus recorded by most browsers).
  if (data[0] === 0x1a && data[1] === 0x45 && data[2] === 0xdf && data[3] === 0xa3)
    return {kind: 'voice', type: 'audio/webm'};
  if (ascii(0, 4) === 'OggS') return {kind: 'voice', type: 'audio/ogg'};
  // AAC in ADTS frames.
  if (data[0] === 0xff && (data[1] & 0xf6) === 0xf0) return {kind: 'voice', type: 'audio/aac'};
  return null;
}

export interface FeedbackInput {
  id: string;
  kind: FeedbackKind;
  text?: string;
  /** Base64 of the voice note or photo. */
  media?: string;
  durationMs?: number;
  lat?: number;
  lon?: number;
  accuracy?: number;
  locatedAt?: string;
  clientAt?: string;
  deviceId?: string;
}

/** A checked message: the text trimmed, the media decoded and its type read from its bytes. */
export function checkFeedback(input: FeedbackInput): {text: string | null; media: Buffer | null; mediaType: string | null} {
  const text = input.text?.trim() || null;
  if (text && text.length > MAX_TEXT) throw new HttpErrors.UnprocessableEntity('The text is too long');
  if (input.kind === 'text') {
    if (!text) throw new HttpErrors.UnprocessableEntity('A text message needs a text');
    if (input.media) throw new HttpErrors.UnprocessableEntity('A text message has no media');
    return {text, media: null, mediaType: null};
  }
  if (!input.media) throw new HttpErrors.UnprocessableEntity('A voice note or a photo needs its file');
  const media = Buffer.from(input.media, 'base64');
  const max = input.kind === 'voice' ? MAX_VOICE_BYTES : MAX_IMAGE_BYTES;
  if (media.length > max) {
    const err = new HttpErrors.PayloadTooLarge(`The ${input.kind === 'voice' ? 'voice note' : 'photo'} is too large`);
    Object.assign(err, {code: 'media_too_large'});
    throw err;
  }
  const sniffed = sniffMedia(media);
  if (!sniffed || sniffed.kind !== input.kind) {
    const err = new HttpErrors.UnsupportedMediaType(
      input.kind === 'voice' ? 'A voice note is AAC, MP4, WebM or Ogg audio' : 'A photo is JPEG, PNG or WebP',
    );
    Object.assign(err, {code: 'media_type'});
    throw err;
  }
  if (input.kind === 'voice' && input.durationMs !== undefined && input.durationMs > MAX_VOICE_MS + 5000)
    throw new HttpErrors.UnprocessableEntity('A voice note lasts at most 2 minutes');
  return {text, media, mediaType: sniffed.type};
}

export interface FeedbackRow {
  id: string;
  seq: number;
  sender: 'user' | 'admin';
  kind: FeedbackKind;
  text: string | null;
  mediaType: string | null;
  mediaSize: number | null;
  durationMs: number | null;
  lat: number | null;
  lon: number | null;
  accuracy: number | null;
  locatedAt: string | null;
  clientAt: string | null;
  createdAt: string;
  seenAt: string | null;
  adminName: string | null;
}

const COLS = `m.id, m.seq, m.sender, m.kind, m.body AS text, m.media_type AS "mediaType", m.media_size AS "mediaSize",
  m.duration_ms AS "durationMs", m.lat, m.lon, m.accuracy_m AS accuracy, m.located_at AS "locatedAt",
  m.client_at AS "clientAt", m.created_at AS "createdAt", m.seen_at AS "seenAt", a.display_name AS "adminName"`;
const FROM = `feedback_messages m LEFT JOIN users a ON a.id = m.admin_id`;

/** The feedback chat: one conversation per phone account, with the team's replies. */
@injectable({scope: BindingScope.SINGLETON})
export class FeedbackService {
  constructor(
    @service(DbService) private db: DbService,
    @service(TelegramService) private telegram: TelegramService,
  ) {}

  async get(id: string): Promise<(FeedbackRow & {userId: string}) | undefined> {
    return this.db.one(`SELECT ${COLS}, m.user_id AS "userId" FROM ${FROM} WHERE m.id = $1`, [id]);
  }

  /**
   * Stores a message of the conversation of [userId]. The same id again gives the stored message back (a resend
   * after a lost answer); an id already used in another conversation is refused.
   */
  async add(
    userId: string,
    sender: 'user' | 'admin',
    input: FeedbackInput,
    adminId: string | null = null,
  ): Promise<{message: FeedbackRow; created: boolean}> {
    const existing = await this.get(input.id);
    if (existing) {
      if (existing.userId !== userId || existing.sender !== sender)
        throw new HttpErrors.Conflict('This message id is already used');
      const {userId: _, ...message} = existing;
      return {message, created: false};
    }
    if (sender === 'user') {
      const recent = await this.db.one<{n: number}>(
        `SELECT count(*)::int AS n FROM feedback_messages
         WHERE user_id = $1 AND sender = 'user' AND created_at > now() - interval '1 hour'`,
        [userId],
      );
      if ((recent?.n ?? 0) >= USER_MESSAGES_PER_HOUR) {
        const err = new HttpErrors.TooManyRequests('Too many messages, try again later');
        Object.assign(err, {code: 'too_many_messages'});
        throw err;
      }
    }
    const {text, media, mediaType} = checkFeedback(input);
    const located = input.lat !== undefined && input.lon !== undefined;
    const created = await this.db.tx(async c => {
      const row = await c.query<{id: string}>(
        `INSERT INTO feedback_messages (id, user_id, sender, admin_id, device_id, kind, body, media_type, media_size,
                                        duration_ms, lat, lon, accuracy_m, located_at, client_at)
         VALUES ($1, $2, $3, $4, (SELECT id FROM devices WHERE id = $5 AND user_id = $2), $6, $7, $8, $9, $10, $11,
                 $12, $13, $14, $15)
         ON CONFLICT (id) DO NOTHING RETURNING id`,
        [
          input.id,
          userId,
          sender,
          adminId,
          input.deviceId ?? null,
          input.kind,
          text,
          mediaType,
          media?.length ?? null,
          input.kind === 'voice' ? (input.durationMs ?? null) : null,
          located ? input.lat : null,
          located ? input.lon : null,
          located ? (input.accuracy ?? null) : null,
          located ? (input.locatedAt ?? null) : null,
          input.clientAt ?? null,
        ],
      );
      if (!row.rowCount) return false;
      if (media) await c.query(`INSERT INTO feedback_media (message_id, data) VALUES ($1, $2)`, [input.id, media]);
      return true;
    });
    if (!created) return this.add(userId, sender, input, adminId);
    if (sender === 'user') this.alertAdmins(userId, input.kind, text).catch(e => console.error('feedback alert', e));
    const {userId: _, ...message} = (await this.get(input.id))!;
    return {message, created: true};
  }

  /** The conversation of [userId] after the message [after] (its seq), oldest first. */
  async list(userId: string, after = 0, limit = 200): Promise<FeedbackRow[]> {
    return this.db.query<FeedbackRow>(
      `SELECT ${COLS} FROM ${FROM} WHERE m.user_id = $1 AND m.seq > $2 ORDER BY m.seq LIMIT $3`,
      [userId, after, limit],
    );
  }

  /** Marks the messages of [from] (the admins' replies, or the user's messages) up to [upTo] as seen. */
  async markSeen(userId: string, from: 'user' | 'admin', upTo?: number): Promise<number> {
    const rows = await this.db.query(
      `UPDATE feedback_messages SET seen_at = now()
       WHERE user_id = $1 AND sender = $2 AND seen_at IS NULL AND ($3::int IS NULL OR seq <= $3) RETURNING id`,
      [userId, from, upTo ?? null],
    );
    return rows.length;
  }

  /** Replies the user has not read. */
  async unreadReplies(userId: string): Promise<number> {
    const row = await this.db.one<{n: number}>(
      `SELECT count(*)::int AS n FROM feedback_messages WHERE user_id = $1 AND sender = 'admin' AND seen_at IS NULL`,
      [userId],
    );
    return row?.n ?? 0;
  }

  /** The newest of the user's messages the team has seen: the app learns about older messages being seen. */
  async seenUpTo(userId: string): Promise<number> {
    const row = await this.db.one<{n: number | null}>(
      `SELECT max(seq)::int AS n FROM feedback_messages WHERE user_id = $1 AND sender = 'user' AND seen_at IS NOT NULL`,
      [userId],
    );
    return row?.n ?? 0;
  }

  async media(id: string): Promise<{data: Buffer; type: string; userId: string} | undefined> {
    return this.db.one(
      `SELECT f.data, m.media_type AS type, m.user_id AS "userId"
       FROM feedback_media f JOIN feedback_messages m ON m.id = f.message_id WHERE f.message_id = $1`,
      [id],
    );
  }

  /** The conversations for the dashboard, those with unseen messages first, then the latest. */
  async conversations(limit: number, offset: number) {
    const rows = await this.db.query(
      `SELECT count(*) OVER ()::int AS total_count, c.user_id AS "userId", u.phone_e164 AS phone,
              u.display_name AS name, c.unseen, c.total, l.created_at AS "lastAt", l.sender AS "lastSender",
              l.kind AS "lastKind", left(l.body, 120) AS "lastText"
       FROM (SELECT user_id, count(*)::int AS total,
                    (count(*) FILTER (WHERE sender = 'user' AND seen_at IS NULL))::int AS unseen,
                    max(seq) AS last_seq
             FROM feedback_messages GROUP BY user_id) c
       JOIN users u ON u.id = c.user_id
       JOIN feedback_messages l ON l.seq = c.last_seq
       ORDER BY (c.unseen > 0) DESC, l.created_at DESC
       LIMIT $1 OFFSET $2`,
      [limit, offset],
    );
    return {
      items: rows.map(({total_count: _, ...r}: Record<string, unknown>) => r),
      total: (rows[0] as {total_count?: number} | undefined)?.total_count ?? 0,
    };
  }

  /** User messages no admin has seen yet, and in how many conversations. */
  async unseenByAdmins(): Promise<{messages: number; conversations: number}> {
    const row = await this.db.one<{messages: number; conversations: number}>(
      `SELECT count(*)::int AS messages, count(DISTINCT user_id)::int AS conversations
       FROM feedback_messages WHERE sender = 'user' AND seen_at IS NULL`,
    );
    return row ?? {messages: 0, conversations: 0};
  }

  /** Tells the admins on Telegram, at most once per conversation every 10 minutes. */
  private async alertAdmins(userId: string, kind: FeedbackKind, text: string | null): Promise<void> {
    if (!config.feedbackTelegram || !this.telegram.enabled) return;
    const key = `feedback:${userId}:${Math.floor(Date.now() / ALERT_EVERY_MS)}`;
    const fresh = await this.db.one(`INSERT INTO admin_alerts (key) VALUES ($1) ON CONFLICT DO NOTHING RETURNING key`, [
      key,
    ]);
    if (!fresh) return;
    const chatIds = await this.telegram.adminChatIds();
    if (!chatIds.length) return;
    const user = await this.db.one<{phone_e164: string | null}>(`SELECT phone_e164 FROM users WHERE id = $1`, [userId]);
    const what = kind === 'text' ? (text ?? '').slice(0, 200) : kind === 'voice' ? '🎤 voice note' : '📷 photo';
    await this.telegram.notify(
      chatIds,
      `💬 خرائط سوريا: رسالة جديدة من ${user?.phone_e164 ?? '–'}\n` +
        `💬 Syria Organic Maps: new message from ${user?.phone_e164 ?? '–'}\n${what}\n` +
        `Reply in the dashboard: Messages.`,
    );
  }
}
