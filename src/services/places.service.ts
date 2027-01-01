import {BindingScope, injectable, service} from '@loopback/core';
import {HttpErrors} from '@loopback/rest';
import crypto from 'crypto';
import {DbService} from './db.service';
import {UUID_RE} from './user.service';

/** Places a user may send in an hour, counting each device it goes to. */
export const PLACES_PER_HOUR = 60;
/** Devices a place can go to in one send. */
export const MAX_TARGETS = 10;
/** Places a device has not fetched are dropped after this many days. */
export const PLACE_TTL_DAYS = 30;
/** Largest list file kept on the server (its KML text). */
export const MAX_LIST_BYTES = 10 * 1024 * 1024;
/** List file names as the app writes them in its bookmarks folder; no folders, ending in .kml. */
export const LIST_FILE_RE = /^[^/\\\u0000-\u001f]{1,200}\.kml$/i;

export interface DeviceRow {
  id: string;
  name: string | null;
  model: string | null;
  flavor: string | null;
  app_version: string | null;
  last_sync_at: Date | null;
  last_seen_at: Date;
}

export interface PlaceInput {
  lat: number;
  lon: number;
  name?: string | null;
  note?: string | null;
}

export interface ListRow {
  file_name: string;
  version: number;
  sha256: string | null;
  size_bytes: number;
  modified_at: Date;
  deleted_at: Date | null;
  modified_by: string | null;
  modified_by_name: string | null;
}

function conflict(message: string, current: number | null) {
  const err = new HttpErrors.Conflict(message);
  Object.assign(err, {code: 'version_conflict', details: {version: current}});
  return err;
}

/** Sending places between the devices of one account, and the bookmark lists kept for it. */
@injectable({scope: BindingScope.SINGLETON})
export class PlacesService {
  constructor(@service(DbService) private db: DbService) {}

  /** Throws 400 unless the device is one of this user's. */
  async requireOwnDevice(userId: string, deviceId: string | undefined): Promise<string> {
    if (!deviceId || !UUID_RE.test(deviceId)) throw new HttpErrors.BadRequest('deviceId must be a UUID');
    const row = await this.db.one<{id: string}>('SELECT id FROM devices WHERE id = $1 AND user_id = $2', [
      deviceId,
      userId,
    ]);
    if (!row) throw new HttpErrors.BadRequest('This device is not signed in to this account');
    await this.db.query('UPDATE devices SET last_seen_at = now() WHERE id = $1', [deviceId]);
    return deviceId;
  }

  /** The devices signed in to this account now (an unrevoked refresh token), the latest upload first. */
  async devices(userId: string): Promise<DeviceRow[]> {
    return this.db.query<DeviceRow>(
      `SELECT d.id, d.name, d.model, d.flavor, d.app_version, d.last_sync_at, d.last_seen_at
       FROM devices d
       WHERE d.user_id = $1
         AND EXISTS (SELECT 1 FROM refresh_tokens t
                     WHERE t.device_id = d.id AND t.user_id = $1 AND t.revoked_at IS NULL AND t.expires_at > now())
       ORDER BY COALESCE(d.last_sync_at, d.last_seen_at) DESC NULLS LAST`,
      [userId],
    );
  }

  async renameDevice(userId: string, deviceId: string, name: string | null): Promise<boolean> {
    const row = await this.db.one<{id: string}>(
      'UPDATE devices SET name = $3 WHERE id = $1 AND user_id = $2 RETURNING id',
      [deviceId, userId, name],
    );
    return !!row;
  }

