import {
  AttachNodeRequestSchema,
  CreateNodeRequestSchema,
  UpdateNodeRequestSchema,
} from "@reader/core";
import { Hono } from "hono";
import type { Pool } from "pg";
import { z } from "zod";
import { type AppEnv, requireScope } from "../auth/middleware.ts";

const UuidParamSchema = z.string().uuid();

interface NodeQueryRow {
  id: string;
  name: string;
  slug: string;
  kind: "tag" | "folder" | "smart_view";
  color: string | null;
  icon: string | null;
  parent_node_ids: string[] | null;
  unseen_count: string | number;
  unread_count: string | number;
  source_count: string | number;
  entry_count: string | number;
  sync_seq: string | number;
}

function slugifyNodeName(name: string): string {
  const base = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return base || "tag";
}

function serializeNode(row: NodeQueryRow) {
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    kind: row.kind,
    color: row.color,
    icon: row.icon,
    parent_node_ids: row.parent_node_ids ?? [],
    unseen_count: Number(row.unseen_count ?? 0),
    unread_count: Number(row.unread_count ?? 0),
    source_count: Number(row.source_count ?? 0),
    entry_count: Number(row.entry_count ?? 0),
    sync_seq: Number(row.sync_seq ?? 0),
  };
}

const NODES_LIST_SQL = `
  WITH active_nodes AS (
    SELECT id, name, slug, kind, color, icon, sync_seq
      FROM nodes
     WHERE user_id = $1 AND deleted_at IS NULL
  ),
  parents AS (
    SELECT ne.child_node_id AS node_id,
           array_agg(ne.parent_node_id ORDER BY ne.created_at ASC) AS parent_node_ids
      FROM node_edges ne
      JOIN active_nodes p ON p.id = ne.parent_node_id
     WHERE ne.user_id = $1 AND ne.deleted_at IS NULL
     GROUP BY ne.child_node_id
  ),
  node_entries AS (
    SELECT en.node_id, en.entry_id
      FROM entry_nodes en
      JOIN entries e ON e.id = en.entry_id AND e.user_id = en.user_id
      JOIN sources s ON s.id = e.source_id AND s.deleted_at IS NULL
     WHERE en.user_id = $1 AND en.deleted_at IS NULL
    UNION
    SELECT sn.node_id, e.id AS entry_id
      FROM source_nodes sn
      JOIN sources s ON s.id = sn.source_id AND s.user_id = sn.user_id AND s.deleted_at IS NULL
      JOIN entries e ON e.source_id = s.id AND e.user_id = sn.user_id
     WHERE sn.user_id = $1 AND sn.deleted_at IS NULL
  ),
  entry_counts AS (
    SELECT ne.node_id,
           COUNT(DISTINCT ne.entry_id) AS entry_count,
           COUNT(DISTINCT ne.entry_id) FILTER (WHERE COALESCE(ues.unseen, TRUE) = TRUE) AS unseen_count,
           COUNT(DISTINCT ne.entry_id) FILTER (WHERE COALESCE(ues.unread, TRUE) = TRUE) AS unread_count
      FROM node_entries ne
      LEFT JOIN user_entry_states ues ON ues.entry_id = ne.entry_id AND ues.user_id = $1
     GROUP BY ne.node_id
  ),
  source_counts AS (
    SELECT sn.node_id, COUNT(DISTINCT sn.source_id) AS source_count
      FROM source_nodes sn
      JOIN sources s ON s.id = sn.source_id AND s.deleted_at IS NULL
     WHERE sn.user_id = $1 AND sn.deleted_at IS NULL
     GROUP BY sn.node_id
  )
  SELECT n.id,
         n.name,
         n.slug,
         n.kind,
         n.color,
         n.icon,
         COALESCE(p.parent_node_ids, ARRAY[]::uuid[]) AS parent_node_ids,
         COALESCE(ec.unseen_count, 0) AS unseen_count,
         COALESCE(ec.unread_count, 0) AS unread_count,
         COALESCE(sc.source_count, 0) AS source_count,
         COALESCE(ec.entry_count, 0) AS entry_count,
         n.sync_seq
    FROM active_nodes n
    LEFT JOIN parents p ON p.node_id = n.id
    LEFT JOIN entry_counts ec ON ec.node_id = n.id
    LEFT JOIN source_counts sc ON sc.node_id = n.id
`;

