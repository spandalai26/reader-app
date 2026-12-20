-- Migration: 0001_init.sql
-- Description: Core schema for multi-format RSS reader, graph taxonomy, dual-mode auth, and delta sync

BEGIN;

CREATE EXTENSION IF NOT EXISTS "pgcrypto";
CREATE EXTENSION IF NOT EXISTS "pg_trgm";

-- Monotonic global sequence for cross-device delta sync cursors
CREATE SEQUENCE IF NOT EXISTS global_sync_seq START 1;

-- ============================================================================
-- 1. USERS & DUAL-MODE AUTHENTICATION
-- ============================================================================
CREATE TABLE users (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    email TEXT UNIQUE,
    display_name TEXT NOT NULL,
    is_local_owner BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    deleted_at TIMESTAMPTZ
);

-- Seed deterministic local owner for AUTH_MODE=local (zero-signup self-hosted mode)
INSERT INTO users (id, email, display_name, is_local_owner)
VALUES ('00000000-0000-0000-0000-000000000001', NULL, 'Local Owner', TRUE)
ON CONFLICT (id) DO NOTHING;

CREATE TABLE web_sessions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL UNIQUE,
    expires_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Scoped Bearer tokens for Shortcuts, iOS/Android Share Extensions, and mobile sync
CREATE TABLE personal_access_tokens (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    scopes TEXT[] NOT NULL DEFAULT ARRAY['sync:rw', 'ingest:write'],
    last_used_at TIMESTAMPTZ,
    expires_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    revoked_at TIMESTAMPTZ
);

CREATE INDEX idx_pat_user_active ON personal_access_tokens(user_id) WHERE revoked_at IS NULL;

-- ============================================================================
-- 2. INBOUND NEWSLETTER ADDRESSES & SUBSCRIPTION SOURCES
-- ============================================================================
CREATE TABLE ingest_addresses (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    local_part TEXT NOT NULL UNIQUE, -- <token>@ingest.yourdomain.tld
    label TEXT,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    deleted_at TIMESTAMPTZ
);

CREATE TYPE source_kind AS ENUM (
    'rss',
    'atom',
    'json_feed',
    'youtube',
    'podcast',
    'newsletter',
    'manual_url'
);

CREATE TABLE sources (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind source_kind NOT NULL,
    title TEXT NOT NULL,
    site_url TEXT,
    feed_url TEXT,
    -- Normalized sender key for newsletter auto-grouping: (List-ID or canonical From)
    newsletter_sender_key TEXT,
    -- HTTP conditional polling & scheduling
    etag TEXT,
    last_modified TEXT,
    poll_interval_sec INTEGER NOT NULL DEFAULT 1800,
    last_polled_at TIMESTAMPTZ,
    next_poll_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    consecutive_failures INTEGER NOT NULL DEFAULT 0,
    last_error TEXT,
    -- Format-specific preferences
    exclude_shorts BOOLEAN NOT NULL DEFAULT TRUE,
    sync_seq BIGINT NOT NULL DEFAULT nextval('global_sync_seq'),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    deleted_at TIMESTAMPTZ
);

CREATE UNIQUE INDEX uq_sources_user_feed_url
    ON sources(user_id, feed_url)
    WHERE feed_url IS NOT NULL AND deleted_at IS NULL;

CREATE UNIQUE INDEX uq_sources_user_newsletter_sender
    ON sources(user_id, newsletter_sender_key)
    WHERE newsletter_sender_key IS NOT NULL AND deleted_at IS NULL;

CREATE INDEX idx_sources_poll_due ON sources(next_poll_at) WHERE deleted_at IS NULL AND feed_url IS NOT NULL;
CREATE INDEX idx_sources_sync ON sources(user_id, sync_seq);

