import { createHash } from "node:crypto";
import {
  EntriesQuerySchema,
  MarkSeenRequestSchema,
  SaveUrlRequestSchema,
  UpdateEntryStateRequestSchema,
} from "@reader/core";
import { type Context, Hono } from "hono";
import type { Pool } from "pg";
import { z } from "zod";
import { type AppEnv, requireScope } from "../auth/middleware.ts";
import {
  MAX_HTML_BYTES,
  SsrfError,
  type SsrfHttpClient,
  parseAndValidateUrl,
} from "../http/ssrf-client.ts";
import { extractSingleArticleFromHtml } from "../ingestion/discovery/discover.ts";
import { computeStoryClusterKey } from "../parser/feed-parser.ts";

const UuidParamSchema = z.string().uuid();

interface EntryListRow {
  id: string;
  source_id: string;
  source_title: string | null;
  cluster_key: string | null;
  duplicate_count: string | number;
  canonical_url: string | null;
  title: string;
  author: string | null;
  summary: string | null;
  media_type: "article" | "newsletter" | "video" | "podcast";
  enclosure_url: string | null;
  enclosure_mime: string | null;
  duration_sec: number | null;
  is_short: boolean;
  is_confirmation_email: boolean;
  metadata: Record<string, unknown> | null;
  published_at: Date;
  unseen: boolean;
  unread: boolean;
  favorite: boolean;
  read_later: boolean;
  rating: number | null;
  playback_position_sec: number;
  playback_speed: string | number;
  completed: boolean;
  node_ids: string[] | null;
  annotation_count: string | number;
  sync_seq: string | number;
}

function serializeEntry(row: EntryListRow) {
  const rawMatched = row.metadata?.matched_allow_rules;
  const matchedAllowRules = Array.isArray(rawMatched)
    ? rawMatched.filter((v): v is string => typeof v === "string")
    : [];

  return {
    id: row.id,
    source_id: row.source_id,
    source_title: row.source_title,
    cluster_key: row.cluster_key,
    duplicate_count: Math.max(0, Number(row.duplicate_count ?? 0)),
    canonical_url: row.canonical_url,
    title: row.title,
    author: row.author,
    summary: row.summary,
    media_type: row.media_type,
    enclosure_url: row.enclosure_url,
    enclosure_mime: row.enclosure_mime,
    duration_sec: row.duration_sec === null ? null : Number(row.duration_sec),
    is_short: Boolean(row.is_short),
    is_confirmation_email: Boolean(row.is_confirmation_email),
    published_at: row.published_at.toISOString(),
    unseen: Boolean(row.unseen),
    unread: Boolean(row.unread),
    favorite: Boolean(row.favorite),
    read_later: Boolean(row.read_later),
    rating: row.rating === null ? null : Number(row.rating),
    playback_position_sec: Number(row.playback_position_sec ?? 0),
    playback_speed: Number(row.playback_speed ?? 1),
    completed: Boolean(row.completed),
    node_ids: row.node_ids ?? [],
    annotation_count: Number(row.annotation_count ?? 0),
    ...(matchedAllowRules.length > 0 ? { matched_allow_rules: matchedAllowRules } : {}),
    sync_seq: Number(row.sync_seq ?? 0),
  };
}

