import {
  EntriesQuerySchema,
  MarkSeenRequestSchema,
  UpdateEntryStateRequestSchema,
} from "@reader/core";
import { Hono } from "hono";
import type { Pool } from "pg";
import { z } from "zod";
import { type AppEnv, requireScope } from "../auth/middleware.ts";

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
  published_at: Date;
  unseen: boolean;
  unread: boolean;
  favorite: boolean;
  read_later: boolean;
  rating: number | null;
  playback_position_sec: number;
  playback_speed: string | number;
  completed: boolean;
  sync_seq: string | number;
}

function serializeEntry(row: EntryListRow) {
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
    node_ids: [] as string[],
    sync_seq: Number(row.sync_seq ?? 0),
  };
}

export function createEntryRoutes(pool: Pool): Hono<AppEnv> {
  const routes = new Hono<AppEnv>();

  routes.get("/entries", requireScope("sync:rw"), async (c) => {
    const auth = c.get("auth");
    const parsedQuery = EntriesQuerySchema.safeParse({
      source_id: c.req.query("source_id"),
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
    if (q.only_unread) {
      conditions.push("COALESCE(ues.unread, TRUE) = TRUE");
    }
    if (q.only_unseen) {
      conditions.push("COALESCE(ues.unseen, TRUE) = TRUE");
    }

    const whereClause = conditions.join(" AND ");
    const fetchLimit = q.limit + 1;
    params.push(fetchLimit, q.offset);
    const limitIdx = params.length - 1;
    const offsetIdx = params.length;

    const baseCte = `
      WITH filtered AS (
        SELECT e.id,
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
               e.published_at,
               COALESCE(ues.unseen, TRUE) AS unseen,
               COALESCE(ues.unread, TRUE) AS unread,
               COALESCE(ues.favorite, FALSE) AS favorite,
               COALESCE(ues.read_later, FALSE) AS read_later,
               ues.rating,
               COALESCE(ues.playback_position_sec, 0) AS playback_position_sec,
               COALESCE(ues.playback_speed, 1.00) AS playback_speed,
               COALESCE(ues.completed, FALSE) AS completed,
               COALESCE(ues.sync_seq, 0) AS sync_seq,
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

    const updated = await pool.query<{
      entry_id: string;
      unseen: boolean;
      unread: boolean;
      favorite: boolean;
      read_later: boolean;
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
              sync_seq = nextval('global_sync_seq'),
              updated_at = NOW()
        WHERE user_id = $1 AND entry_id = $2
        RETURNING entry_id, unseen, unread, favorite, read_later, sync_seq`,
      [
        auth.userId,
        entryIdParsed.data,
        nextUnseen,
        parsed.data.unread ?? null,
        parsed.data.favorite ?? null,
        parsed.data.read_later ?? null,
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
      sync_seq: Number(row.sync_seq),
    });
  });

  return routes;
}
