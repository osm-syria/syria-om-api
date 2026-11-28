-- "Delete account" in the app removes the user and, through ON DELETE CASCADE, all their events. The deletion
-- itself is still recorded, as an account_deleted event without a user: its payload keeps the id the account had
-- and what was deleted, but nothing personal (no phone number).
ALTER TABLE activity_events ALTER COLUMN user_id DROP NOT NULL;
