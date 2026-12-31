import {authenticate} from '@loopback/authentication';
import {inject, service} from '@loopback/core';
import {get, param, post, requestBody, Response, RestBindings} from '@loopback/rest';
import {SecurityBindings, securityId, UserProfile} from '@loopback/security';
import {ROAD_REPORT_TYPES} from '../services/road-reports.rules';
import {RoadReportInput, RoadReportsService} from '../services/road-reports.service';
import {json} from './schemas';

const uuid = {type: 'string', format: 'uuid'} as const;
const lat = {type: 'number', minimum: -90, maximum: 90} as const;
const lon = {type: 'number', minimum: -180, maximum: 180} as const;
// Drivers on the same road get the same answer; the app asks again after about this long.
const CACHE_S = 30;

/**
 * Road reports of the app: a driver reports a jam, an accident, a closed road…; the drivers who pass it say whether
 * it is still there. Any account, anonymous ones too, like trips. Reporters are never shown to other users.
 */
@authenticate('jwt')
export class RoadReportsController {
  constructor(
    @inject(SecurityBindings.USER) private profile: UserProfile,
    @service(RoadReportsService) private reports: RoadReportsService,
  ) {}

  @post('/road-reports')
  async send(
    @requestBody(
      json({
        type: 'object',
        required: ['id', 'type', 'lat', 'lon', 'reportedAt'],
        additionalProperties: false,
        properties: {
          id: uuid,
          type: {type: 'string', enum: [...ROAD_REPORT_TYPES]},
          lat,
          lon,
          accuracy: {type: 'number', minimum: 0},
          bearing: {type: 'number', minimum: 0, maximum: 360},
          speed: {type: 'number', minimum: 0},
          otherSide: {type: 'boolean'},
          navigating: {type: 'boolean'},
          note: {type: 'string', maxLength: 1000},
          reportedAt: {type: 'string', format: 'date-time'},
          deviceId: uuid,
        },
      }),
    )
    body: RoadReportInput,
  ) {
    return this.reports.add(this.profile[securityId], body);
  }

  /** The active reports in a box around the user or the route. */
  @get('/road-reports')
  async list(
    @param.query.number('minLat', {required: true}) minLat: number,
    @param.query.number('minLon', {required: true}) minLon: number,
    @param.query.number('maxLat', {required: true}) maxLat: number,
    @param.query.number('maxLon', {required: true}) maxLon: number,
    @inject(RestBindings.Http.RESPONSE) response: Response,
  ) {
    response.setHeader('Cache-Control', `private, max-age=${CACHE_S}`);
    return {reports: await this.reports.inBox(this.profile[securityId], {minLat, minLon, maxLat, maxLon})};
  }

  /** A driver who passed it: is it still there? */
  @post('/road-reports/{id}/answers')
  async answer(
    @param.path.string('id') id: string,
    @requestBody(
      json({
        type: 'object',
        required: ['stillThere'],
        additionalProperties: false,
        properties: {stillThere: {type: 'boolean'}, lat, lon},
      }),
    )
    body: {stillThere: boolean; lat?: number; lon?: number},
  ) {
    return this.reports.answer(id, this.profile[securityId], body.stillThere, body.lat, body.lon);
  }
}
