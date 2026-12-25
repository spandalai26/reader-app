import {
  CreateSourceRequestSchema,
  DiscoverSourceRequestSchema,
  UpdateSourceRequestSchema,
} from "@reader/core";
import { Hono } from "hono";
import type { Pool } from "pg";
import { z } from "zod";
import { type AppEnv, requireScope } from "../auth/middleware.ts";
import { SsrfError, type SsrfHttpClient, parseAndValidateUrl } from "../http/ssrf-client.ts";
import { discoverFeedCandidates } from "../ingestion/discovery/discover.ts";
import { pollSourceById } from "../ingestion/feeds/poller.ts";

const UuidParamSchema = z.string().uuid();

interface SourceQueryRow {
  id: string;
  kind: string;
  title: string;
  site_url: string | null;
  feed_url: string | null;
  poll_interval_sec: number;
  last_polled_at: Date | null;
  consecutive_failures: number;
  last_error: string | null;
  exclude_shorts: boolean;
  poll_strategy: "feed" | "synthetic_html";
  node_ids: string[] | null;
  sync_seq: string | number;
  unseen_count: string | number;
  unread_count: string | number;
}

function serializeSource(row: SourceQueryRow) {
  return {
    id: row.id,
    kind: row.kind,
    title: row.title,
    site_url: row.site_url,
    feed_url: row.feed_url,
    poll_interval_sec: Number(row.poll_interval_sec),
    last_polled_at: row.last_polled_at ? row.last_polled_at.toISOString() : null,
    consecutive_failures: Number(row.consecutive_failures),
    last_error: row.last_error,
    exclude_shorts: Boolean(row.exclude_shorts),
    poll_strategy: row.poll_strategy ?? "feed",
    node_ids: row.node_ids ?? [],
    unseen_count: Number(row.unseen_count ?? 0),
    unread_count: Number(row.unread_count ?? 0),
    sync_seq: Number(row.sync_seq),
  };
}

const SOURCE_SELECT_SQL = `
  SELECT s.id, s.kind, s.title, s.site_url, s.feed_url, s.poll_interval_sec,
         s.last_polled_at, s.consecutive_failures, s.last_error, s.exclude_shorts,
         COALESCE(s.poll_strategy, 'feed') AS poll_strategy,
         s.sync_seq,
         COALESCE(
           (SELECT array_agg(sn.node_id ORDER BY n.name ASC)
              FROM source_nodes sn
              JOIN nodes n ON n.id = sn.node_id AND n.deleted_at IS NULL
             WHERE sn.user_id = s.user_id AND sn.source_id = s.id AND sn.deleted_at IS NULL),
           ARRAY[]::uuid[]
         ) AS node_ids,
         COALESCE(SUM(CASE WHEN ues.unseen THEN 1 ELSE 0 END), 0) AS unseen_count,
         COALESCE(SUM(CASE WHEN ues.unread THEN 1 ELSE 0 END), 0) AS unread_count
    FROM sources s
    LEFT JOIN entries e ON e.source_id = s.id AND e.user_id = s.user_id
    LEFT JOIN user_entry_states ues ON ues.entry_id = e.id AND ues.user_id = s.user_id
`;

async function fetchSourceById(pool: Pool, userId: string, sourceId: string) {
  const res = await pool.query<SourceQueryRow>(
    `${SOURCE_SELECT_SQL}
      WHERE s.id = $1 AND s.user_id = $2 AND s.deleted_at IS NULL
      GROUP BY s.id
      LIMIT 1`,
    [sourceId, userId],
  );
  return res.rows[0] ? serializeSource(res.rows[0]) : null;
}

