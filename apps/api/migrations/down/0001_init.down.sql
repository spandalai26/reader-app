-- Rollback Migration: 0001_init.down.sql
-- Description: Cleanly reverses 0001_init.sql in reverse dependency order.
-- Stored under migrations/down/ so docker-entrypoint-initdb.d only executes forward migrations.

BEGIN;

DROP TABLE IF EXISTS opml_subscriptions;
DROP TABLE IF EXISTS processed_mutations;
DROP TABLE IF EXISTS annotations;
DROP TABLE IF EXISTS filter_rules;
DROP TABLE IF EXISTS entry_nodes;
DROP TABLE IF EXISTS source_nodes;
DROP TABLE IF EXISTS node_edges;
DROP TABLE IF EXISTS nodes;
DROP TABLE IF EXISTS user_entry_states;
DROP TABLE IF EXISTS entries;
DROP TABLE IF EXISTS sources;
DROP TYPE IF EXISTS source_kind;
DROP TABLE IF EXISTS ingest_addresses;
DROP TABLE IF EXISTS personal_access_tokens;
DROP TABLE IF EXISTS web_sessions;
DROP TABLE IF EXISTS users;

DROP SEQUENCE IF EXISTS global_sync_seq;

-- Extensions (pgcrypto, pg_trgm) are intentionally preserved to avoid impacting other schemas.

COMMIT;
