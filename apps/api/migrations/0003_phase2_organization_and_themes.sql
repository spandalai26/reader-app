-- Migration: 0003_phase2_organization_and_themes.sql
-- Description: Phase 2 synthetic feed polling, filter rule sync tracking, full-text & trigram search indexes, graph edge indexes, and user theme/layout preferences

BEGIN;

ALTER TABLE sources
    ADD COLUMN IF NOT EXISTS poll_strategy TEXT NOT NULL DEFAULT 'feed'
    CHECK (poll_strategy IN ('feed', 'synthetic_html'));

ALTER TABLE filter_rules
    ADD COLUMN IF NOT EXISTS sync_seq BIGINT NOT NULL DEFAULT nextval('global_sync_seq'),
    ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

CREATE INDEX IF NOT EXISTS idx_filter_rules_user_active
    ON filter_rules(user_id, source_id)
    WHERE deleted_at IS NULL;

ALTER TABLE users
    ADD COLUMN IF NOT EXISTS theme_mode TEXT NOT NULL DEFAULT 'system'
    CHECK (theme_mode IN ('light', 'dark', 'system')),
    ADD COLUMN IF NOT EXISTS layout_mode TEXT NOT NULL DEFAULT 'list'
    CHECK (layout_mode IN ('list', 'card', 'magazine')),
    ADD COLUMN IF NOT EXISTS custom_css TEXT NOT NULL DEFAULT '';

-- Trigram & full-text search indexes across titles, URLs, tags, and annotations (FR-203)
CREATE INDEX IF NOT EXISTS idx_entries_title_trgm
    ON entries USING GIN(title gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_entries_url_trgm
    ON entries USING GIN(canonical_url gin_trgm_ops)
    WHERE canonical_url IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_nodes_name_trgm
    ON nodes USING GIN(name gin_trgm_ops)
    WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_annotations_search_vector
    ON annotations USING GIN(
        to_tsvector('english', coalesce(quote_text, '') || ' ' || coalesce(note_markdown, ''))
    )
    WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_annotations_note_trgm
    ON annotations USING GIN(note_markdown gin_trgm_ops)
    WHERE deleted_at IS NULL;

-- Graph & virtual-view composite indexes (FR-201)
CREATE INDEX IF NOT EXISTS idx_entry_nodes_user_node_active
    ON entry_nodes(user_id, node_id, entry_id)
    WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_source_nodes_user_node_active
    ON source_nodes(user_id, node_id, source_id)
    WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_states_user_favorite
    ON user_entry_states(user_id, entry_id)
    WHERE favorite = TRUE;

CREATE INDEX IF NOT EXISTS idx_states_user_read_later
    ON user_entry_states(user_id, entry_id)
    WHERE read_later = TRUE;

CREATE INDEX IF NOT EXISTS idx_states_user_rating
    ON user_entry_states(user_id, rating)
    WHERE rating IS NOT NULL;

COMMIT;