export function createSourceRoutes(pool: Pool, httpClient: SsrfHttpClient): Hono<AppEnv> {
  const routes = new Hono<AppEnv>();

  routes.get("/sources", requireScope("sync:rw"), async (c) => {
    const auth = c.get("auth");
    const res = await pool.query<SourceQueryRow>(
      `${SOURCE_SELECT_SQL}
        WHERE s.user_id = $1 AND s.deleted_at IS NULL
        GROUP BY s.id
        ORDER BY s.title ASC`,
      [auth.userId],
    );

    return c.json({ sources: res.rows.map(serializeSource) });
  });

  routes.post("/sources/discover", requireScope("ingest:write"), async (c) => {
    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json({ code: "INVALID_JSON", message: "Request body must be valid JSON" }, 400);
    }

    const parsed = DiscoverSourceRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        { code: "VALIDATION_ERROR", message: parsed.error.issues[0]?.message ?? "Invalid URL" },
        400,
      );
    }

    try {
      const candidates = await discoverFeedCandidates(parsed.data.url, httpClient);
      return c.json({ candidates });
    } catch (err) {
      if (err instanceof SsrfError) {
        return c.json({ code: err.code, message: err.message }, 400);
      }
      const message = err instanceof Error ? err.message : "Failed to discover feeds";
      return c.json({ code: "DISCOVERY_FAILED", message }, 502);
    }
  });

  routes.post("/sources", requireScope("ingest:write"), async (c) => {
    const auth = c.get("auth");
    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json({ code: "INVALID_JSON", message: "Request body must be valid JSON" }, 400);
    }

    const parsed = CreateSourceRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        { code: "VALIDATION_ERROR", message: parsed.error.issues[0]?.message ?? "Invalid request" },
        400,
      );
    }

    let normalizedFeedUrl: string;
    try {
      normalizedFeedUrl = parseAndValidateUrl(parsed.data.feed_url).toString();
    } catch (err) {
      const message = err instanceof SsrfError ? err.message : "Invalid feed URL";
      return c.json({ code: "INVALID_URL", message }, 400);
    }

    const existing = await pool.query<{ id: string }>(
      `SELECT id FROM sources
        WHERE user_id = $1 AND feed_url = $2 AND deleted_at IS NULL
        LIMIT 1`,
      [auth.userId, normalizedFeedUrl],
    );

    let sourceId = existing.rows[0]?.id;
    let statusCode: 200 | 201 = 200;

    if (!sourceId) {
      const initialKind = parsed.data.poll_strategy === "synthetic_html" ? "manual_url" : "rss";
      const inserted = await pool.query<{ id: string }>(
        `INSERT INTO sources (user_id, kind, title, feed_url, exclude_shorts, poll_strategy)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id`,
        [
          auth.userId,
          initialKind,
          parsed.data.title ?? normalizedFeedUrl,
          normalizedFeedUrl,
          parsed.data.exclude_shorts,
          parsed.data.poll_strategy,
        ],
      );
      sourceId = inserted.rows[0]?.id;
      statusCode = 201;
    }

    if (!sourceId) {
      return c.json({ code: "INTERNAL_ERROR", message: "Failed to create source" }, 500);
    }

    // Attach initial graph nodes if requested
    if (parsed.data.node_ids && parsed.data.node_ids.length > 0) {
      for (const nodeId of new Set(parsed.data.node_ids)) {
        const ownsNode = await pool.query<{ id: string }>(
          "SELECT id FROM nodes WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL LIMIT 1",
          [nodeId, auth.userId],
        );
        if (ownsNode.rows[0]) {
          await pool.query(
            `INSERT INTO source_nodes (user_id, source_id, node_id)
             VALUES ($1, $2, $3)
             ON CONFLICT (user_id, source_id, node_id)
             DO UPDATE SET deleted_at = NULL, sync_seq = nextval('global_sync_seq')`,
            [auth.userId, sourceId, nodeId],
          );
        }
      }
    }

    let pollResult: Record<string, unknown> | undefined;
    if (parsed.data.poll_now) {
      const outcome = await pollSourceById(pool, sourceId, httpClient);
      pollResult = {
        source_id: outcome.sourceId,
        status: outcome.status,
        inserted_count: outcome.insertedCount,
        updated_count: outcome.updatedCount,
        filtered_shorts_count: outcome.filteredShortsCount,
        filtered_rules_count: outcome.filteredRulesCount,
        next_poll_interval_sec: outcome.nextPollIntervalSec,
        ...(outcome.errorMessage ? { error_message: outcome.errorMessage } : {}),
      };
    }

    const source = await fetchSourceById(pool, auth.userId, sourceId);
    return c.json({ source, ...(pollResult ? { poll: pollResult } : {}) }, statusCode);
  });

  routes.patch("/sources/:sourceId", requireScope("sync:rw"), async (c) => {
    const auth = c.get("auth");
    const sourceIdParsed = UuidParamSchema.safeParse(c.req.param("sourceId"));
    if (!sourceIdParsed.success) {
      return c.json({ code: "VALIDATION_ERROR", message: "Invalid sourceId UUID" }, 400);
    }

    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json({ code: "INVALID_JSON", message: "Request body must be valid JSON" }, 400);
    }

    const parsed = UpdateSourceRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        { code: "VALIDATION_ERROR", message: parsed.error.issues[0]?.message ?? "Invalid request" },
        400,
      );
    }

    const updated = await pool.query<{ id: string }>(
      `UPDATE sources
          SET title = COALESCE($3, title),
              poll_interval_sec = COALESCE($4, poll_interval_sec),
              exclude_shorts = COALESCE($5, exclude_shorts),
              sync_seq = nextval('global_sync_seq'),
              updated_at = NOW()
        WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL
        RETURNING id`,
      [
        sourceIdParsed.data,
        auth.userId,
        parsed.data.title ?? null,
        parsed.data.poll_interval_sec ?? null,
        parsed.data.exclude_shorts ?? null,
      ],
    );

    if (!updated.rows[0]) {
      return c.json({ code: "NOT_FOUND", message: "Source not found" }, 404);
    }

    const source = await fetchSourceById(pool, auth.userId, sourceIdParsed.data);
    return c.json(source);
  });

  routes.delete("/sources/:sourceId", requireScope("sync:rw"), async (c) => {
    const auth = c.get("auth");
    const sourceIdParsed = UuidParamSchema.safeParse(c.req.param("sourceId"));
    if (!sourceIdParsed.success) {
      return c.json({ code: "VALIDATION_ERROR", message: "Invalid sourceId UUID" }, 400);
    }

    const res = await pool.query<{ id: string }>(
      `UPDATE sources
          SET deleted_at = NOW(),
              sync_seq = nextval('global_sync_seq'),
              updated_at = NOW()
        WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL
        RETURNING id`,
      [sourceIdParsed.data, auth.userId],
    );

    if (!res.rows[0]) {
      return c.json({ code: "NOT_FOUND", message: "Source not found" }, 404);
    }

    // Also soft-delete active source_nodes tombstones for sync consistency
    await pool.query(
      `UPDATE source_nodes
          SET deleted_at = NOW(), sync_seq = nextval('global_sync_seq')
        WHERE user_id = $1 AND source_id = $2 AND deleted_at IS NULL`,
      [auth.userId, sourceIdParsed.data],
    );

    return c.body(null, 204);
  });

  routes.post("/sources/:sourceId/refresh", requireScope("ingest:write"), async (c) => {
    const auth = c.get("auth");
    const sourceIdParsed = UuidParamSchema.safeParse(c.req.param("sourceId"));
    if (!sourceIdParsed.success) {
      return c.json({ code: "VALIDATION_ERROR", message: "Invalid sourceId UUID" }, 400);
    }

    const owns = await pool.query<{ id: string }>(
      "SELECT id FROM sources WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL LIMIT 1",
      [sourceIdParsed.data, auth.userId],
    );
    if (!owns.rows[0]) {
      return c.json({ code: "NOT_FOUND", message: "Source not found" }, 404);
    }

    const outcome = await pollSourceById(pool, sourceIdParsed.data, httpClient);
    return c.json({
      source_id: outcome.sourceId,
      status: outcome.status,
      inserted_count: outcome.insertedCount,
      updated_count: outcome.updatedCount,
      filtered_shorts_count: outcome.filteredShortsCount,
      filtered_rules_count: outcome.filteredRulesCount,
      next_poll_interval_sec: outcome.nextPollIntervalSec,
      ...(outcome.errorMessage ? { error_message: outcome.errorMessage } : {}),
    });
  });

  return routes;
}
