-- recording_battery read the battery events through a CTE used several times, which Postgres materializes: every
-- trip then scanned all the battery events, 84 s for the dashboard's last 30 days over 50,000 trips (and far longer
-- for all time). The same view, with each lookup on activity_events_session_idx, and the trip's recording gaps.
CREATE OR REPLACE VIEW recording_battery AS
SELECT
  s.id                                                        AS session_id,
  s.user_id,
  s.device_id,
  s.started_at,
  s.ended_at,
  s.status,
  s.point_count,
  s.distance_m,
  st.payload ->> 'batteryMode'                                AS mode_at_start,
  last.payload ->> 'batteryMode'                              AS mode_last,
  (SELECT count(*) FROM activity_events ev
    WHERE ev.session_id = s.id AND ev.type = 'battery_mode_changed' AND ev.payload ? 'batteryMode')::int
                                                              AS mode_changes,
  -- Each one is a restart after Android stopped the app: a likely gap in the route.
  (SELECT count(*) FROM activity_events ev
    WHERE ev.session_id = s.id AND ev.type = 'tracking_restored' AND ev.payload ? 'batteryMode')::int
                                                              AS restarts,
  (st.payload ->> 'powerSaver')::boolean                      AS power_saver_at_start,
  st.payload ->> 'manufacturer'                               AS manufacturer,
  st.payload ->> 'model'                                      AS model,
  (st.payload ->> 'androidSdk')::int                          AS android_sdk,
  sp.payload ->> 'batteryMode'                                AS mode_at_stop,
  (sp.payload ->> 'powerSaver')::boolean                      AS power_saver_at_stop,
  (sp.payload ->> 'standbyBucket')::int                       AS standby_bucket_at_stop,
  sp.payload ->> 'locationPowerSaveMode'                      AS location_power_save_at_stop,
  sp.payload ->> 'reason'                                     AS stop_reason,
  s.gap_count
FROM tracking_sessions s
LEFT JOIN LATERAL (
  SELECT ev.payload FROM activity_events ev
  WHERE ev.session_id = s.id AND ev.type = 'tracking_start' AND ev.payload ? 'batteryMode' LIMIT 1
) st ON true
LEFT JOIN LATERAL (
  SELECT ev.payload FROM activity_events ev
  WHERE ev.session_id = s.id AND ev.payload ? 'batteryMode'
    AND ev.type IN ('tracking_start', 'tracking_restored', 'battery_mode_changed', 'tracking_stop')
  ORDER BY ev.occurred_at DESC LIMIT 1
) last ON true
LEFT JOIN LATERAL (
  SELECT ev.payload FROM activity_events ev
  WHERE ev.session_id = s.id AND ev.type = 'tracking_stop' AND ev.payload ? 'batteryMode'
  ORDER BY ev.occurred_at DESC LIMIT 1
) sp ON true;
