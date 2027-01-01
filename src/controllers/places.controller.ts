import {authenticate} from '@loopback/authentication';
import {inject, service} from '@loopback/core';
import {del, get, HttpErrors, param, patch, post, put, requestBody} from '@loopback/rest';
import {SecurityBindings, UserProfile} from '@loopback/security';
import {requirePhoneUser} from '../auth/phone-account';
import {LIST_FILE_RE, MAX_TARGETS, PlaceInput, PlacesService} from '../services/places.service';
import {UserService} from '../services/user.service';
import {json} from './schemas';

const uuid = {type: 'string', format: 'uuid'} as const;

function listFile(fileName: string): string {
  if (!LIST_FILE_RE.test(fileName) || fileName.includes('..'))
    throw new HttpErrors.BadRequest('A list is named by its .kml file name');
  return fileName;
}

/**
 * Sending places to the other devices of the account, and the bookmark lists kept on the server. Only for
 * accounts signed in with a phone number (phone and PIN, an SMS code or Telegram): anonymous accounts get 403
 * with the code phone_account_required, and the app asks them to sign in with their number.
 */
@authenticate('jwt')
export class PlacesController {
  constructor(
    @inject(SecurityBindings.USER) private profile: UserProfile,
    @service(UserService) private users: UserService,
    @service(PlacesService) private places: PlacesService,
  ) {}

  private phoneUser(): Promise<string> {
    return requirePhoneUser(this.users, this.profile, 'Sign in with a phone number to share places between devices');
  }

  /** The devices signed in to this account; `current` marks the one asking. */
  @get('/me/devices')
  async devices(@param.query.string('deviceId') deviceId: string) {
    const userId = await this.phoneUser();
    const current = await this.places.requireOwnDevice(userId, deviceId);
    const rows = await this.places.devices(userId);
    return {
      devices: rows.map(d => ({
        id: d.id,
        name: d.name,
        model: d.model,
        flavor: d.flavor,
        appVersion: d.app_version,
        lastSyncAt: d.last_sync_at,
        lastSeenAt: d.last_seen_at,
        current: d.id === current,
      })),
    };
  }

  /** Names a device of this account, as its other devices show it; an empty name goes back to the model. */
  @patch('/me/devices/{id}')
  async renameDevice(
    @param.path.string('id') id: string,
    @requestBody(json({type: 'object', properties: {name: {type: 'string', maxLength: 60, nullable: true}}}))
    body: {name?: string | null},
  ) {
    const userId = await this.phoneUser();
    if (!(await this.places.renameDevice(userId, id, body.name?.trim() || null)))
      throw new HttpErrors.NotFound('No such device on this account');
    return {id, name: body.name?.trim() || null};
  }

  /**
   * Removes another device of this account (a replaced phone): it is signed out at its next token refresh, and the
   * places waiting for it are deleted. `deviceId` is the device asking, which cannot remove itself.
   */
  @del('/me/devices/{id}')
  async removeDevice(@param.path.string('id') id: string, @param.query.string('deviceId') deviceId: string) {
    const userId = await this.phoneUser();
    const current = await this.places.requireOwnDevice(userId, deviceId);
    const placesDeleted = await this.places.removeDevice(userId, current, id);
    if (placesDeleted === undefined) throw new HttpErrors.NotFound('No such device on this account');
    return {id, removed: true, placesDeleted};
  }

  @post('/me/places/send')
  async send(
    @requestBody(
      json({
        type: 'object',
        required: ['deviceId', 'toDeviceIds', 'place'],
        properties: {
          deviceId: uuid,
          toDeviceIds: {type: 'array', minItems: 1, maxItems: MAX_TARGETS, items: uuid},
          place: {
            type: 'object',
            required: ['lat', 'lon'],
            properties: {
              lat: {type: 'number', minimum: -90, maximum: 90},
              lon: {type: 'number', minimum: -180, maximum: 180},
              name: {type: 'string', maxLength: 200, nullable: true},
              note: {type: 'string', maxLength: 1000, nullable: true},
            },
          },
        },
      }),
    )
    body: {deviceId: string; toDeviceIds: string[]; place: PlaceInput},
  ) {
    const userId = await this.phoneUser();
    const from = await this.places.requireOwnDevice(userId, body.deviceId);
    const sent = await this.places.send(userId, from, body.toDeviceIds, body.place);
    return {sent};
  }

  /** Places sent to this device and not fetched yet; the app adds them to its "Incoming locations" list. */
  @get('/me/places/incoming')
  async incoming(@param.query.string('deviceId') deviceId: string) {
    const userId = await this.phoneUser();
    const device = await this.places.requireOwnDevice(userId, deviceId);
    const rows = await this.places.incoming(userId, device);
    return {
      places: rows.map(p => ({
        id: p.id,
        lat: p.lat,
        lon: p.lon,
        name: p.name,
        note: p.note,
        createdAt: p.created_at,
        fromDeviceId: p.from_device_id,
        fromDeviceName: p.from_name,
      })),
    };
  }

  /** The app saved these places: they are not sent again. */
  @post('/me/places/incoming/ack')
  async ack(
    @requestBody(
      json({
        type: 'object',
        required: ['deviceId', 'ids'],
        properties: {deviceId: uuid, ids: {type: 'array', maxItems: 100, items: uuid}},
      }),
    )
    body: {deviceId: string; ids: string[]},
  ) {
    const userId = await this.phoneUser();
    const device = await this.places.requireOwnDevice(userId, body.deviceId);
    return {acked: await this.places.ack(userId, device, body.ids)};
  }

  /** The lists kept for this account, without their content: the app compares the versions. */
  @get('/me/lists')
  async lists() {
    const userId = await this.phoneUser();
    const rows = await this.places.lists(userId);
    return {
      lists: rows.map(l => ({
        fileName: l.file_name,
        version: l.version,
        sha256: l.sha256,
        sizeBytes: l.size_bytes,
        modifiedAt: l.modified_at,
        deleted: l.deleted_at !== null,
        modifiedBy: l.modified_by,
        modifiedByName: l.modified_by_name,
      })),
    };
  }

  @get('/me/lists/{fileName}')
  async list(@param.path.string('fileName') fileName: string) {
    const userId = await this.phoneUser();
    const row = await this.places.listKml(userId, listFile(fileName));
    if (!row) throw new HttpErrors.NotFound('No such list');
    return {fileName, version: row.version, kml: row.kml};
  }

  @put('/me/lists/{fileName}')
  async putList(
    @param.path.string('fileName') fileName: string,
    @requestBody(
      json({
        type: 'object',
        required: ['deviceId', 'kml'],
        properties: {deviceId: uuid, baseVersion: {type: 'integer', minimum: 1, nullable: true}, kml: {type: 'string'}},
      }),
    )
    body: {deviceId: string; baseVersion?: number | null; kml: string},
  ) {
    const userId = await this.phoneUser();
    const device = await this.places.requireOwnDevice(userId, body.deviceId);
    const version = await this.places.putList(userId, device, listFile(fileName), body.baseVersion ?? null, body.kml);
    return {fileName, version};
  }

  @del('/me/lists/{fileName}')
  async deleteList(
    @param.path.string('fileName') fileName: string,
    @param.query.string('deviceId') deviceId: string,
    @param.query.integer('baseVersion') baseVersion: number,
  ) {
    const userId = await this.phoneUser();
    const device = await this.places.requireOwnDevice(userId, deviceId);
    const version = await this.places.deleteList(userId, device, listFile(fileName), baseVersion);
    return {fileName, version, deleted: true};
  }
}