async function fetchNodeById(pool: Pool, userId: string, nodeId: string) {
  const res = await pool.query<NodeQueryRow>(`${NODES_LIST_SQL} WHERE n.id = $2 LIMIT 1`, [
    userId,
    nodeId,
  ]);
  return res.rows[0] ? serializeNode(res.rows[0]) : null;
}

async function listActiveSourceNodeIds(
  pool: Pool,
  userId: string,
  sourceId: string,
): Promise<string[]> {
  const res = await pool.query<{ node_id: string }>(
    `SELECT sn.node_id
       FROM source_nodes sn
       JOIN nodes n ON n.id = sn.node_id AND n.deleted_at IS NULL
      WHERE sn.user_id = $1 AND sn.source_id = $2 AND sn.deleted_at IS NULL
      ORDER BY n.name ASC`,
    [userId, sourceId],
  );
  return res.rows.map((r) => r.node_id);
}

async function listActiveEntryNodeIds(
  pool: Pool,
  userId: string,
  entryId: string,
): Promise<string[]> {
  const res = await pool.query<{ node_id: string }>(
    `SELECT DISTINCT node_id FROM (
       SELECT en.node_id
         FROM entry_nodes en
         JOIN nodes n ON n.id = en.node_id AND n.deleted_at IS NULL
        WHERE en.user_id = $1 AND en.entry_id = $2 AND en.deleted_at IS NULL
       UNION
       SELECT sn.node_id
         FROM entries e
         JOIN source_nodes sn ON sn.source_id = e.source_id AND sn.user_id = e.user_id AND sn.deleted_at IS NULL
         JOIN nodes n ON n.id = sn.node_id AND n.deleted_at IS NULL
        WHERE e.user_id = $1 AND e.id = $2
     ) combined
     ORDER BY node_id ASC`,
    [userId, entryId],
  );
  return res.rows.map((r) => r.node_id);
}

async function syncParentEdges(
  pool: Pool,
  userId: string,
  childNodeId: string,
  parentNodeIds: readonly string[],
): Promise<void> {
  const filteredParents = Array.from(new Set(parentNodeIds)).filter((id) => id !== childNodeId);

  // Soft-delete parents no longer in list
  await pool.query(
    `UPDATE node_edges
        SET deleted_at = NOW(),
            sync_seq = nextval('global_sync_seq')
      WHERE user_id = $1
        AND child_node_id = $2
        AND deleted_at IS NULL
        AND NOT (parent_node_id = ANY($3::uuid[]))`,
    [userId, childNodeId, filteredParents],
  );

  // Upsert / revive requested parent edges owned by this user
  for (const parentId of filteredParents) {
    const ownsParent = await pool.query<{ id: string }>(
      "SELECT id FROM nodes WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL LIMIT 1",
      [parentId, userId],
    );
    if (!ownsParent.rows[0]) {
      continue;
    }
    await pool.query(
      `INSERT INTO node_edges (user_id, parent_node_id, child_node_id)
       VALUES ($1, $2, $3)
       ON CONFLICT (user_id, parent_node_id, child_node_id)
       DO UPDATE SET deleted_at = NULL, sync_seq = nextval('global_sync_seq')`,
      [userId, parentId, childNodeId],
    );
  }
}