const ENTRY_METADATA_PROJECTION = `
  e.id,
  e.source_id,
  s.title AS source_title,
  e.cluster_key,
  e.canonical_url,
  e.title,
  e.author,
  e.summary,
  e.media_type,
  e.enclosure_url,
  e.enclosure_mime,
  e.duration_sec,
  e.is_short,
  e.is_confirmation_email,
  e.metadata,
  e.published_at,
  COALESCE(ues.unseen, TRUE) AS unseen,
  COALESCE(ues.unread, TRUE) AS unread,
  COALESCE(ues.favorite, FALSE) AS favorite,
  COALESCE(ues.read_later, FALSE) AS read_later,
  ues.rating,
  COALESCE(ues.playback_position_sec, 0) AS playback_position_sec,
  COALESCE(ues.playback_speed, 1.00) AS playback_speed,
  COALESCE(ues.completed, FALSE) AS completed,
  COALESCE(
    (SELECT array_agg(DISTINCT combined.node_id)
       FROM (
         SELECT en.node_id
           FROM entry_nodes en
           JOIN nodes n ON n.id = en.node_id AND n.deleted_at IS NULL
          WHERE en.user_id = e.user_id AND en.entry_id = e.id AND en.deleted_at IS NULL
         UNION
         SELECT sn.node_id
           FROM source_nodes sn
           JOIN nodes n ON n.id = sn.node_id AND n.deleted_at IS NULL
          WHERE sn.user_id = e.user_id AND sn.source_id = e.source_id AND sn.deleted_at IS NULL
       ) combined),
    ARRAY[]::uuid[]
  ) AS node_ids,
  (SELECT COUNT(*)
     FROM annotations a
    WHERE a.user_id = e.user_id AND a.entry_id = e.id AND a.deleted_at IS NULL) AS annotation_count,
  COALESCE(ues.sync_seq, 0) AS sync_seq
`;

async function fetchEntryMetadataById(pool: Pool, userId: string, entryId: string) {
  const res = await pool.query<EntryListRow>(
    `SELECT ${ENTRY_METADATA_PROJECTION},
            0 AS duplicate_count
       FROM entries e
       JOIN sources s ON s.id = e.source_id
       LEFT JOIN user_entry_states ues ON ues.entry_id = e.id AND ues.user_id = e.user_id
      WHERE e.id = $1 AND e.user_id = $2
      LIMIT 1`,
    [entryId, userId],
  );
  return res.rows[0] ? serializeEntry(res.rows[0]) : null;
}

async function ensureSavedLinksSource(pool: Pool, userId: string): Promise<string> {
  const existing = await pool.query<{ id: string }>(
    `SELECT id FROM sources
      WHERE user_id = $1 AND kind = 'manual_url' AND feed_url IS NULL AND deleted_at IS NULL
      ORDER BY created_at ASC
      LIMIT 1`,
    [userId],
  );
  if (existing.rows[0]) {
    return existing.rows[0].id;
  }

  const inserted = await pool.query<{ id: string }>(
    `INSERT INTO sources (user_id, kind, title, poll_strategy)
     VALUES ($1, 'manual_url', 'Saved Links', 'feed')
     RETURNING id`,
    [userId],
  );
  const id = inserted.rows[0]?.id;
  if (!id) {
    throw new Error("Failed to initialize manual_url Saved Links source");
  }
  return id;
}

