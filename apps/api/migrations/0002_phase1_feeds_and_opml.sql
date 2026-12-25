-- Migration: 0002_phase1_feeds_and_opml.sql
-- Description: Duplicate-story clustering, live OPML sync metadata, badge preference, and composite badge index

BEGIN;

ALTER TABLE users
    ADD COLUMN IF NOT EXISTS badge_mode TEXT NOT NULL DEFAULT 'unseen'
    CHECK (badge_mode IN ('unseen', 'unread'));

ALTER TABLE opml_subscriptions
    ADD COLUMN IF NOT EXISTS title TEXT,
    ADD COLUMN IF NOT EXISTS poll_interval_sec INTEGER NOT NULL DEFAULT 3600,
    ADD COLUMN IF NOT EXISTS next_sync_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    ADD COLUMN IF NOT EXISTS consecutive_failures INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS last_error TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS uq_opml_subscriptions_user_url
    ON opml_subscriptions(user_id, opml_url)
    WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_opml_subscriptions_due
    ON opml_subscriptions(next_sync_at)
    WHERE deleted_at IS NULL;

ALTER TABLE sources
    ADD COLUMN IF NOT EXISTS opml_subscription_id UUID REFERENCES opml_subscriptions(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_sources_opml_subscription
    ON sources(opml_subscription_id)
    WHERE opml_subscription_id IS NOT NULL AND deleted_at IS NULL;

ALTER TABLE entries
    ADD COLUMN IF NOT EXISTS cluster_key TEXT;

CREATE INDEX IF NOT EXISTS idx_entries_user_cluster
    ON entries(user_id, cluster_key)
    WHERE cluster_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_states_user_unseen_unread
    ON user_entry_states(user_id, unseen, unread);

COMMIT;
