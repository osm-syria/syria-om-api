import {promises as fs} from 'fs';
import {config} from '../config';

/** The release in an app version name: "2026.12.30-6-Google" is 2026.12.30-6. Null when it is not one. */
export function releaseOf(name: string | null | undefined): string | null {
  return /^\d{4}\.\d{2}\.\d{2}-\d+/.exec(name ?? '')?.[0] ?? null;
}

/** Orders releases by date, then by the number of the build that day (so -10 comes after -9). */
export function compareReleases(a: string, b: string): number {
  const [dateA, buildA] = a.split('-');
  const [dateB, buildB] = b.split('-');
  return dateA === dateB ? Number(buildA) - Number(buildB) : dateA < dateB ? -1 : 1;
}

/** The latest release per build, from the website's apps/version.json (the file the app reads). */
export type LatestReleases = Partial<Record<'google' | 'huawei', string>>;

export async function readLatestReleases(file = config.appVersionFile): Promise<LatestReleases> {
  let text: string;
  try {
    text = await fs.readFile(file, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw e;
  }
  const json = JSON.parse(text) as Record<string, {versionName?: string} | undefined>;
  const latest: LatestReleases = {};
  for (const build of ['google', 'huawei'] as const) {
    const release = releaseOf(json[build]?.versionName);
    if (release) latest[build] = release;
  }
  return latest;
}

export interface DeviceVersionRow {
  version: string | null;
  flavor: string | null;
  active: number;
  total: number;
}

/**
 * The dashboard card: devices seen in the last 30 days, how many of them are on the latest release of their build
 * (Google and Huawei are published together, other builds are compared with Google), and the releases in use.
 */
export function summarizeVersions(rows: DeviceVersionRow[], latest: LatestReleases) {
  const sum = (f: (r: DeviceVersionRow) => number) => rows.reduce((s, r) => s + f(r), 0);
  const latestFor = (flavor: string | null) => (flavor === 'huawei' ? latest.huawei : latest.google) ?? null;
  const isLatest = (r: DeviceVersionRow) => {
    const target = latestFor(r.flavor);
    return !!r.version && !!target && compareReleases(r.version, target) >= 0;
  };
  const byVersion = new Map<string | null, number>();
  for (const r of rows) {
    if (r.active) byVersion.set(r.version, (byVersion.get(r.version) ?? 0) + r.active);
  }
  const versions = [...byVersion]
    .map(([version, devices]) => ({version, devices}))
    .sort((a, b) => (a.version && b.version ? compareReleases(b.version, a.version) : a.version ? -1 : 1));
  return {
    latest,
    active: sum(r => r.active),
    total: sum(r => r.total),
    onLatest: latest.google || latest.huawei ? sum(r => (isLatest(r) ? r.active : 0)) : null,
    noVersion: sum(r => (r.version ? 0 : r.active)),
    versions,
  };
}
