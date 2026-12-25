import { UpdateBadgePreferencesSchema } from "@reader/core";
import { Hono } from "hono";
import type { Pool } from "pg";
import { type AppEnv, requireScope } from "../auth/middleware.ts";

export function createBadgeRoutes(pool: Pool): Hono<AppEnv> {
  const routes = new Hono<AppEnv>();

  routes.get("/badges", requireScope("sync:rw"), async (c) => {
    const auth = c.get("auth");

    const [prefRes, totalsRes, bySourceRes, byNodeRes] = await Promise.all([
      pool.query<{ badge_mode: "unseen" | "unread" }>(
        "SELECT badge_mode FROM users WHERE id = $1 LIMIT 1",
        [auth.userId],
      ),
      pool.query<{ unseen_total: string; unread_total: string }>(
        `SELECT
            COUNT(*) FILTER (WHERE ues.unseen = TRUE)::text AS unseen_total,
            COUNT(*) FILTER (WHERE ues.unread = TRUE)::text AS unread_total
           FROM user_entry_states ues
           JOIN entries e ON e.id = ues.entry_id
           JOIN sources s ON s.id = e.source_id
          WHERE ues.user_id = $1
            AND s.deleted_at IS NULL`,
        [auth.userId],
      ),
      pool.query<{ source_id: string; unseen_count: string; unread_count: string }>(
        `SELECT e.source_id,
                COUNT(*) FILTER (WHERE ues.unseen = TRUE)::text AS unseen_count,
                COUNT(*) FILTER (WHERE ues.unread = TRUE)::text AS unread_count
           FROM user_entry_states ues
           JOIN entries e ON e.id = ues.entry_id
           JOIN sources s ON s.id = e.source_id
          WHERE ues.user_id = $1
            AND s.deleted_at IS NULL
            AND (ues.unseen = TRUE OR ues.unread = TRUE)
          GROUP BY e.source_id`,
        [auth.userId],
      ),
      pool.query<{ node_id: string; unseen_count: string; unread_count: string }>(
        `WITH node_entries AS (
           SELECT en.node_id, en.entry_id
             FROM entry_nodes en
             JOIN nodes n ON n.id = en.node_id AND n.deleted_at IS NULL
             JOIN entries e ON e.id = en.entry_id AND e.user_id = en.user_id
             JOIN sources s ON s.id = e.source_id AND s.deleted_at IS NULL
            WHERE en.user_id = $1 AND en.deleted_at IS NULL
           UNION
           SELECT sn.node_id, e.id AS entry_id
             FROM source_nodes sn
             JOIN nodes n ON n.id = sn.node_id AND n.deleted_at IS NULL
             JOIN sources s ON s.id = sn.source_id AND s.user_id = sn.user_id AND s.deleted_at IS NULL
             JOIN entries e ON e.source_id = s.id AND e.user_id = sn.user_id
            WHERE sn.user_id = $1 AND sn.deleted_at IS NULL
         )
         SELECT ne.node_id,
                COUNT(*) FILTER (WHERE ues.unseen = TRUE)::text AS unseen_count,
                COUNT(*) FILTER (WHERE ues.unread = TRUE)::text AS unread_count
           FROM node_entries ne
           JOIN user_entry_states ues ON ues.entry_id = ne.entry_id AND ues.user_id = $1
          WHERE ues.unseen = TRUE OR ues.unread = TRUE
          GROUP BY ne.node_id`,
        [auth.userId],
      ),
    ]);

    return c.json({
      badge_mode: prefRes.rows[0]?.badge_mode ?? "unseen",
      unseen_total: Number(totalsRes.rows[0]?.unseen_total ?? 0),
      unread_total: Number(totalsRes.rows[0]?.unread_total ?? 0),
      by_node: byNodeRes.rows.map((r) => ({
        node_id: r.node_id,
        unseen_count: Number(r.unseen_count),
        unread_count: Number(r.unread_count),
      })),
      by_source: bySourceRes.rows.map((r) => ({
        source_id: r.source_id,
        unseen_count: Number(r.unseen_count),
        unread_count: Number(r.unread_count),
      })),
    });
  });

  routes.patch("/badges/preferences", requireScope("sync:rw"), async (c) => {
    const auth = c.get("auth");
    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json({ code: "INVALID_JSON", message: "Request body must be valid JSON" }, 400);
    }

    const parsed = UpdateBadgePreferencesSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        { code: "VALIDATION_ERROR", message: parsed.error.issues[0]?.message ?? "Invalid request" },
        400,
      );
    }

    await pool.query("UPDATE users SET badge_mode = $2, updated_at = NOW() WHERE id = $1", [
      auth.userId,
      parsed.data.badge_mode,
    ]);

    return c.json({ badge_mode: parsed.data.badge_mode });
  });

  return routes;
}
