-- Alerts sent to the admins (Telegram), so that each one is sent once, also across API restarts.
CREATE TABLE admin_alerts (
  key     text PRIMARY KEY,
  sent_at timestamptz NOT NULL DEFAULT now()
);
