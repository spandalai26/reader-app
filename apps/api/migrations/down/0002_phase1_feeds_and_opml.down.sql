-- Rollback: 0002_phase1_feeds_and_opml.down.sql

BEGIN;

DROP INDEX IF EXISTS idx_states_user_unseen_unread;
DROP INDEX IF EXISTS idx_entries_user_cluster;
ALTER TABLE entries DROP COLUMN IF EXISTS cluster_key;

DROP INDEX IF EXISTS idx_sources_opml_subscription;
ALTER TABLE sources DROP COLUMN IF EXISTS opml_subscription_id;

DROP INDEX IF EXISTS idx_opml_subscriptions_due;
DROP INDEX IF EXISTS uq_opml_subscriptions_user_url;
ALTER TABLE opml_subscriptions
    DROP COLUMN IF EXISTS last_error,
    DROP COLUMN IF EXISTS consecutive_failures,
    DROP COLUMN IF EXISTS next_sync_at,
    DROP COLUMN IF EXISTS poll_interval_sec,
    DROP COLUMN IF EXISTS title;

ALTER TABLE users DROP COLUMN IF EXISTS badge_mode;

COMMIT;
