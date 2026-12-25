import { CreateOpmlSubscriptionRequestSchema } from "@reader/core";
import { Hono } from "hono";
import type { Pool } from "pg";
import { z } from "zod";
import { type AppEnv, requireScope } from "../auth/middleware.ts";
import { SsrfError, type SsrfHttpClient, parseAndValidateUrl } from "../http/ssrf-client.ts";
import {
  exportOpmlForUser,
  importOpmlForUser,
  syncLiveOpmlSubscription,
} from "../ingestion/feeds/opml.ts";

const UuidParamSchema = z.string().uuid();

interface OpmlSubRow {
  id: string;
  opml_url: string;
  title: string | null;
  poll_interval_sec: number;
  last_synced_at: Date | null;
  consecutive_failures: number;
  last_error: string | null;
  created_at: Date;
}

function serializeSub(row: OpmlSubRow) {
  return {
    id: row.id,
    opml_url: row.opml_url,
    title: row.title,
    poll_interval_sec: Number(row.poll_interval_sec),
    last_synced_at: row.last_synced_at ? row.last_synced_at.toISOString() : null,
    consecutive_failures: Number(row.consecutive_failures),
    last_error: row.last_error,
    created_at: row.created_at.toISOString(),
  };
}

export function createOpmlRoutes(pool: Pool, httpClient: SsrfHttpClient): Hono<AppEnv> {
  const routes = new Hono<AppEnv>();

  routes.post("/opml/import", requireScope("ingest:write"), async (c) => {
    const auth = c.get("auth");
    const contentType = (c.req.header("content-type") ?? "").toLowerCase();
    let xml = "";

    if (contentType.includes("application/json")) {
      try {
        const body = (await c.req.json()) as { xml?: unknown };
        xml = typeof body.xml === "string" ? body.xml : "";
      } catch {
        return c.json({ code: "INVALID_JSON", message: "Request body must be valid JSON" }, 400);
      }
    } else {
      xml = await c.req.text();
    }

    if (!xml.trim()) {
      return c.json({ code: "VALIDATION_ERROR", message: "OPML XML body is required" }, 400);
    }

    try {
      const summary = await importOpmlForUser(pool, auth.userId, xml);
      return c.json(summary);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to parse OPML";
      return c.json({ code: "INVALID_OPML", message }, 400);
    }
  });

  routes.get("/opml/export", requireScope("sync:rw"), async (c) => {
    const auth = c.get("auth");
    const xml = await exportOpmlForUser(pool, auth.userId);
    return new Response(xml, {
      status: 200,
      headers: {
        "Content-Type": "application/xml; charset=utf-8",
        "Content-Disposition": 'attachment; filename="reader-subscriptions.opml"',
      },
    });
  });

  routes.get("/opml/subscriptions", requireScope("sync:rw"), async (c) => {
    const auth = c.get("auth");
    const res = await pool.query<OpmlSubRow>(
      `SELECT id, opml_url, title, poll_interval_sec, last_synced_at,
              consecutive_failures, last_error, created_at
         FROM opml_subscriptions
        WHERE user_id = $1 AND deleted_at IS NULL
        ORDER BY created_at DESC`,
      [auth.userId],
    );
    return c.json({ subscriptions: res.rows.map(serializeSub) });
  });

  routes.post("/opml/subscriptions", requireScope("ingest:write"), async (c) => {
    const auth = c.get("auth");
    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json({ code: "INVALID_JSON", message: "Request body must be valid JSON" }, 400);
    }

    const parsed = CreateOpmlSubscriptionRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        { code: "VALIDATION_ERROR", message: parsed.error.issues[0]?.message ?? "Invalid request" },
        400,
      );
    }

    let normalizedUrl: string;
    try {
      normalizedUrl = parseAndValidateUrl(parsed.data.opml_url).toString();
    } catch (err) {
      const message = err instanceof SsrfError ? err.message : "Invalid OPML URL";
      return c.json({ code: "INVALID_URL", message }, 400);
    }

    const existing = await pool.query<{ id: string }>(
      `SELECT id FROM opml_subscriptions
        WHERE user_id = $1 AND opml_url = $2 AND deleted_at IS NULL
        LIMIT 1`,
      [auth.userId, normalizedUrl],
    );

    let subId = existing.rows[0]?.id;
    let statusCode: 200 | 201 = 200;

    if (!subId) {
      const inserted = await pool.query<{ id: string }>(
        `INSERT INTO opml_subscriptions (user_id, opml_url, title)
         VALUES ($1, $2, $3)
         RETURNING id`,
        [auth.userId, normalizedUrl, parsed.data.title ?? null],
      );
      subId = inserted.rows[0]?.id;
      statusCode = 201;
    }

    if (!subId) {
      return c.json({ code: "INTERNAL_ERROR", message: "Failed to create OPML subscription" }, 500);
    }

    let syncResult: Record<string, unknown> | undefined;
    if (parsed.data.sync_now) {
      const outcome = await syncLiveOpmlSubscription(pool, subId, httpClient);
      syncResult = {
        subscription_id: outcome.subscriptionId,
        status: outcome.status,
        ...(outcome.summary ? { summary: outcome.summary } : {}),
        ...(outcome.errorMessage ? { error_message: outcome.errorMessage } : {}),
      };
    }

    const rowRes = await pool.query<OpmlSubRow>(
      `SELECT id, opml_url, title, poll_interval_sec, last_synced_at,
              consecutive_failures, last_error, created_at
         FROM opml_subscriptions
        WHERE id = $1
        LIMIT 1`,
      [subId],
    );

    return c.json(
      {
        subscription: rowRes.rows[0] ? serializeSub(rowRes.rows[0]) : null,
        ...(syncResult ? { sync: syncResult } : {}),
      },
      statusCode,
    );
  });

  routes.delete("/opml/subscriptions/:subscriptionId", requireScope("sync:rw"), async (c) => {
    const auth = c.get("auth");
    const subIdParsed = UuidParamSchema.safeParse(c.req.param("subscriptionId"));
    if (!subIdParsed.success) {
      return c.json({ code: "VALIDATION_ERROR", message: "Invalid subscriptionId UUID" }, 400);
    }

    const res = await pool.query<{ id: string }>(
      `UPDATE opml_subscriptions
          SET deleted_at = NOW()
        WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL
        RETURNING id`,
      [subIdParsed.data, auth.userId],
    );

    if (!res.rows[0]) {
      return c.json({ code: "NOT_FOUND", message: "OPML subscription not found" }, 404);
    }

    return c.body(null, 204);
  });

  routes.post(
    "/opml/subscriptions/:subscriptionId/sync",
    requireScope("ingest:write"),
    async (c) => {
      const auth = c.get("auth");
      const subIdParsed = UuidParamSchema.safeParse(c.req.param("subscriptionId"));
      if (!subIdParsed.success) {
        return c.json({ code: "VALIDATION_ERROR", message: "Invalid subscriptionId UUID" }, 400);
      }

      const owns = await pool.query<{ id: string }>(
        `SELECT id FROM opml_subscriptions
        WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL
        LIMIT 1`,
        [subIdParsed.data, auth.userId],
      );
      if (!owns.rows[0]) {
        return c.json({ code: "NOT_FOUND", message: "OPML subscription not found" }, 404);
      }

      const outcome = await syncLiveOpmlSubscription(pool, subIdParsed.data, httpClient);
      return c.json({
        subscription_id: outcome.subscriptionId,
        status: outcome.status,
        ...(outcome.summary ? { summary: outcome.summary } : {}),
        ...(outcome.errorMessage ? { error_message: outcome.errorMessage } : {}),
      });
    },
  );

  return routes;
}
