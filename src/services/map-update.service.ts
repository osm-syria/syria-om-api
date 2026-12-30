import {BindingScope, injectable, service} from '@loopback/core';
import fs from 'fs/promises';
import {config} from '../config';
import {DbService} from './db.service';
import {TelegramService} from './telegram.service';

const CHECK_MS = 15 * 60 * 1000;
// The update runs weekly: a day more for downtime and its random delay.
const STALE_AFTER_MS = 8 * 24 * 60 * 60 * 1000;

/** What the last run of maps-pipeline/update_from_om.py did (its update-status.json). */
export interface MapUpdateRun {
  ranAt: string;
  result: 'published' | 'up_to_date' | 'not_published' | 'error';
  publishedVersion?: number;
  upstreamVersion?: number;
  message?: string;
  newTypes?: string[];
}

export interface MapUpdateState {
  publishedVersion: number | null;
  /** The date in the version number (YYMMDD), as YYYY-MM-DD. */
  publishedDate: string | null;
  lastRun: MapUpdateRun | null;
  /** Why the admins should look, or null. */
  problem: 'failed' | 'not_published' | 'no_recent_run' | null;
}

export function versionDate(version: number | null): string | null {
  const match = /^(\d\d)(\d\d)(\d\d)$/.exec(String(version ?? ''));
  return match ? `20${match[1]}-${match[2]}-${match[3]}` : null;
}

export function mapUpdateState(run: MapUpdateRun | null, publishedVersion: number | null, now = Date.now()): MapUpdateState {
  let problem: MapUpdateState['problem'] = null;
  if (run?.result === 'error') problem = 'failed';
  else if (run?.result === 'not_published') problem = 'not_published';
  else if (run && now - Date.parse(run.ranAt) > STALE_AFTER_MS) problem = 'no_recent_run';
  return {publishedVersion, publishedDate: versionDate(publishedVersion), lastRun: run, problem};
}

async function readJson<T>(file: string): Promise<T | null> {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8')) as T;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw e;
  }
}

/** The map data we publish and its weekly update, for the dashboard and for alerts to the admins on Telegram. */
@injectable({scope: BindingScope.SINGLETON})
export class MapUpdateService {
  private timer?: NodeJS.Timeout;

  constructor(
    @service(DbService) private db: DbService,
    @service(TelegramService) private telegram: TelegramService,
  ) {}

  async state(): Promise<MapUpdateState> {
    const run = await readJson<MapUpdateRun>(config.mapsStatusFile);
    // [{"<min app version>": <data version>}, ...]
    const versions = await readJson<Record<string, number>[]>(config.mapsDataVersionFile);
    const published = versions?.length ? Math.max(...versions.flatMap(v => Object.values(v)).map(Number)) : null;
    return mapUpdateState(run, published);
  }

  start(): void {
    const check = () => this.alertIfNeeded().catch(e => console.error('map update check failed', e));
    void check();
    this.timer = setInterval(check, CHECK_MS);
    this.timer.unref();
  }

  stopTimer(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /** Tells the admins once per run that failed, did not publish, or once when runs stopped. */
  async alertIfNeeded(): Promise<void> {
    const state = await this.state();
    if (!state.problem || !state.lastRun) return;
    const key = `map_update:${state.problem}:${state.lastRun.ranAt}`;
    if (await this.db.one(`SELECT 1 FROM admin_alerts WHERE key = $1`, [key])) return;

    const chatIds = await this.adminChatIds();
    if (!chatIds.length || !this.telegram.enabled) {
      console.warn(`Map update: ${state.problem}, and no admin to tell on Telegram (ADMIN_TELEGRAM_CHAT_IDS)`);
    } else {
      await this.telegram.notify(chatIds, alertText(state));
    }
    await this.db.query(`INSERT INTO admin_alerts (key) VALUES ($1) ON CONFLICT DO NOTHING`, [key]);
  }

  /** Admins who signed in with Telegram, and the ids set in ADMIN_TELEGRAM_CHAT_IDS. */
  private async adminChatIds(): Promise<string[]> {
    const rows = await this.db.query<{subject: string}>(
      `SELECT DISTINCT a.subject FROM auth_identities a JOIN users u ON u.id = a.user_id
       WHERE a.provider = 'telegram' AND u.role = 'admin'`,
    );
    return [...new Set([...rows.map(r => r.subject), ...config.adminTelegramChatIds])];
  }
}

export function alertText(state: MapUpdateState): string {
  const run = state.lastRun!;
  const published = `${state.publishedVersion ?? '–'} (${state.publishedDate ?? '–'})`;
  const ranAt = run.ranAt.replace('T', ' ').replace('Z', ' UTC');
  if (state.problem === 'no_recent_run') {
    return (
      `⚠️ خرائط سوريا: لم يعمل تحديث الخريطة منذ ${ranAt}. تحقّق من syria-maps-update.timer.\n` +
      `⚠️ Syria Organic Maps: the map update has not run since ${ranAt}. Check syria-maps-update.timer.\n` +
      `Published map: ${published}`
    );
  }
  const what =
    state.problem === 'failed'
      ? ['فشل تحديث الخريطة', 'the map update failed']
      : ['لم يُنشر تحديث الخريطة', 'the map update was not published'];
  return (
    `⚠️ خرائط سوريا: ${what[0]}.\n` +
    `⚠️ Syria Organic Maps: ${what[1]}.\n` +
    `${run.message ?? ''}\n` +
    `Published map: ${published}. Organic Maps: ${run.upstreamVersion ?? '–'}. Run: ${ranAt}`
  );
}