export function createNodeRoutes(pool: Pool): Hono<AppEnv> {
  const routes = new Hono<AppEnv>();

  routes.get("/nodes", requireScope("sync:rw"), async (c) => {
    const auth = c.get("auth");
    const res = await pool.query<NodeQueryRow>(
      `${NODES_LIST_SQL} ORDER BY n.kind ASC, n.name ASC`,
      [auth.userId],
    );
    return c.json({ nodes: res.rows.map(serializeNode) });
  });

  routes.post("/nodes", requireScope("sync:rw"), async (c) => {
    const auth = c.get("auth");
    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json({ code: "INVALID_JSON", message: "Request body must be valid JSON" }, 400);
    }

    const parsed = CreateNodeRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        { code: "VALIDATION_ERROR", message: parsed.error.issues[0]?.message ?? "Invalid request" },
        400,
      );
    }

    const slug = slugifyNodeName(parsed.data.name);
    const existing = await pool.query<{ id: string }>(
      "SELECT id FROM nodes WHERE user_id = $1 AND slug = $2 AND deleted_at IS NULL LIMIT 1",
      [auth.userId, slug],
    );
    if (existing.rows[0]) {
      return c.json(
        { code: "DUPLICATE_NODE", message: "A tag or folder with that name already exists" },
        409,
      );
    }

    const inserted = await pool.query<{ id: string }>(
      `INSERT INTO nodes (user_id, name, slug, kind, color, icon)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id`,
      [
        auth.userId,
        parsed.data.name,
        slug,
        parsed.data.kind,
        parsed.data.color ?? null,
        parsed.data.icon ?? null,
      ],
    );
    const nodeId = inserted.rows[0]?.id;
    if (!nodeId) {
      return c.json({ code: "INTERNAL_ERROR", message: "Failed to create node" }, 500);
    }

    if (parsed.data.parent_node_ids && parsed.data.parent_node_ids.length > 0) {
      await syncParentEdges(pool, auth.userId, nodeId, parsed.data.parent_node_ids);
    }

    const node = await fetchNodeById(pool, auth.userId, nodeId);
    return c.json(node, 201);
  });

  routes.patch("/nodes/:nodeId", requireScope("sync:rw"), async (c) => {
    const auth = c.get("auth");
    const nodeIdParsed = UuidParamSchema.safeParse(c.req.param("nodeId"));
    if (!nodeIdParsed.success) {
      return c.json({ code: "VALIDATION_ERROR", message: "Invalid nodeId UUID" }, 400);
    }

    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json({ code: "INVALID_JSON", message: "Request body must be valid JSON" }, 400);
    }

    const parsed = UpdateNodeRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        { code: "VALIDATION_ERROR", message: parsed.error.issues[0]?.message ?? "Invalid request" },
        400,
      );
    }

    const current = await pool.query<{ id: string; slug: string }>(
      "SELECT id, slug FROM nodes WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL LIMIT 1",
      [nodeIdParsed.data, auth.userId],
    );
    if (!current.rows[0]) {
      return c.json({ code: "NOT_FOUND", message: "Node not found" }, 404);
    }

    const nextSlug = parsed.data.name ? slugifyNodeName(parsed.data.name) : null;
    if (nextSlug && nextSlug !== current.rows[0].slug) {
      const collision = await pool.query<{ id: string }>(
        `SELECT id FROM nodes
          WHERE user_id = $1 AND slug = $2 AND id <> $3 AND deleted_at IS NULL
          LIMIT 1`,
        [auth.userId, nextSlug, nodeIdParsed.data],
      );
      if (collision.rows[0]) {
        return c.json(
          { code: "DUPLICATE_NODE", message: "Another tag or folder already uses that name" },
          409,
        );
      }
    }

    await pool.query(
      `UPDATE nodes
          SET name = COALESCE($3, name),
              slug = COALESCE($4, slug),
              kind = COALESCE($5, kind),
              color = CASE WHEN $6::boolean THEN $7 ELSE color END,
              icon = CASE WHEN $8::boolean THEN $9 ELSE icon END,
              sync_seq = nextval('global_sync_seq'),
              updated_at = NOW()
        WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL`,
      [
        nodeIdParsed.data,
        auth.userId,
        parsed.data.name ?? null,
        nextSlug,
        parsed.data.kind ?? null,
        parsed.data.color !== undefined,
        parsed.data.color ?? null,
        parsed.data.icon !== undefined,
        parsed.data.icon ?? null,
      ],
    );

    if (parsed.data.parent_node_ids !== undefined) {
      await syncParentEdges(pool, auth.userId, nodeIdParsed.data, parsed.data.parent_node_ids);
    }

    const node = await fetchNodeById(pool, auth.userId, nodeIdParsed.data);
    return c.json(node);
  });

  routes.delete("/nodes/:nodeId", requireScope("sync:rw"), async (c) => {
    const auth = c.get("auth");
    const nodeIdParsed = UuidParamSchema.safeParse(c.req.param("nodeId"));
    if (!nodeIdParsed.success) {
      return c.json({ code: "VALIDATION_ERROR", message: "Invalid nodeId UUID" }, 400);
    }

    // Soft-delete node & all graph edges with deleted_at tombstones for sync compatibility
    const deleted = await pool.query<{ id: string }>(
      `UPDATE nodes
          SET deleted_at = NOW(),
              sync_seq = nextval('global_sync_seq'),
              updated_at = NOW()
        WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL
        RETURNING id`,
      [nodeIdParsed.data, auth.userId],
    );

    if (!deleted.rows[0]) {
      return c.json({ code: "NOT_FOUND", message: "Node not found" }, 404);
    }

    await Promise.all([
      pool.query(
        `UPDATE node_edges
            SET deleted_at = NOW(), sync_seq = nextval('global_sync_seq')
          WHERE user_id = $1 AND (parent_node_id = $2 OR child_node_id = $2) AND deleted_at IS NULL`,
        [auth.userId, nodeIdParsed.data],
      ),
      pool.query(
        `UPDATE source_nodes
            SET deleted_at = NOW(), sync_seq = nextval('global_sync_seq')
          WHERE user_id = $1 AND node_id = $2 AND deleted_at IS NULL`,
        [auth.userId, nodeIdParsed.data],
      ),
      pool.query(
        `UPDATE entry_nodes
            SET deleted_at = NOW(), sync_seq = nextval('global_sync_seq')
          WHERE user_id = $1 AND node_id = $2 AND deleted_at IS NULL`,
        [auth.userId, nodeIdParsed.data],
      ),
    ]);

    return c.body(null, 204);
  });

  // Source <-> Node graph edges
  routes.post("/sources/:sourceId/nodes", requireScope("sync:rw"), async (c) => {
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

    const parsed = AttachNodeRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        { code: "VALIDATION_ERROR", message: parsed.error.issues[0]?.message ?? "Invalid request" },
        400,
      );
    }

    const [ownsSource, ownsNode] = await Promise.all([
      pool.query<{ id: string }>(
        "SELECT id FROM sources WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL LIMIT 1",
        [sourceIdParsed.data, auth.userId],
      ),
      pool.query<{ id: string }>(
        "SELECT id FROM nodes WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL LIMIT 1",
        [parsed.data.node_id, auth.userId],
      ),
    ]);

    if (!ownsSource.rows[0]) {
      return c.json({ code: "NOT_FOUND", message: "Source not found" }, 404);
    }
    if (!ownsNode.rows[0]) {
      return c.json({ code: "NOT_FOUND", message: "Node not found" }, 404);
    }

    await pool.query(
      `INSERT INTO source_nodes (user_id, source_id, node_id)
       VALUES ($1, $2, $3)
       ON CONFLICT (user_id, source_id, node_id)
       DO UPDATE SET deleted_at = NULL, sync_seq = nextval('global_sync_seq')`,
      [auth.userId, sourceIdParsed.data, parsed.data.node_id],
    );

    const nodeIds = await listActiveSourceNodeIds(pool, auth.userId, sourceIdParsed.data);
    return c.json({ source_id: sourceIdParsed.data, node_ids: nodeIds });
  });

  routes.delete("/sources/:sourceId/nodes/:nodeId", requireScope("sync:rw"), async (c) => {
    const auth = c.get("auth");
    const sourceIdParsed = UuidParamSchema.safeParse(c.req.param("sourceId"));
    const nodeIdParsed = UuidParamSchema.safeParse(c.req.param("nodeId"));
    if (!sourceIdParsed.success || !nodeIdParsed.success) {
      return c.json({ code: "VALIDATION_ERROR", message: "Invalid UUID parameter" }, 400);
    }

    await pool.query(
      `UPDATE source_nodes
          SET deleted_at = NOW(), sync_seq = nextval('global_sync_seq')
        WHERE user_id = $1 AND source_id = $2 AND node_id = $3 AND deleted_at IS NULL`,
      [auth.userId, sourceIdParsed.data, nodeIdParsed.data],
    );

    const nodeIds = await listActiveSourceNodeIds(pool, auth.userId, sourceIdParsed.data);
    return c.json({ source_id: sourceIdParsed.data, node_ids: nodeIds });
  });

  // Entry <-> Node graph edges (OR-Set tombstones)
  routes.post("/entries/:entryId/nodes", requireScope("sync:rw"), async (c) => {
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

    const parsed = AttachNodeRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        { code: "VALIDATION_ERROR", message: parsed.error.issues[0]?.message ?? "Invalid request" },
        400,
      );
    }

    const [ownsEntry, ownsNode] = await Promise.all([
      pool.query<{ id: string }>("SELECT id FROM entries WHERE id = $1 AND user_id = $2 LIMIT 1", [
        entryIdParsed.data,
        auth.userId,
      ]),
      pool.query<{ id: string }>(
        "SELECT id FROM nodes WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL LIMIT 1",
        [parsed.data.node_id, auth.userId],
      ),
    ]);

    if (!ownsEntry.rows[0]) {
      return c.json({ code: "NOT_FOUND", message: "Entry not found" }, 404);
    }
    if (!ownsNode.rows[0]) {
      return c.json({ code: "NOT_FOUND", message: "Node not found" }, 404);
    }

    await pool.query(
      `INSERT INTO entry_nodes (user_id, entry_id, node_id)
       VALUES ($1, $2, $3)
       ON CONFLICT (user_id, entry_id, node_id)
       DO UPDATE SET deleted_at = NULL, sync_seq = nextval('global_sync_seq')`,
      [auth.userId, entryIdParsed.data, parsed.data.node_id],
    );

    const nodeIds = await listActiveEntryNodeIds(pool, auth.userId, entryIdParsed.data);
    return c.json({ entry_id: entryIdParsed.data, node_ids: nodeIds });
  });

  routes.delete("/entries/:entryId/nodes/:nodeId", requireScope("sync:rw"), async (c) => {
    const auth = c.get("auth");
    const entryIdParsed = UuidParamSchema.safeParse(c.req.param("entryId"));
    const nodeIdParsed = UuidParamSchema.safeParse(c.req.param("nodeId"));
    if (!entryIdParsed.success || !nodeIdParsed.success) {
      return c.json({ code: "VALIDATION_ERROR", message: "Invalid UUID parameter" }, 400);
    }

    await pool.query(
      `UPDATE entry_nodes
          SET deleted_at = NOW(), sync_seq = nextval('global_sync_seq')
        WHERE user_id = $1 AND entry_id = $2 AND node_id = $3 AND deleted_at IS NULL`,
      [auth.userId, entryIdParsed.data, nodeIdParsed.data],
    );

    const nodeIds = await listActiveEntryNodeIds(pool, auth.userId, entryIdParsed.data);
    return c.json({ entry_id: entryIdParsed.data, node_ids: nodeIds });
  });

  return routes;
}
