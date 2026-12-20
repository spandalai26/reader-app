import { Hono } from "hono";
import type { Pool } from "pg";
import { type AppEnv, requireScope } from "../auth/middleware.ts";
import { SESSION_COOKIE_NAME } from "../auth/tokens.ts";
import { type OpmlSource, buildOpmlDocument, createZipArchive } from "../utils/zip.ts";

interface AccountExportPayload {
  exported_at: string;
  version: string;
  user: Record<string, unknown> | null;
  sources: Array<Record<string, unknown> & OpmlSource>;
  entries: Array<Record<string, unknown>>;
  entry_states: Array<Record<string, unknown>>;
  nodes: Array<Record<string, unknown>>;
  node_edges: Array<Record<string, unknown>>;
  source_nodes: Array<Record<string, unknown>>;
  entry_nodes: Array<Record<string, unknown>>;
  filter_rules: Array<Record<string, unknown>>;
  annotations: Array<Record<string, unknown>>;
  opml_subscriptions: Array<Record<string, unknown>>;
  ingest_addresses: Array<Record<string, unknown>>;
}

async function buildAccountExport(pool: Pool, userId: string): Promise<AccountExportPayload> {
  const [
    userRes,
    sourcesRes,
    entriesRes,
    statesRes,
    nodesRes,
    nodeEdgesRes,
    sourceNodesRes,
    entryNodesRes,
    filterRulesRes,
    annotationsRes,
    opmlSubsRes,
    ingestAddrsRes,
  ] = await Promise.all([
    pool.query(
      `SELECT id, email, display_name, is_local_owner, created_at, updated_at
         FROM users
        WHERE id = $1 AND deleted_at IS NULL`,
      [userId],
    ),
    pool.query(
      `SELECT id, kind, title, site_url, feed_url, newsletter_sender_key,
              poll_interval_sec, exclude_shorts, sync_seq, created_at, updated_at, deleted_at
         FROM sources
        WHERE user_id = $1
        ORDER BY created_at ASC`,
      [userId],
    ),
    pool.query(
      `SELECT id, source_id, guid, dedupe_hash, canonical_url, title, author, summary,
              content_html, content_text, extracted_html, translated_html, translated_lang,
              media_type, enclosure_url, enclosure_mime, duration_sec, is_short,
              is_confirmation_email, metadata, published_at, fetched_at, updated_at
         FROM entries
        WHERE user_id = $1
        ORDER BY published_at DESC`,
      [userId],
    ),
    pool.query(
      `SELECT entry_id, unseen, unread, unread_updated_at, favorite, favorite_updated_at,
              read_later, read_later_updated_at, rating, rating_updated_at,
              playback_position_sec, playback_speed, completed, playback_updated_at,
              sync_seq, updated_at
         FROM user_entry_states
        WHERE user_id = $1`,
      [userId],
    ),
    pool.query(
      `SELECT id, name, slug, kind, color, icon, sync_seq, created_at, updated_at, deleted_at
         FROM nodes
        WHERE user_id = $1`,
      [userId],
    ),
    pool.query(
      `SELECT parent_node_id, child_node_id, sync_seq, created_at, deleted_at
         FROM node_edges
        WHERE user_id = $1`,
      [userId],
    ),
    pool.query(
      `SELECT source_id, node_id, sync_seq, created_at, deleted_at
         FROM source_nodes
        WHERE user_id = $1`,
      [userId],
    ),
    pool.query(
      `SELECT entry_id, node_id, sync_seq, created_at, deleted_at
         FROM entry_nodes
        WHERE user_id = $1`,
      [userId],
    ),
    pool.query(
      `SELECT id, source_id, rule_type, match_field, pattern, is_regex, created_at, deleted_at
         FROM filter_rules
        WHERE user_id = $1`,
      [userId],
    ),
    pool.query(
      `SELECT id, entry_id, quote_text, note_markdown, version, sync_seq,
              created_at, updated_at, deleted_at
         FROM annotations
        WHERE user_id = $1`,
      [userId],
    ),
    pool.query(
      `SELECT id, opml_url, last_synced_at, created_at, deleted_at
         FROM opml_subscriptions
        WHERE user_id = $1`,
      [userId],
    ),
    pool.query(
      `SELECT id, local_part, label, is_active, created_at, deleted_at
         FROM ingest_addresses
        WHERE user_id = $1`,
      [userId],
    ),
  ]);

  return {
    exported_at: new Date().toISOString(),
    version: "1.0",
    user: (userRes.rows[0] as Record<string, unknown> | undefined) ?? null,
    sources: sourcesRes.rows as Array<Record<string, unknown> & OpmlSource>,
    entries: entriesRes.rows as Array<Record<string, unknown>>,
    entry_states: statesRes.rows as Array<Record<string, unknown>>,
    nodes: nodesRes.rows as Array<Record<string, unknown>>,
    node_edges: nodeEdgesRes.rows as Array<Record<string, unknown>>,
    source_nodes: sourceNodesRes.rows as Array<Record<string, unknown>>,
    entry_nodes: entryNodesRes.rows as Array<Record<string, unknown>>,
    filter_rules: filterRulesRes.rows as Array<Record<string, unknown>>,
    annotations: annotationsRes.rows as Array<Record<string, unknown>>,
    opml_subscriptions: opmlSubsRes.rows as Array<Record<string, unknown>>,
    ingest_addresses: ingestAddrsRes.rows as Array<Record<string, unknown>>,
  };
}

export function createAccountRoutes(pool: Pool): Hono<AppEnv> {
  const routes = new Hono<AppEnv>();

  routes.get("/account/export", requireScope("sync:rw"), async (c) => {
    const auth = c.get("auth");
    const payload = await buildAccountExport(pool, auth.userId);
    c.header("Content-Disposition", 'attachment; filename="reader-account-export.json"');
    return c.json(payload);
  });

  routes.get("/export/archive.zip", requireScope("sync:rw"), async (c) => {
    const auth = c.get("auth");
    const payload = await buildAccountExport(pool, auth.userId);
    const activeSources = payload.sources.filter((s) => s.deleted_at === null);
    const opmlXml = buildOpmlDocument(activeSources);
    const archive = createZipArchive([
      { name: "account-export.json", content: `${JSON.stringify(payload, null, 2)}\n` },
      { name: "subscriptions.opml", content: opmlXml },
    ]);

    return new Response(new Uint8Array(archive), {
      status: 200,
      headers: {
        "Content-Type": "application/zip",
        "Content-Disposition": 'attachment; filename="reader-archive.zip"',
        "Content-Length": String(archive.byteLength),
      },
    });
  });

  routes.delete("/account", requireScope("admin"), async (c) => {
    const auth = c.get("auth");
    await pool.query("DELETE FROM users WHERE id = $1", [auth.userId]);
    c.header(
      "Set-Cookie",
      `${SESSION_COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Secure; Max-Age=0`,
    );
    return c.body(null, 204);
  });

  return routes;
}
