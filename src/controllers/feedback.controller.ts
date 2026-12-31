import {authenticate} from '@loopback/authentication';
import {inject, service} from '@loopback/core';
import {get, HttpErrors, param, post, requestBody, Response, RestBindings} from '@loopback/rest';
import {SecurityBindings, securityId, UserProfile} from '@loopback/security';
import {requirePhoneUser} from '../auth/phone-account';
import {FEEDBACK_KINDS, FeedbackInput, FeedbackService, MAX_IMAGE_BYTES, MAX_TEXT} from '../services/feedback.service';
import {UserService} from '../services/user.service';
import {json} from './schemas';

const uuid = {type: 'string', format: 'uuid'} as const;

/** A message as the app or the dashboard sends it; the media file in base64. */
export const feedbackSchema = (withPlace: boolean) =>
  json({
    type: 'object',
    required: ['id', 'kind'],
    additionalProperties: false,
    properties: {
      id: uuid,
      kind: {type: 'string', enum: [...FEEDBACK_KINDS]},
      text: {type: 'string', maxLength: MAX_TEXT + 100},
      // Base64 grows the file by a third.
      media: {type: 'string', maxLength: Math.ceil((MAX_IMAGE_BYTES * 4) / 3) + 1024},
      durationMs: {type: 'integer', minimum: 0},
      clientAt: {type: 'string', format: 'date-time'},
      ...(withPlace
        ? {
            deviceId: uuid,
            lat: {type: 'number', minimum: -90, maximum: 90},
            lon: {type: 'number', minimum: -180, maximum: 180},
            accuracy: {type: 'number', minimum: 0},
            locatedAt: {type: 'string', format: 'date-time'},
          }
        : {}),
    },
  });

/**
 * The feedback chat of the app: the user's messages to the team, with the place where they were, and the team's
 * replies. Phone accounts only (403 phone_account_required otherwise), so the history follows the number.
 */
@authenticate('jwt')
export class FeedbackController {
  constructor(
    @inject(SecurityBindings.USER) private profile: UserProfile,
    @service(UserService) private users: UserService,
    @service(FeedbackService) private feedback: FeedbackService,
  ) {}

  private phoneUser(): Promise<string> {
    return requirePhoneUser(this.users, this.profile, 'Sign in with a phone number to send messages to the team');
  }

  @post('/me/feedback')
  async send(@requestBody(feedbackSchema(true)) body: FeedbackInput) {
    const userId = await this.phoneUser();
    const {message} = await this.feedback.add(userId, 'user', body);
    return message;
  }

  /** The conversation after the message [after] (its seq), and how many replies are not read. */
  @get('/me/feedback')
  async list(@param.query.integer('after') after?: number) {
    const userId = await this.phoneUser();
    return {
      messages: await this.feedback.list(userId, Math.max(after ?? 0, 0)),
      unread: await this.feedback.unreadReplies(userId),
      seenUpTo: await this.feedback.seenUpTo(userId),
    };
  }

  /** The replies up to [upTo] (a seq) were shown in the open chat. */
  @post('/me/feedback/read')
  async read(
    @requestBody(json({type: 'object', required: ['upTo'], properties: {upTo: {type: 'integer', minimum: 0}}}))
    body: {upTo: number},
  ) {
    const userId = await this.phoneUser();
    const read = await this.feedback.markSeen(userId, 'admin', body.upTo);
    return {read, unread: await this.feedback.unreadReplies(userId)};
  }

  /** A voice note or a photo: only for the user of the conversation, or an admin. */
  @get('/feedback/media/{id}', {
    responses: {'200': {description: 'The file', content: {'application/octet-stream': {}}}},
  })
  async media(@param.path.string('id') id: string, @inject(RestBindings.Http.RESPONSE) response: Response) {
    const media = await this.feedback.media(id);
    const allowed = media && (this.profile.role === 'admin' || media.userId === this.profile[securityId]);
    if (!allowed) throw new HttpErrors.NotFound('No such file');
    response
      .status(200)
      .type(media.type)
      .set('Cache-Control', 'private, max-age=31536000, immutable')
      .send(media.data);
    return response;
  }
}
