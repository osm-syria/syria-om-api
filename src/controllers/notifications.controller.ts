import {inject, service} from '@loopback/core';
import {get, HttpErrors, post, Request, requestBody, RestBindings} from '@loopback/rest';
import {clientIp} from '../auth/jwt.strategy';
import {COUNT_KINDS, NotificationsService} from '../services/notifications.service';
import {TokenService} from '../services/token.service';
import {json} from './schemas';

const EVENTS_PER_IP_PER_HOUR = 600;
const eventsByIp = new Map<string, {count: number; since: number}>();

function limitEvents(ip: string | null, n: number): void {
  if (!ip) return;
  const now = Date.now();
  const entry = eventsByIp.get(ip);
  if (!entry || now - entry.since > 3_600_000) {
    if (eventsByIp.size > 10_000) eventsByIp.clear();
    eventsByIp.set(ip, {count: n, since: now});
    return;
  }
  entry.count += n;
  if (entry.count > EVENTS_PER_IP_PER_HOUR) throw new HttpErrors.TooManyRequests('Too many requests, try again later');
}

/**
 * Notifications for the app, which asks for them itself (no push service). Signed-in installs send their token
 * and get the ones for their account; others ask without one and get those for everyone.
 */
export class NotificationsController {
  constructor(
    @service(NotificationsService) private notifications: NotificationsService,
    @service(TokenService) private tokens: TokenService,
    @inject(RestBindings.Http.REQUEST) private request: Request,
  ) {}

  /** The signed-in user, or null without a token. A token that is not valid is refused (the app refreshes it). */
  private userId(): string | null {
    const header = this.request.headers.authorization;
    if (!header?.startsWith('Bearer ')) return null;
    return this.tokens.verifyAccess(header.slice('Bearer '.length).trim()).sub;
  }

  @get('/notifications')
  async list() {
    return this.notifications.forInstall(this.userId());
  }

  /** What the install did with the notifications: counts only. */
  @post('/notifications/events', {responses: {'204': {description: 'Counted'}}})
  async events(
    @requestBody(
      json({
        type: 'object',
        required: ['events'],
        additionalProperties: false,
        properties: {
          deviceId: {type: 'string', format: 'uuid'},
          events: {
            type: 'array',
            maxItems: 50,
            items: {
              type: 'object',
              required: ['id', 'kind'],
              additionalProperties: false,
              properties: {id: {type: 'string', format: 'uuid'}, kind: {type: 'string', enum: COUNT_KINDS}},
            },
          },
        },
      }),
    )
    body: {deviceId?: string; events: {id: string; kind: string}[]},
  ): Promise<void> {
    limitEvents(clientIp(this.request), body.events.length);
    const userId = this.userId();
    await this.notifications.addCounts(
      body.events,
      userId && body.deviceId ? {userId, deviceId: body.deviceId} : null,
    );
  }
}
