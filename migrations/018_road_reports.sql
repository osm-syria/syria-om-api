-- Road reports from drivers (traffic jam, accident, road closed…) and the answers of the drivers who passed them.
-- Ids are made by the app, so a report sent again after a lost answer is stored once. Reporters are never shown to
-- other users. Ended reports (expired, removed) are kept for the statistics; they go with the account.
CREATE TABLE road_reports (
  id                uuid PRIMARY KEY,
  user_id           uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_id         uuid REFERENCES devices(id) ON DELETE SET NULL,
  type              text NOT NULL CHECK (type IN ('jam', 'accident', 'closed', 'works', 'pothole', 'flood', 'object',
                                                  'breakdown', 'fuel_queue')),
  lat               double precision NOT NULL,
  lon               double precision NOT NULL,
  accuracy_m        real,
  -- Direction of travel of the reporter, 0-360 from north; null when the phone could not tell.
  bearing           real,
  speed_kmh         real,
  -- The report is on the other side of the road than the reporter's direction.
  other_side        boolean NOT NULL DEFAULT false,
  navigating        boolean NOT NULL DEFAULT false,
  note              text,
  reported_at       timestamptz NOT NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  -- late: reached us too late to be shown; merged: the same as the active report merged_into.
  status            text NOT NULL DEFAULT 'active'
                    CHECK (status IN ('active', 'expired', 'removed', 'late', 'merged')),
  merged_into       uuid REFERENCES road_reports(id) ON DELETE SET NULL,
  removed_by        text CHECK (removed_by IN ('answers', 'admin')),
  confirmations     integer NOT NULL DEFAULT 0,
  denials           integer NOT NULL DEFAULT 0,
  denials_in_row    integer NOT NULL DEFAULT 0,
  last_confirmed_at timestamptz NOT NULL,
  expires_at        timestamptz NOT NULL,
  ended_at          timestamptz,
  CHECK ((status = 'merged') = (merged_into IS NOT NULL))
);
CREATE INDEX road_reports_active_idx ON road_reports (lat, lon) WHERE status = 'active';
CREATE INDEX road_reports_user_idx ON road_reports (user_id, created_at);
CREATE INDEX road_reports_created_idx ON road_reports (created_at);

-- One answer per user and report: still there or not, and where the driver was.
CREATE TABLE road_report_answers (
  report_id   uuid NOT NULL REFERENCES road_reports(id) ON DELETE CASCADE,
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  still_there boolean NOT NULL,
  lat         double precision,
  lon         double precision,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (report_id, user_id)
);
