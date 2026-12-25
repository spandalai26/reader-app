-- Rollback: 0003_phase2_organization_and_themes.down.sql

BEGIN;

DROP INDEX IF EXISTS idx_states_user_rating;
DROP INDEX IF EXISTS idx_states_user_read_later;
DROP INDEX IF EXISTS idx_states_user_favorite;
DROP INDEX IF EXISTS idx_source_nodes_user_node_active;
DROP INDEX IF EXISTS idx_entry_nodes_user_node_active;

DROP INDEX IF EXISTS idx_annotations_note_trgm;
DROP INDEX IF EXISTS idx_annotations_search_vector;
DROP INDEX IF EXISTS idx_nodes_name_trgm;
DROP INDEX IF EXISTS idx_entries_url_trgm;
DROP INDEX IF EXISTS idx_entries_title_trgm;

ALTER TABLE users
    DROP COLUMN IF EXISTS custom_css,
    DROP COLUMN IF EXISTS layout_mode,
    DROP COLUMN IF EXISTS theme_mode;

DROP INDEX IF EXISTS idx_filter_rules_user_active;
ALTER TABLE filter_rules
    DROP COLUMN IF EXISTS updated_at,
    DROP COLUMN IF EXISTS sync_seq;

ALTER TABLE sources
    DROP COLUMN IF EXISTS poll_strategy;

COMMIT;
