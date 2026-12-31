-- Notifications written by admins in the dashboard. The app has no push service: every install asks for its
-- messages itself (GET /notifications, when it opens and every 15 minutes) and shows each one once. Filters the
-- server can check (account, sign-in) are applied here; rules about the phone (install date, battery setting,
-- app version, ...) travel with the message and are checked on the phone, so nothing about those installs
-- reaches the server. Only counts come back.
CREATE TABLE notifications (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Sent by the dashboard with each new notification: sending twice by mistake creates it once.
  request_id  uuid NOT NULL UNIQUE,
  title_ar    text NOT NULL,
  title_en    text NOT NULL DEFAULT '',
  body_ar     text NOT NULL,
  body_en     text NOT NULL DEFAULT '',
  -- {target, value?, lat?, lon?}: what a tap on the notification opens.
  tap         jsonb NOT NULL,
  -- Up to two buttons: [{labelAr, labelEn, target, value?, lat?, lon?}].
  buttons     jsonb NOT NULL DEFAULT '[]',
  -- Server filters: {audience: 'everyone' | 'users', userIds: [...], signIn: ['phone', 'telegram', 'pin',
  -- 'anonymous', 'none']}.
  audience    jsonb NOT NULL DEFAULT '{}',
  -- Checked on the phone (see the app's MessageRules).
  rules       jsonb NOT NULL DEFAULT '{}',
  send_at     timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL,
  -- A test goes to the devices of the admin who sent it, and is listed apart.
  test        boolean NOT NULL DEFAULT false,
  created_by  uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  cancelled_at timestamptz,
  CHECK (expires_at > send_at)
);
CREATE INDEX notifications_active_idx ON notifications (send_at, expires_at) WHERE cancelled_at IS NULL;

-- What the installs did with each notification, counted: received, shown, opened (tap or a button), not shown
-- because of the phone's rules or because notifications are off.
CREATE TABLE notification_counts (
  notification_id uuid NOT NULL REFERENCES notifications(id) ON DELETE CASCADE,
  kind            text NOT NULL CHECK (kind IN ('received', 'shown', 'tap', 'button1', 'button2', 'not_matching',
                                                 'notifications_off')),
  count           int NOT NULL DEFAULT 0,
  PRIMARY KEY (notification_id, kind)
);

-- Notifications shown on the devices of signed-in users, for the "already got one today" warning of the dashboard.
CREATE TABLE notification_deliveries (
  notification_id uuid NOT NULL REFERENCES notifications(id) ON DELETE CASCADE,
  device_id       uuid NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  user_id         uuid REFERENCES users(id) ON DELETE CASCADE,
  shown_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (notification_id, device_id)
);
CREATE INDEX notification_deliveries_user_idx ON notification_deliveries (user_id, shown_at DESC);

-- Filters an admin named to use again.
CREATE TABLE notification_filter_sets (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name       text NOT NULL,
  audience   jsonb NOT NULL DEFAULT '{}',
  rules      jsonb NOT NULL DEFAULT '{}',
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
