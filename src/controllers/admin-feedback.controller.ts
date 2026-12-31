import {authenticate} from '@loopback/authentication';
import {inject, service} from '@loopback/core';
import {get, HttpErrors, param, post, requestBody} from '@loopback/rest';
import {SecurityBindings, securityId, UserProfile} from '@loopback/security';
import {requireAdmin} from '../auth/jwt.strategy';
import {DbService} from '../services/db.service';
import {FeedbackInput, FeedbackService} from '../services/feedback.service';
import {json} from './schemas';
import {feedbackSchema} from './feedback.controller';

const clamp = (v: number | undefined, def: number, max: number) => Math.min(Math.max(v ?? def, 1), max);

/** The users' messages in the dashboard: the conversations, one conversation, replies. */
@authenticate('jwt')
export class AdminFeedbackController {
  constructor(
    @inject(SecurityBindings.USER) private profile: UserProfile,
    @service(DbService) private db: DbService,
    @service(FeedbackService) private feedback: FeedbackService,
  ) {
    requireAdmin(profile);
  }

  @get('/admin/feedback')
  async conversations(@param.query.integer('limit') limit?: number, @param.query.integer('offset') offset?: number) {
    return this.feedback.conversations(clamp(limit, 50, 200), Math.max(offset ?? 0, 0));
  }

  /** Messages no admin has seen yet, for the badge of the menu. */
  @get('/admin/feedback/unseen')
  async unseen() {
    return this.feedback.unseenByAdmins();
  }

  @get('/admin/feedback/{userId}')
  async conversation(@param.path.string('userId') userId: string, @param.query.integer('after') after?: number) {
    const user = await this.db.one<{id: string; phone: string | null; name: string | null}>(
      `SELECT id, phone_e164 AS phone, display_name AS name FROM users WHERE id = $1`,
      [userId],
    );
    if (!user) throw new HttpErrors.NotFound('No such user');
    return {user, messages: await this.feedback.list(userId, Math.max(after ?? 0, 0), 1000)};
  }

  /** The conversation is open in the dashboard: its messages up to [upTo] are seen (two blue ticks on the phone). */
  @post('/admin/feedback/{userId}/seen')
  async seen(
    @param.path.string('userId') userId: string,
    @requestBody(json({type: 'object', properties: {upTo: {type: 'integer', minimum: 0}}})) body: {upTo?: number},
  ) {
    return {seen: await this.feedback.markSeen(userId, 'user', body.upTo)};
  }

  @post('/admin/feedback/{userId}')
  async reply(@param.path.string('userId') userId: string, @requestBody(feedbackSchema(false)) body: FeedbackInput) {
    const user = await this.db.one(`SELECT 1 FROM users WHERE id = $1 AND NOT anonymous`, [userId]);
    if (!user) throw new HttpErrors.NotFound('No such user');
    const {message} = await this.feedback.add(userId, 'admin', body, this.profile[securityId]);
    return message;
  }
}