  /**
   * Removes another device of this account from "Send to my devices": signs it out (its refresh tokens are revoked,
   * so it leaves the list) and deletes the places waiting for it. The device row stays: trips and events point to it.
   * Returns the number of places deleted, or undefined when the device is not on this account.
   */
  async removeDevice(userId: string, currentDeviceId: string, deviceId: string): Promise<number | undefined> {
    if (deviceId === currentDeviceId)
      throw new HttpErrors.BadRequest('This is the device asking: sign out on this device instead');
    if (!UUID_RE.test(deviceId)) return undefined;
    return this.db.tx(async c => {
      const own = await c.query('SELECT 1 FROM devices WHERE id = $1 AND user_id = $2', [deviceId, userId]);
      if (!own.rowCount) return undefined;
      await c.query(
        'UPDATE refresh_tokens SET revoked_at = now() WHERE device_id = $1 AND user_id = $2 AND revoked_at IS NULL',
        [deviceId, userId],
      );
      const places = await c.query('DELETE FROM shared_places WHERE user_id = $1 AND to_device_id = $2', [
        userId,
        deviceId,
      ]);
      await c.query(
        `INSERT INTO activity_events (user_id, device_id, type, occurred_at, payload)
         VALUES ($1, $2, 'device_removed', now(), $3)`,
        [userId, currentDeviceId, JSON.stringify({device: deviceId, places: places.rowCount ?? 0})],
      );
      return places.rowCount ?? 0;
    });
  }

