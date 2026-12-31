import {BindingScope, injectable, service} from '@loopback/core';
import {config} from '../config';
import {DbService} from './db.service';
import {PLACE_TTL_DAYS} from './places.service';
import {RoadReportsService} from './road-reports.service';

const DAY_MS = 24 * 60 * 60 * 1000;

/** Keeps point partitions created ahead of time and purges data past the retention period. */
@injectable({scope: BindingScope.SINGLETON})
export class MaintenanceService {
  private timer?: NodeJS.Timeout;

  constructor(
    @service(DbService) private db: DbService,
    @service(RoadReportsService) private roadReports: RoadReportsService,
  ) {}

  async start(): Promise<void> {
    await this.runOnce();
    this.timer = setInterval(() => this.runOnce().catch(e => console.error('maintenance failed', e)), DAY_MS);
    this.timer.unref();
  }

  stopTimer(): void {
    if (this.timer) clearInterval(this.timer);
  }

  async runOnce(): Promise<void> {
    await this.db.query('SELECT ensure_location_partitions(3)');
    const purged = await this.db.query<{what: string; n: string}>('SELECT * FROM purge_old_data($1)', [
      config.retentionYears,
    ]);
    const nonZero = purged.filter(p => Number(p.n) > 0);
    if (nonZero.length) console.log('Retention purge:', nonZero.map(p => `${p.what}=${p.n}`).join(' '));
    // Places sent to a device that never fetched them (fetched ones are deleted right away).
    const dropped = await this.db.query(
      `DELETE FROM shared_places WHERE created_at < now() - ($1 || ' days')::interval RETURNING id`,
      [String(PLACE_TTL_DAYS)],
    );
    if (dropped.length) console.log('Sent places dropped:', dropped.length);
    const expired = await this.roadReports.expire();
    if (expired) console.log('Road reports expired:', expired);
  }
}