-- ============================================================================
-- 3. NORMALIZED ENTRIES (ARTICLES, NEWSLETTERS, YOUTUBE, PODCASTS)
-- ============================================================================
CREATE TABLE entries (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    source_id UUID NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
    guid TEXT,
    dedupe_hash TEXT NOT NULL, -- SHA-256 fallback of (source_id, canonical_url, title)
    canonical_url TEXT,
    title TEXT NOT NULL,
    author TEXT,
    summary TEXT,
    content_html TEXT,         -- Sanitized HTML
    content_text TEXT,         -- Plain-text/Markdown for search & offline lite cache
    extracted_html TEXT,       -- On-demand Readability extraction
    translated_html TEXT,      -- On-demand per-article translation
    translated_lang TEXT,
    -- Media & format-specific metadata
    media_type TEXT NOT NULL DEFAULT 'article', -- 'article' | 'newsletter' | 'video' | 'podcast'
    enclosure_url TEXT,
    enclosure_mime TEXT,
    duration_sec INTEGER,
    is_short BOOLEAN NOT NULL DEFAULT FALSE,
    is_confirmation_email BOOLEAN NOT NULL DEFAULT FALSE,
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    -- Full-text search vector
    search_vector tsvector GENERATED ALWAYS AS (
        setweight(to_tsvector('english', coalesce(title, '')), 'A') ||
        setweight(to_tsvector('english', coalesce(author, '')), 'B') ||
        setweight(to_tsvector('english', coalesce(content_text, '')), 'C')
    ) STORED,
    published_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    fetched_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX uq_entries_source_guid ON entries(source_id, guid) WHERE guid IS NOT NULL;
CREATE UNIQUE INDEX uq_entries_source_dedupe_hash ON entries(source_id, dedupe_hash);
CREATE INDEX idx_entries_user_published ON entries(user_id, published_at DESC);
CREATE INDEX idx_entries_source_published ON entries(source_id, published_at DESC);
CREATE INDEX idx_entries_search_vector ON entries USING GIN(search_vector);

-- ============================================================================
-- 4. PER-USER TRIAGE & MEDIA PLAYBACK STATE (DELTA-SYNCED)
-- ============================================================================
CREATE TABLE user_entry_states (
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    entry_id UUID NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
    -- Two-stage read state: unseen (scroll-past) vs unread (explicit open/mark)
    unseen BOOLEAN NOT NULL DEFAULT TRUE,
    unread BOOLEAN NOT NULL DEFAULT TRUE,
    unread_updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    favorite BOOLEAN NOT NULL DEFAULT FALSE,
    favorite_updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    read_later BOOLEAN NOT NULL DEFAULT FALSE,
    read_later_updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    rating SMALLINT CHECK (rating BETWEEN 1 AND 5),
    rating_updated_at TIMESTAMPTZ,
    -- Podcast / video playback progress
    playback_position_sec INTEGER NOT NULL DEFAULT 0,
    playback_speed NUMERIC(3, 2) NOT NULL DEFAULT 1.00,
    completed BOOLEAN NOT NULL DEFAULT FALSE,
    playback_updated_at TIMESTAMPTZ,
    -- Sync tracking
    sync_seq BIGINT NOT NULL DEFAULT nextval('global_sync_seq'),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (user_id, entry_id)
);

-- Fast badge count index (< 10ms target)
CREATE INDEX idx_states_badge_unseen ON user_entry_states(user_id) WHERE unseen = TRUE;
CREATE INDEX idx_states_badge_unread ON user_entry_states(user_id) WHERE unread = TRUE;
CREATE INDEX idx_states_sync ON user_entry_states(user_id, sync_seq);

-- ============================================================================
-- 5. GRAPH CATEGORIZATION (FOLDERS, TAGS, VIRTUAL EDGES) & KEYWORD RULES
-- ============================================================================
CREATE TABLE nodes (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    slug TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'tag', -- 'tag' | 'folder' | 'smart_view'
    color TEXT,
    icon TEXT,
    sync_seq BIGINT NOT NULL DEFAULT nextval('global_sync_seq'),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    deleted_at TIMESTAMPTZ
);

CREATE UNIQUE INDEX uq_nodes_user_slug ON nodes(user_id, slug) WHERE deleted_at IS NULL;
CREATE INDEX idx_nodes_sync ON nodes(user_id, sync_seq);

-- Optional parent/child hierarchy between graph nodes (supports multi-parent DAG)
CREATE TABLE node_edges (
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    parent_node_id UUID NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
    child_node_id UUID NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
    sync_seq BIGINT NOT NULL DEFAULT nextval('global_sync_seq'),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    deleted_at TIMESTAMPTZ,
    PRIMARY KEY (user_id, parent_node_id, child_node_id)
);

-- Associate sources (feeds) with multiple graph nodes
CREATE TABLE source_nodes (
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    source_id UUID NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
    node_id UUID NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
    sync_seq BIGINT NOT NULL DEFAULT nextval('global_sync_seq'),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    deleted_at TIMESTAMPTZ,
    PRIMARY KEY (user_id, source_id, node_id)
);

-- Associate individual entries with multiple graph nodes (OR-Set tombstone semantics)
CREATE TABLE entry_nodes (
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    entry_id UUID NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
    node_id UUID NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
    sync_seq BIGINT NOT NULL DEFAULT nextval('global_sync_seq'),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    deleted_at TIMESTAMPTZ,
    PRIMARY KEY (user_id, entry_id, node_id)
);

CREATE INDEX idx_entry_nodes_sync ON entry_nodes(user_id, sync_seq);

CREATE TABLE filter_rules (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    source_id UUID REFERENCES sources(id) ON DELETE CASCADE, -- NULL = global rule
    rule_type TEXT NOT NULL CHECK (rule_type IN ('allow', 'block')),
    match_field TEXT NOT NULL DEFAULT 'title_and_summary',
    pattern TEXT NOT NULL,
    is_regex BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    deleted_at TIMESTAMPTZ
);

-- ============================================================================
-- 6. PRIVATE ANNOTATIONS & HIGHLIGHTS
-- ============================================================================
CREATE TABLE annotations (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    entry_id UUID NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
    quote_text TEXT,
    note_markdown TEXT NOT NULL,
    version INTEGER NOT NULL DEFAULT 1, -- Optimistic concurrency check for conflict-safe merges
    sync_seq BIGINT NOT NULL DEFAULT nextval('global_sync_seq'),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    deleted_at TIMESTAMPTZ
);

CREATE INDEX idx_annotations_entry ON annotations(user_id, entry_id) WHERE deleted_at IS NULL;
CREATE INDEX idx_annotations_sync ON annotations(user_id, sync_seq);

-- ============================================================================
-- 7. SYNC IDEMPOTENCY LEDGER & LIVE OPML SUBSCRIPTIONS
-- ============================================================================
CREATE TABLE processed_mutations (
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    mutation_id UUID NOT NULL,
    applied_sync_seq BIGINT NOT NULL,
    response_payload JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (user_id, mutation_id)
);

CREATE INDEX idx_processed_mutations_ttl ON processed_mutations(created_at);

CREATE TABLE opml_subscriptions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    opml_url TEXT NOT NULL,
    etag TEXT,
    last_modified TEXT,
    last_synced_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    deleted_at TIMESTAMPTZ
);

COMMIT;