export function createEntryRoutes(pool: Pool, httpClient: SsrfHttpClient): Hono<AppEnv> {
  const routes = new Hono<AppEnv>();

  routes.get("/entries", requireScope("sync:rw"), async (c) => {
    const auth = c.get("auth");
    const parsedQuery = EntriesQuerySchema.safeParse({
      source_id: c.req.query("source_id"),
      node_id: c.req.query("node_id"),
      favorite: c.req.query("favorite"),
      read_later: c.req.query("read_later"),
      min_rating: c.req.query("min_rating"),
      q: c.req.query("q"),
      only_unread: c.req.query("only_unread"),
      only_unseen: c.req.query("only_unseen"),
      collapse_duplicates: c.req.query("collapse_duplicates"),
      limit: c.req.query("limit"),
      offset: c.req.query("offset"),
    });

    if (!parsedQuery.success) {
      return c.json(
        {
          code: "VALIDATION_ERROR",
          message: parsedQuery.error.issues[0]?.message ?? "Invalid query parameters",
        },
        400,
      );
    }

    const q = parsedQuery.data;
    const params: unknown[] = [auth.userId];
    const conditions: string[] = ["e.user_id = $1", "s.deleted_at IS NULL"];

    if (q.source_id) {
      params.push(q.source_id);
      conditions.push(`e.source_id = $${params.length}`);
    }

    if (q.node_id) {
      params.push(q.node_id);
      const nodeIdx = params.length;
      conditions.push(`(
        EXISTS (
          SELECT 1
            FROM entry_nodes en
            JOIN nodes n ON n.id = en.node_id AND n.deleted_at IS NULL
           WHERE en.user_id = e.user_id
             AND en.entry_id = e.id
             AND en.node_id = $${nodeIdx}
             AND en.deleted_at IS NULL
        )
        OR EXISTS (
          SELECT 1
            FROM source_nodes sn
            JOIN nodes n ON n.id = sn.node_id AND n.deleted_at IS NULL
           WHERE sn.user_id = e.user_id
             AND sn.source_id = e.source_id
             AND sn.node_id = $${nodeIdx}
             AND sn.deleted_at IS NULL
        )
      )`);
    }

    if (q.favorite !== undefined) {
      params.push(q.favorite);
      conditions.push(`COALESCE(ues.favorite, FALSE) = $${params.length}`);
    }

    if (q.read_later !== undefined) {
      params.push(q.read_later);
      conditions.push(`COALESCE(ues.read_later, FALSE) = $${params.length}`);
    }

    if (q.min_rating !== undefined) {
      params.push(q.min_rating);
      conditions.push(`ues.rating >= $${params.length}`);
    }

    if (q.only_unread) {
      conditions.push("COALESCE(ues.unread, TRUE) = TRUE");
    }

    if (q.only_unseen) {
      conditions.push("COALESCE(ues.unseen, TRUE) = TRUE");
    }

    // Full-text & trigram search across titles, bodies, URLs, tags, and personal notes (FR-203)
    if (q.q) {
      params.push(q.q);
      const qIdx = params.length;
      params.push(`%${q.q}%`);
      const likeIdx = params.length;
      conditions.push(`(
        e.search_vector @@ websearch_to_tsquery('english', $${qIdx})
        OR e.title ILIKE $${likeIdx}
        OR COALESCE(e.summary, '') ILIKE $${likeIdx}
        OR COALESCE(e.content_text, '') ILIKE $${likeIdx}
        OR COALESCE(e.canonical_url, '') ILIKE $${likeIdx}
        OR EXISTS (
          SELECT 1
            FROM entry_nodes en
            JOIN nodes n ON n.id = en.node_id AND n.deleted_at IS NULL
           WHERE en.user_id = e.user_id
             AND en.entry_id = e.id
             AND en.deleted_at IS NULL
             AND (n.name ILIKE $${likeIdx} OR n.slug ILIKE $${likeIdx})
        )
        OR EXISTS (
          SELECT 1
            FROM source_nodes sn
            JOIN nodes n ON n.id = sn.node_id AND n.deleted_at IS NULL
           WHERE sn.user_id = e.user_id
             AND sn.source_id = e.source_id
             AND sn.deleted_at IS NULL
             AND (n.name ILIKE $${likeIdx} OR n.slug ILIKE $${likeIdx})
        )
        OR EXISTS (
          SELECT 1
            FROM annotations a
           WHERE a.user_id = e.user_id
             AND a.entry_id = e.id
             AND a.deleted_at IS NULL
             AND (
               to_tsvector('english', coalesce(a.quote_text, '') || ' ' || coalesce(a.note_markdown, ''))
                 @@ websearch_to_tsquery('english', $${qIdx})
               OR a.note_markdown ILIKE $${likeIdx}
               OR COALESCE(a.quote_text, '') ILIKE $${likeIdx}
             )
        )
      )`);
    }

    const whereClause = conditions.join(" AND ");
    const fetchLimit = q.limit + 1;
    params.push(fetchLimit, q.offset);
    const limitIdx = params.length - 1;
    const offsetIdx = params.length;

    // Chronological integrity invariant (FR-CORE-01): ALWAYS order by published_at DESC, id DESC
    const baseCte = `
      WITH filtered AS (
        SELECT ${ENTRY_METADATA_PROJECTION},
               CASE
                 WHEN e.cluster_key IS NULL THEN 0
                 ELSE COUNT(*) OVER (PARTITION BY e.cluster_key) - 1
               END AS duplicate_count,
               CASE
                 WHEN e.cluster_key IS NULL THEN 1
                 ELSE ROW_NUMBER() OVER (PARTITION BY e.cluster_key ORDER BY e.published_at DESC, e.id DESC)
               END AS cluster_rank
          FROM entries e
          JOIN sources s ON s.id = e.source_id
          LEFT JOIN user_entry_states ues ON ues.entry_id = e.id AND ues.user_id = e.user_id
         WHERE ${whereClause}
      )
      SELECT *
        FROM filtered
       ${q.collapse_duplicates ? "WHERE cluster_rank = 1" : ""}
       ORDER BY published_at DESC, id DESC
       LIMIT $${limitIdx}
      OFFSET $${offsetIdx}
    `;

    const res = await pool.query<EntryListRow>(baseCte, params);
    const hasMore = res.rows.length > q.limit;
    const rows = hasMore ? res.rows.slice(0, q.limit) : res.rows;

    return c.json({
      entries: rows.map(serializeEntry),
      has_more: hasMore,
    });
  });

  // Manual URL / Read-Later Saving (FR-204) — supports ingest:write Bearer tokens for Shortcuts & Bookmarklets
  const saveUrlHandler = async (c: Context<AppEnv>) => {
    const auth = c.get("auth");
    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json({ code: "INVALID_JSON", message: "Request body must be valid JSON" }, 400);
    }

    const parsed = SaveUrlRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        { code: "VALIDATION_ERROR", message: parsed.error.issues[0]?.message ?? "Invalid request" },
        400,
      );
    }

    let validatedUrl: string;
    try {
      validatedUrl = parseAndValidateUrl(parsed.data.url).toString();
    } catch (err) {
      const message = err instanceof SsrfError ? err.message : "Invalid URL";
      return c.json({ code: "INVALID_URL", message }, 400);
    }

    const now = new Date();
    let title = parsed.data.title ?? validatedUrl;
    let canonicalUrl = validatedUrl;
    let author: string | null = null;
    let summary: string | null = null;
    let contentHtml: string | null = null;
    let contentText: string | null = null;
    let publishedAt = now;

    try {
      const response = await httpClient.fetch(validatedUrl, {
        maxBytes: MAX_HTML_BYTES,
        accept: "text/html, application/xhtml+xml;q=0.9, */*;q=0.5",
      });

      if (response.status >= 200 && response.status < 300) {
        const extracted = extractSingleArticleFromHtml(
          response.body.toString("utf8"),
          response.finalUrl,
          { now, titleOverride: parsed.data.title },
        );
        title = extracted.title;
        canonicalUrl = extracted.canonicalUrl;
        author = extracted.author;
        summary = extracted.summary;
        contentHtml = extracted.contentHtml;
        contentText = extracted.contentText;
        publishedAt = extracted.publishedAt;
      }
    } catch (err) {
      if (err instanceof SsrfError) {
        return c.json({ code: err.code, message: err.message }, 400);
      }
      // Non-SSRF transient fetch failure: still save the bookmark with provided metadata
    }

    const sourceId = await ensureSavedLinksSource(pool, auth.userId);
    const dedupeHash = createHash("sha256").update(`manual_url|${canonicalUrl}`).digest("hex");
    const clusterKey = computeStoryClusterKey(title, canonicalUrl);

    const existing = await pool.query<{ id: string }>(
      `SELECT id FROM entries
        WHERE source_id = $1 AND (guid = $2 OR dedupe_hash = $3)
        LIMIT 1`,
      [sourceId, canonicalUrl, dedupeHash],
    );

    let entryId = existing.rows[0]?.id;
    if (entryId) {
      await pool.query(
        `UPDATE entries
            SET title = $2,
                author = COALESCE($3, author),
                summary = COALESCE($4, summary),
                content_html = COALESCE($5, content_html),
                content_text = COALESCE($6, content_text),
                cluster_key = COALESCE($7, cluster_key),
                updated_at = NOW()
          WHERE id = $1`,
        [entryId, title, author, summary, contentHtml, contentText, clusterKey],
      );
    } else {
      const inserted = await pool.query<{ id: string }>(
        `INSERT INTO entries (
           user_id, source_id, guid, dedupe_hash, canonical_url, title, author,
           summary, content_html, content_text, media_type, cluster_key, published_at
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'article', $11, $12)
         RETURNING id`,
        [
          auth.userId,
          sourceId,
          canonicalUrl,
          dedupeHash,
          canonicalUrl,
          title,
          author,
          summary,
          contentHtml,
          contentText,
          clusterKey,
          publishedAt.toISOString(),
        ],
      );
      entryId = inserted.rows[0]?.id;
    }

    if (!entryId) {
      return c.json({ code: "INTERNAL_ERROR", message: "Failed to save URL entry" }, 500);
    }

    // Initialize state (preserve existing unseen/unread if already saved, update read_later)
    await pool.query(
      `INSERT INTO user_entry_states (user_id, entry_id, unseen, unread, read_later, read_later_updated_at)
       VALUES ($1, $2, TRUE, TRUE, $3, NOW())
       ON CONFLICT (user_id, entry_id)
       DO UPDATE SET read_later = $3,
                     read_later_updated_at = NOW(),
                     sync_seq = nextval('global_sync_seq'),
                     updated_at = NOW()`,
      [auth.userId, entryId, parsed.data.read_later],
    );

    if (parsed.data.node_ids && parsed.data.node_ids.length > 0) {
      for (const nodeId of new Set(parsed.data.node_ids)) {
        const ownsNode = await pool.query<{ id: string }>(
          "SELECT id FROM nodes WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL LIMIT 1",
          [nodeId, auth.userId],
        );
        if (ownsNode.rows[0]) {
          await pool.query(
            `INSERT INTO entry_nodes (user_id, entry_id, node_id)
             VALUES ($1, $2, $3)
             ON CONFLICT (user_id, entry_id, node_id)
             DO UPDATE SET deleted_at = NULL, sync_seq = nextval('global_sync_seq')`,
            [auth.userId, entryId, nodeId],
          );
        }
      }
    }

    if (parsed.data.note_markdown && parsed.data.note_markdown.trim().length > 0) {
      await pool.query(
        `INSERT INTO annotations (user_id, entry_id, note_markdown)
         VALUES ($1, $2, $3)`,
        [auth.userId, entryId, parsed.data.note_markdown.trim()],
      );
    }

    const saved = await fetchEntryMetadataById(pool, auth.userId, entryId);
    return c.json(saved, 201);
  };

  routes.post("/entries/save-url", requireScope("ingest:write"), saveUrlHandler);
  routes.post("/entries/save", requireScope("ingest:write"), saveUrlHandler);

  routes.get("/entries/:entryId/body", requireScope("sync:rw"), async (c) => {
    const auth = c.get("auth");
    const entryIdParsed = UuidParamSchema.safeParse(c.req.param("entryId"));
    if (!entryIdParsed.success) {
      return c.json({ code: "VALIDATION_ERROR", message: "Invalid entryId UUID" }, 400);
    }

    const res = await pool.query<{
      id: string;
      content_html: string | null;
      content_text: string | null;
      extracted_html: string | null;
      translated_html: string | null;
      translated_lang: string | null;
    }>(
      `SELECT id, content_html, content_text, extracted_html, translated_html, translated_lang
         FROM entries
        WHERE id = $1 AND user_id = $2
        LIMIT 1`,
      [entryIdParsed.data, auth.userId],
    );

    const row = res.rows[0];
    if (!row) {
      return c.json({ code: "NOT_FOUND", message: "Entry not found" }, 404);
    }

    return c.json(row);
  });

  routes.post("/entries/mark-seen", requireScope("sync:rw"), async (c) => {
    const auth = c.get("auth");
    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json({ code: "INVALID_JSON", message: "Request body must be valid JSON" }, 400);
    }

    const parsed = MarkSeenRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        { code: "VALIDATION_ERROR", message: parsed.error.issues[0]?.message ?? "Invalid request" },
        400,
      );
    }

    // Two-stage state invariant (FR-104): scroll-past transitions unseen -> false ONLY.
    // Never modifies unread.
    const res = await pool.query<{ entry_id: string }>(
      `UPDATE user_entry_states
          SET unseen = FALSE,
              sync_seq = nextval('global_sync_seq'),
              updated_at = NOW()
        WHERE user_id = $1
          AND entry_id = ANY($2::uuid[])
          AND unseen = TRUE
        RETURNING entry_id`,
      [auth.userId, parsed.data.entry_ids],
    );

    return c.json({
      updated_ids: res.rows.map((r) => r.entry_id),
    });
  });

  routes.patch("/entries/:entryId/state", requireScope("sync:rw"), async (c) => {
    const auth = c.get("auth");
    const entryIdParsed = UuidParamSchema.safeParse(c.req.param("entryId"));
    if (!entryIdParsed.success) {
      return c.json({ code: "VALIDATION_ERROR", message: "Invalid entryId UUID" }, 400);
    }

    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json({ code: "INVALID_JSON", message: "Request body must be valid JSON" }, 400);
    }

    const parsed = UpdateEntryStateRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        { code: "VALIDATION_ERROR", message: parsed.error.issues[0]?.message ?? "Invalid request" },
        400,
      );
    }

    const ownsEntry = await pool.query<{ id: string }>(
      "SELECT id FROM entries WHERE id = $1 AND user_id = $2 LIMIT 1",
      [entryIdParsed.data, auth.userId],
    );
    if (!ownsEntry.rows[0]) {
      return c.json({ code: "NOT_FOUND", message: "Entry not found" }, 404);
    }

    // Ensure state row exists
    await pool.query(
      `INSERT INTO user_entry_states (user_id, entry_id, unseen, unread)
       VALUES ($1, $2, TRUE, TRUE)
       ON CONFLICT (user_id, entry_id) DO NOTHING`,
      [auth.userId, entryIdParsed.data],
    );

    // Explicit read (unread -> false) also transitions unseen -> false per FR-104
    const nextUnseen =
      parsed.data.unread === false
        ? false
        : parsed.data.unseen !== undefined
          ? parsed.data.unseen
          : null;

    const hasRatingUpdate = parsed.data.rating !== undefined;

    const updated = await pool.query<{
      entry_id: string;
      unseen: boolean;
      unread: boolean;
      favorite: boolean;
      read_later: boolean;
      rating: number | null;
      sync_seq: string | number;
    }>(
      `UPDATE user_entry_states
          SET unseen = COALESCE($3, unseen),
              unread = COALESCE($4, unread),
              unread_updated_at = CASE WHEN $4 IS NOT NULL THEN NOW() ELSE unread_updated_at END,
              favorite = COALESCE($5, favorite),
              favorite_updated_at = CASE WHEN $5 IS NOT NULL THEN NOW() ELSE favorite_updated_at END,
              read_later = COALESCE($6, read_later),
              read_later_updated_at = CASE WHEN $6 IS NOT NULL THEN NOW() ELSE read_later_updated_at END,
              rating = CASE WHEN $7::boolean THEN $8 ELSE rating END,
              rating_updated_at = CASE WHEN $7::boolean THEN NOW() ELSE rating_updated_at END,
              sync_seq = nextval('global_sync_seq'),
              updated_at = NOW()
        WHERE user_id = $1 AND entry_id = $2
        RETURNING entry_id, unseen, unread, favorite, read_later, rating, sync_seq`,
      [
        auth.userId,
        entryIdParsed.data,
        nextUnseen,
        parsed.data.unread ?? null,
        parsed.data.favorite ?? null,
        parsed.data.read_later ?? null,
        hasRatingUpdate,
        parsed.data.rating ?? null,
      ],
    );

    const row = updated.rows[0];
    if (!row) {
      return c.json({ code: "NOT_FOUND", message: "Entry state not found" }, 404);
    }

    return c.json({
      entry_id: row.entry_id,
      unseen: Boolean(row.unseen),
      unread: Boolean(row.unread),
      favorite: Boolean(row.favorite),
      read_later: Boolean(row.read_later),
      rating: row.rating === null ? null : Number(row.rating),
      sync_seq: Number(row.sync_seq),
    });
  });

  return routes;
}