  /** Queues the place for each target device; all of them must be signed in to this account. */
  async send(userId: string, fromDeviceId: string, toDeviceIds: string[], place: PlaceInput): Promise<number> {
    const targets = [...new Set(toDeviceIds)];
    if (targets.length === 0 || targets.length > MAX_TARGETS)
      throw new HttpErrors.BadRequest(`Send to 1 to ${MAX_TARGETS} devices`);
    if (targets.some(id => !UUID_RE.test(id))) throw new HttpErrors.BadRequest('Device ids must be UUIDs');
    const allowed = new Set((await this.devices(userId)).map(d => d.id));
    if (targets.some(id => !allowed.has(id)))
      throw new HttpErrors.BadRequest('Places can only be sent to the devices signed in to this account');

    return this.db.tx(async c => {
      // Locks the user row, so two sends at once cannot both pass the hourly limit.
      await c.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [userId]);
      // Delivered places are deleted, so the limit counts the place_sent events instead.
      const sent = Number(
        (
          await c.query<{n: string}>(
            `SELECT COALESCE(sum((payload->>'devices')::int), 0) AS n FROM activity_events
             WHERE user_id = $1 AND type = 'place_sent' AND occurred_at > now() - interval '1 hour'`,
            [userId],
          )
        ).rows[0].n,
      );
      if (sent + targets.length > PLACES_PER_HOUR)
        throw new HttpErrors.TooManyRequests('Too many places sent in the last hour, try again later');
      for (const to of targets) {
        await c.query(
          `INSERT INTO shared_places (user_id, from_device_id, to_device_id, lat, lon, name, note)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [userId, fromDeviceId, to, place.lat, place.lon, place.name?.trim() || null, place.note?.trim() || null],
        );
      }
      // No coordinates or names: the admin panel counts these.
      await c.query(
        `INSERT INTO activity_events (user_id, device_id, type, occurred_at, payload)
         VALUES ($1, $2, 'place_sent', now(), $3)`,
        [userId, fromDeviceId, JSON.stringify({devices: targets.length})],
      );
      return targets.length;
    });
  }

  /** Places waiting for this device, oldest first. */
  async incoming(userId: string, deviceId: string) {
    return this.db.query<{
      id: string;
      lat: number;
      lon: number;
      name: string | null;
      note: string | null;
      created_at: Date;
      from_device_id: string | null;
      from_name: string | null;
    }>(
      `SELECT p.id, p.lat, p.lon, p.name, p.note, p.created_at, p.from_device_id,
              COALESCE(d.name, d.model) AS from_name
       FROM shared_places p LEFT JOIN devices d ON d.id = p.from_device_id
       WHERE p.user_id = $1 AND p.to_device_id = $2
         AND p.created_at > now() - ($3 || ' days')::interval
       ORDER BY p.created_at
       LIMIT 100`,
      [userId, deviceId, String(PLACE_TTL_DAYS)],
    );
  }

  async ack(userId: string, deviceId: string, ids: string[]): Promise<number> {
    const valid = ids.filter(id => UUID_RE.test(id));
    if (!valid.length) return 0;
    const rows = await this.db.query<{id: string}>(
      `DELETE FROM shared_places WHERE user_id = $1 AND to_device_id = $2 AND id = ANY($3::uuid[]) RETURNING id`,
      [userId, deviceId, valid],
    );
    return rows.length;
  }

  // ---- bookmark lists

  async lists(userId: string): Promise<ListRow[]> {
    return this.db.query<ListRow>(
      `SELECT l.file_name, l.version, l.sha256, l.size_bytes, l.modified_at, l.deleted_at, l.modified_by,
              COALESCE(d.name, d.model) AS modified_by_name
       FROM bookmark_lists l LEFT JOIN devices d ON d.id = l.modified_by
       WHERE l.user_id = $1 ORDER BY l.file_name`,
      [userId],
    );
  }

  async listKml(userId: string, fileName: string): Promise<{version: number; kml: string} | undefined> {
    const row = await this.db.one<{version: number; kml: string | null}>(
      'SELECT version, kml FROM bookmark_lists WHERE user_id = $1 AND file_name = $2',
      [userId, fileName],
    );
    return row?.kml != null ? {version: row.version, kml: row.kml} : undefined;
  }

  /**
   * Stores a new version of the list. baseVersion is the version the device last had: null for a list it
   * made itself. Answers 409 with the current version when another device changed the list meanwhile.
   */
  async putList(
    userId: string,
    deviceId: string,
    fileName: string,
    baseVersion: number | null,
    kml: string,
  ): Promise<number> {
    const size = Buffer.byteLength(kml, 'utf8');
    if (size > MAX_LIST_BYTES) throw new HttpErrors.PayloadTooLarge('The list is too large to keep on the server');
    const sha256 = crypto.createHash('sha256').update(kml, 'utf8').digest('hex');
    return this.db.tx(async c => {
      const current = (
        await c.query<{version: number; deleted: boolean}>(
          `SELECT version, deleted_at IS NOT NULL AS deleted FROM bookmark_lists
           WHERE user_id = $1 AND file_name = $2 FOR UPDATE`,
          [userId, fileName],
        )
      ).rows[0];
      if (current) {
        // A device that never had the list may bring it back once it was deleted, not overwrite a live one.
        const ok = baseVersion === null ? current.deleted : baseVersion === current.version;
        if (!ok) throw conflict('The list was changed on another device', current.version);
      } else if (baseVersion !== null) {
        throw conflict('The list is no longer on the server', null);
      }
      const version = (current?.version ?? 0) + 1;
      await c.query(
        `INSERT INTO bookmark_lists (user_id, file_name, version, kml, sha256, size_bytes, modified_at, modified_by)
         VALUES ($1, $2, $3, $4, $5, $6, now(), $7)
         ON CONFLICT (user_id, file_name) DO UPDATE SET version = EXCLUDED.version, kml = EXCLUDED.kml,
           sha256 = EXCLUDED.sha256, size_bytes = EXCLUDED.size_bytes, modified_at = now(),
           modified_by = EXCLUDED.modified_by, deleted_at = NULL`,
        [userId, fileName, version, kml, sha256, size, deviceId],
      );
      return version;
    });
  }

  /** Marks the list deleted (its KML is dropped), so the other devices delete it too. */
  async deleteList(userId: string, deviceId: string, fileName: string, baseVersion: number): Promise<number> {
    return this.db.tx(async c => {
      const current = (
        await c.query<{version: number; deleted: boolean}>(
          `SELECT version, deleted_at IS NOT NULL AS deleted FROM bookmark_lists
           WHERE user_id = $1 AND file_name = $2 FOR UPDATE`,
          [userId, fileName],
        )
      ).rows[0];
      if (!current) throw conflict('The list is no longer on the server', null);
      if (current.deleted) return current.version;
      if (current.version !== baseVersion) throw conflict('The list was changed on another device', current.version);
      await c.query(
        `UPDATE bookmark_lists SET version = version + 1, kml = NULL, sha256 = NULL, size_bytes = 0,
           modified_at = now(), modified_by = $3, deleted_at = now()
         WHERE user_id = $1 AND file_name = $2`,
        [userId, fileName, deviceId],
      );
      return current.version + 1;
    });
  }
}
