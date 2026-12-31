-- The app version of each device, for the dashboard's "devices with the app" card and the users filter.
-- devices.app_version is saved at sign-in, sync_batches.app_version with every sync: the newer of the two counts,
-- so a device that updated the app without signing in again is on its new version. Only the release part of the
-- name is kept ("2026.12.30-6-Google" and "2026.12.30-6-Huawei-debug" are both 2026.12.30-6), and releases are
-- ordered by their date, then the number of the build that day (so -10 comes after -9).
CREATE OR REPLACE VIEW device_app_versions AS
SELECT d.id AS device_id, d.user_id, d.flavor,
       GREATEST(d.last_seen_at, d.last_sync_at) AS last_active_at,
       (SELECT v FROM (VALUES (substring(d.app_version FROM '^\d{4}\.\d{2}\.\d{2}-\d+')),
                              (substring(s.app_version FROM '^\d{4}\.\d{2}\.\d{2}-\d+'))) AS x(v)
        WHERE v IS NOT NULL
        ORDER BY split_part(v, '-', 1) DESC, split_part(v, '-', 2)::int DESC LIMIT 1) AS version
FROM devices d
LEFT JOIN LATERAL (
  SELECT b.app_version FROM sync_batches b
  WHERE b.device_id = d.id AND b.app_version IS NOT NULL
  ORDER BY b.received_at DESC LIMIT 1) s ON true;

CREATE INDEX IF NOT EXISTS sync_batches_device_idx ON sync_batches (device_id, received_at DESC);
