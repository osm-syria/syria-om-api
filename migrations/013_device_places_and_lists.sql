-- Places sent between the devices of one account, and the bookmark lists kept on the server. Phone accounts
-- only (not anonymous ones): the API refuses the others. Everything goes with the user (ON DELETE CASCADE)
-- when the account is deleted.

-- A name the user gives a device, shown to their other devices instead of the model.
ALTER TABLE devices ADD COLUMN IF NOT EXISTS name text;

-- A place sent from one device to another device of the same user, waiting until that device fetches it.
-- Deleted as soon as that device saved it, or after 30 days (MaintenanceService); the admin counts come from
-- the place_sent activity events, which have no coordinates.
CREATE TABLE IF NOT EXISTS shared_places (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id        uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  from_device_id uuid REFERENCES devices(id) ON DELETE SET NULL,
  to_device_id   uuid NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  lat            double precision NOT NULL CHECK (lat BETWEEN -90 AND 90),
  lon            double precision NOT NULL CHECK (lon BETWEEN -180 AND 180),
  name           text,
  note           text,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS shared_places_inbox_idx ON shared_places (to_device_id, created_at);
CREATE INDEX IF NOT EXISTS shared_places_user_idx ON shared_places (user_id, created_at);

-- One bookmark list (its KML file, with its bookmarks and tracks), by the file name it has in the app.
-- version goes up with every change, so a device only overwrites the version it last saw. A deleted list
-- keeps its row without the KML, so the other devices delete it too.
CREATE TABLE IF NOT EXISTS bookmark_lists (
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  file_name   text NOT NULL,
  version     integer NOT NULL,
  kml         text,
  sha256      text,
  size_bytes  integer NOT NULL DEFAULT 0,
  modified_at timestamptz NOT NULL DEFAULT now(),
  modified_by uuid REFERENCES devices(id) ON DELETE SET NULL,
  deleted_at  timestamptz,
  PRIMARY KEY (user_id, file_name)
);
