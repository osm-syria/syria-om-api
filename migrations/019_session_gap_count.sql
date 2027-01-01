-- The dashboard's battery card counts each trip's recording gaps (over a minute between two points in a row of
-- one segment, so pauses do not count). Reading every point for it takes half a minute for all time at 3 million
-- points, so the count is kept with the trip, like point_count, and updated when its route is rebuilt.
ALTER TABLE tracking_sessions ADD COLUMN IF NOT EXISTS gap_count int NOT NULL DEFAULT 0;

CREATE OR REPLACE FUNCTION rebuild_session_route(sid uuid) RETURNS void AS $$
BEGIN
  UPDATE tracking_segments seg SET distance_m = l.dist
  FROM (
    SELECT seg2.id, ST_Length(ST_MakeLine(p.geom::geometry ORDER BY p.recorded_at)::geography) AS dist
    FROM tracking_segments seg2 JOIN location_points p ON p.segment_id = seg2.id
    WHERE seg2.session_id = sid GROUP BY seg2.id HAVING count(*) >= 2
  ) l WHERE seg.id = l.id;

  UPDATE tracking_sessions s SET
    route = r.route,
    distance_m = r.dist,
    point_count = (SELECT count(*)::int FROM location_points p WHERE p.session_id = sid),
    gap_count = (
      SELECT count(*) FILTER (WHERE gap > interval '60 seconds')::int
      FROM (SELECT p.recorded_at - lag(p.recorded_at) OVER (PARTITION BY p.segment_id ORDER BY p.recorded_at) AS gap
            FROM location_points p WHERE p.session_id = sid) g
    ),
    bbox = ST_Envelope(r.route),
    moving_time_s = COALESCE(r.moving, s.moving_time_s),
    updated_at = now()
  FROM (
    SELECT ST_Multi(ST_Collect(line ORDER BY seq))::geometry(MultiLineStringZ, 4326) AS route,
           SUM(ST_Length(line::geography)) AS dist,
           SUM(secs)::int AS moving
    FROM (
      SELECT seg.seq, ST_MakeLine(p.geom::geometry ORDER BY p.recorded_at) AS line,
             EXTRACT(EPOCH FROM (max(p.recorded_at) - min(p.recorded_at))) AS secs
      FROM location_points p JOIN tracking_segments seg ON seg.id = p.segment_id
      WHERE p.session_id = sid GROUP BY seg.id, seg.seq HAVING count(*) >= 2
    ) lines
  ) r WHERE s.id = sid;
END $$ LANGUAGE plpgsql;

-- The trips recorded so far.
UPDATE tracking_sessions s SET gap_count = g.gaps
FROM (
  SELECT session_id, count(*) FILTER (WHERE gap > interval '60 seconds')::int AS gaps
  FROM (SELECT p.session_id,
               p.recorded_at - lag(p.recorded_at) OVER (PARTITION BY p.session_id, p.segment_id
                                                        ORDER BY p.recorded_at) AS gap
        FROM location_points p) x
  GROUP BY session_id
) g
WHERE s.id = g.session_id AND s.gap_count <> g.gaps;
