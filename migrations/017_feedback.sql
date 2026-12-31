-- Feedback chat between users (phone accounts) and the team. One conversation per user: the user's messages and
-- the admins' replies. Ids are made by the sender, so a message sent again after a lost answer is stored once.
CREATE TABLE feedback_messages (
  id          uuid PRIMARY KEY,
  -- The order of the conversation, and what the app asks "after".
  seq         integer GENERATED ALWAYS AS IDENTITY UNIQUE,
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  sender      text NOT NULL CHECK (sender IN ('user', 'admin')),
  -- The admin who replied.
  admin_id    uuid REFERENCES users(id) ON DELETE SET NULL,
  device_id   uuid REFERENCES devices(id) ON DELETE SET NULL,
  kind        text NOT NULL CHECK (kind IN ('text', 'voice', 'image')),
  body        text,
  media_type  text,
  media_size  integer,
  duration_ms integer,
  -- Where the user was when sending, when the phone had a position.
  lat         double precision,
  lon         double precision,
  accuracy_m  real,
  located_at  timestamptz,
  client_at   timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  -- A user message: seen by an admin. A reply: read by the user.
  seen_at     timestamptz,
  CHECK ((kind = 'text') = (media_type IS NULL)),
  CHECK (kind <> 'text' OR body IS NOT NULL),
  CHECK (sender = 'admin' OR admin_id IS NULL)
);
CREATE INDEX feedback_messages_user_idx ON feedback_messages (user_id, seq);
CREATE INDEX feedback_messages_unseen_idx ON feedback_messages (user_id) WHERE seen_at IS NULL;

-- Voice notes and photos, kept in the database: outside the web root, served only through the API, and in the
-- database backups.
CREATE TABLE feedback_media (
  message_id uuid PRIMARY KEY REFERENCES feedback_messages(id) ON DELETE CASCADE,
  data       bytea NOT NULL
);
