import { XMLParser } from "fast-xml-parser";
import type { Pool } from "pg";
import { MAX_FEED_BYTES, type SsrfHttpClient } from "../../http/ssrf-client.ts";
import { escapeXml } from "../../utils/zip.ts";
import { computeBackoffIntervalSec } from "./poller.ts";

export interface ParsedOpmlFeed {
  title: string;
  feedUrl: string;
  siteUrl: string | null;
  categories: string[];
}

export interface OpmlImportSummary {
  imported_count: number;
  existing_count: number;
  removed_count: number;
  categories_created: number;
  sources: Array<{ id: string; title: string; feed_url: string }>;
}

const opmlXmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  trimValues: true,
  parseTagValue: false,
  parseAttributeValue: false,
  processEntities: true,
  htmlEntities: true,
});

function asArray<T>(value: T | T[] | undefined | null): T[] {
  if (value === undefined || value === null) {
    return [];
  }
  return Array.isArray(value) ? value : [value];
}

function slugifyCategory(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return base || "category";
}

function normalizeHttpUrl(raw: string | undefined | null): string | null {
  if (!raw) {
    return null;
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

function walkOutlines(
  outlinesRaw: unknown,
  parentCategories: string[],
  out: ParsedOpmlFeed[],
): void {
  for (const node of asArray(outlinesRaw)) {
    if (!node || typeof node !== "object") {
      continue;
    }
    const outline = node as Record<string, unknown>;
    const xmlUrl = normalizeHttpUrl(
      typeof outline["@_xmlUrl"] === "string"
        ? outline["@_xmlUrl"]
        : typeof outline["@_xmlurl"] === "string"
          ? outline["@_xmlurl"]
          : undefined,
    );
    const htmlUrl = normalizeHttpUrl(
      typeof outline["@_htmlUrl"] === "string"
        ? outline["@_htmlUrl"]
        : typeof outline["@_htmlurl"] === "string"
          ? outline["@_htmlurl"]
          : undefined,
    );
    const label = String(outline["@_title"] ?? outline["@_text"] ?? "").trim();

    if (xmlUrl) {
      out.push({
        title: label || xmlUrl,
        feedUrl: xmlUrl,
        siteUrl: htmlUrl,
        categories: [...parentCategories],
      });
    }

    if (outline.outline) {
      const nextCategories =
        !xmlUrl && label ? [...parentCategories, label] : [...parentCategories];
      walkOutlines(outline.outline, nextCategories, out);
    }
  }
}

export function parseOpmlDocument(xml: string): { title: string | null; feeds: ParsedOpmlFeed[] } {
  const trimmed = xml.trim();
  if (!trimmed) {
    throw new Error("OPML document is empty.");
  }

  const parsed = opmlXmlParser.parse(trimmed) as Record<string, unknown>;
  const opml = parsed.opml as Record<string, unknown> | undefined;
  if (!opml || typeof opml !== "object") {
    throw new Error("Invalid OPML document: missing <opml> root element.");
  }

  const head = opml.head as Record<string, unknown> | undefined;
  const title = typeof head?.title === "string" && head.title.trim() ? head.title.trim() : null;

  const body = opml.body as Record<string, unknown> | undefined;
  const feeds: ParsedOpmlFeed[] = [];
  if (body && typeof body === "object") {
    walkOutlines(body.outline, [], feeds);
  }

  // Deduplicate feeds by feedUrl while merging categories
  const byUrl = new Map<string, ParsedOpmlFeed>();
  for (const feed of feeds) {
    const existing = byUrl.get(feed.feedUrl);
    if (existing) {
      const merged = new Set([...existing.categories, ...feed.categories]);
      existing.categories = Array.from(merged);
    } else {
      byUrl.set(feed.feedUrl, { ...feed, categories: Array.from(new Set(feed.categories)) });
    }
  }

  return { title, feeds: Array.from(byUrl.values()) };
}

export interface ExportableOpmlSource {
  id: string;
  title: string;
  feed_url: string | null;
  site_url: string | null;
  categories: string[];
}

export function buildGroupedOpmlDocument(
  sources: ExportableOpmlSource[],
  documentTitle = "Reader Subscriptions",
): string {
  const feedSources = sources.filter((source) => Boolean(source.feed_url));
  const grouped = new Map<string, ExportableOpmlSource[]>();
  const uncategorized: ExportableOpmlSource[] = [];

  for (const source of feedSources) {
    if (source.categories.length === 0) {
      uncategorized.push(source);
    } else {
      for (const category of source.categories) {
        const list = grouped.get(category) ?? [];
        list.push(source);
        grouped.set(category, list);
      }
    }
  }

  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<opml version="2.0">',
    "  <head>",
    `    <title>${escapeXml(documentTitle)}</title>`,
    `    <dateCreated>${new Date().toUTCString()}</dateCreated>`,
    "  </head>",
    "  <body>",
  ];

  const renderFeedOutline = (source: ExportableOpmlSource, indent: string) => {
    const title = escapeXml(source.title);
    const xmlUrl = escapeXml(source.feed_url ?? "");
    const htmlAttr = source.site_url ? ` htmlUrl="${escapeXml(source.site_url)}"` : "";
    return `${indent}<outline type="rss" text="${title}" title="${title}" xmlUrl="${xmlUrl}"${htmlAttr} />`;
  };

  for (const [category, list] of Array.from(grouped.entries()).sort(([a], [b]) =>
    a.localeCompare(b),
  )) {
    const escapedCat = escapeXml(category);
    lines.push(`    <outline text="${escapedCat}" title="${escapedCat}">`);
    for (const source of list) {
      lines.push(renderFeedOutline(source, "      "));
    }
    lines.push("    </outline>");
  }

  for (const source of uncategorized) {
    lines.push(renderFeedOutline(source, "    "));
  }

  lines.push("  </body>", "</opml>", "");
  return lines.join("\n");
}

function inferSourceKind(feedUrl: string): "rss" | "youtube" | "json_feed" {
  if (/youtube\.com\/feeds\/videos\.xml/i.test(feedUrl)) {
    return "youtube";
  }
  if (/\.json(\?|$)/i.test(feedUrl)) {
    return "json_feed";
  }
  return "rss";
}

export async function importOpmlForUser(
  pool: Pool,
  userId: string,
  xml: string,
  options: { opmlSubscriptionId?: string; reconcileRemovals?: boolean } = {},
): Promise<OpmlImportSummary> {
  const { feeds } = parseOpmlDocument(xml);

  let importedCount = 0;
  let existingCount = 0;
  let categoriesCreated = 0;
  const importedSources: Array<{ id: string; title: string; feed_url: string }> = [];
  const nodeCache = new Map<string, string>();
  const activeFeedUrls = new Set<string>();

  for (const feed of feeds) {
    activeFeedUrls.add(feed.feedUrl);

    const existing = await pool.query<{ id: string; title: string; feed_url: string }>(
      `SELECT id, title, feed_url
         FROM sources
        WHERE user_id = $1 AND feed_url = $2 AND deleted_at IS NULL
        LIMIT 1`,
      [userId, feed.feedUrl],
    );

    let sourceId: string;
    let sourceTitle: string;

    if (existing.rows[0]) {
      sourceId = existing.rows[0].id;
      sourceTitle = existing.rows[0].title;
      existingCount += 1;
      if (options.opmlSubscriptionId) {
        await pool.query(
          `UPDATE sources
              SET opml_subscription_id = COALESCE(opml_subscription_id, $2),
                  updated_at = NOW()
            WHERE id = $1`,
          [sourceId, options.opmlSubscriptionId],
        );
      }
    } else {
      const inserted = await pool.query<{ id: string; title: string; feed_url: string }>(
        `INSERT INTO sources (user_id, kind, title, site_url, feed_url, opml_subscription_id)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id, title, feed_url`,
        [
          userId,
          inferSourceKind(feed.feedUrl),
          feed.title,
          feed.siteUrl,
          feed.feedUrl,
          options.opmlSubscriptionId ?? null,
        ],
      );
      const created = inserted.rows[0];
      if (!created) {
        throw new Error(`Failed to insert OPML source ${feed.feedUrl}`);
      }
      sourceId = created.id;
      sourceTitle = created.title;
      importedCount += 1;
    }

    importedSources.push({ id: sourceId, title: sourceTitle, feed_url: feed.feedUrl });

    for (const category of feed.categories) {
      const slug = slugifyCategory(category);
      let nodeId = nodeCache.get(slug);
      if (!nodeId) {
        const existingNode = await pool.query<{ id: string }>(
          `SELECT id FROM nodes
            WHERE user_id = $1 AND slug = $2 AND deleted_at IS NULL
            LIMIT 1`,
          [userId, slug],
        );
        if (existingNode.rows[0]) {
          nodeId = existingNode.rows[0].id;
        } else {
          const insertedNode = await pool.query<{ id: string }>(
            `INSERT INTO nodes (user_id, name, slug, kind)
             VALUES ($1, $2, $3, 'folder')
             RETURNING id`,
            [userId, category, slug],
          );
          nodeId = insertedNode.rows[0]?.id;
          categoriesCreated += 1;
        }
        if (nodeId) {
          nodeCache.set(slug, nodeId);
        }
      }

      if (nodeId) {
        await pool.query(
          `INSERT INTO source_nodes (user_id, source_id, node_id)
           VALUES ($1, $2, $3)
           ON CONFLICT (user_id, source_id, node_id)
           DO UPDATE SET deleted_at = NULL, sync_seq = nextval('global_sync_seq')`,
          [userId, sourceId, nodeId],
        );
      }
    }
  }

  let removedCount = 0;
  if (options.opmlSubscriptionId && options.reconcileRemovals) {
    const owned = await pool.query<{ id: string; feed_url: string | null }>(
      `SELECT id, feed_url
         FROM sources
        WHERE user_id = $1
          AND opml_subscription_id = $2
          AND deleted_at IS NULL`,
      [userId, options.opmlSubscriptionId],
    );

    for (const row of owned.rows) {
      if (row.feed_url && !activeFeedUrls.has(row.feed_url)) {
        await pool.query(
          `UPDATE sources
              SET deleted_at = NOW(),
                  sync_seq = nextval('global_sync_seq'),
                  updated_at = NOW()
            WHERE id = $1`,
          [row.id],
        );
        removedCount += 1;
      }
    }
  }

  return {
    imported_count: importedCount,
    existing_count: existingCount,
    removed_count: removedCount,
    categories_created: categoriesCreated,
    sources: importedSources,
  };
}

export async function exportOpmlForUser(pool: Pool, userId: string): Promise<string> {
  const result = await pool.query<{
    id: string;
    title: string;
    feed_url: string | null;
    site_url: string | null;
    categories: string[] | null;
  }>(
    `SELECT s.id,
            s.title,
            s.feed_url,
            s.site_url,
            COALESCE(
              array_agg(n.name ORDER BY n.name) FILTER (WHERE n.id IS NOT NULL),
              ARRAY[]::text[]
            ) AS categories
       FROM sources s
       LEFT JOIN source_nodes sn
         ON sn.source_id = s.id AND sn.user_id = s.user_id AND sn.deleted_at IS NULL
       LEFT JOIN nodes n
         ON n.id = sn.node_id AND n.deleted_at IS NULL
      WHERE s.user_id = $1
        AND s.deleted_at IS NULL
        AND s.feed_url IS NOT NULL
      GROUP BY s.id
      ORDER BY s.title ASC`,
    [userId],
  );

  return buildGroupedOpmlDocument(
    result.rows.map((row) => ({
      id: row.id,
      title: row.title,
      feed_url: row.feed_url,
      site_url: row.site_url,
      categories: row.categories ?? [],
    })),
  );
}

export interface LiveOpmlSyncResult {
  subscriptionId: string;
  status: "updated" | "not_modified" | "skipped" | "error";
  summary?: OpmlImportSummary;
  errorMessage?: string;
}

export async function syncLiveOpmlSubscription(
  pool: Pool,
  subscriptionId: string,
  httpClient: SsrfHttpClient,
  options: { now?: Date } = {},
): Promise<LiveOpmlSyncResult> {
  const now = options.now ?? new Date();
  const subRes = await pool.query<{
    id: string;
    user_id: string;
    opml_url: string;
    title: string | null;
    etag: string | null;
    last_modified: string | null;
    poll_interval_sec: number;
    consecutive_failures: number;
  }>(
    `SELECT id, user_id, opml_url, title, etag, last_modified,
            poll_interval_sec, consecutive_failures
       FROM opml_subscriptions
      WHERE id = $1 AND deleted_at IS NULL
      LIMIT 1`,
    [subscriptionId],
  );

  const sub = subRes.rows[0];
  if (!sub) {
    return { subscriptionId, status: "skipped" };
  }

  try {
    const response = await httpClient.fetch(sub.opml_url, {
      etag: sub.etag,
      lastModified: sub.last_modified,
      maxBytes: MAX_FEED_BYTES,
      accept: "text/x-opml, application/xml, text/xml;q=0.9, */*;q=0.5",
    });

    if (response.notModified) {
      await pool.query(
        `UPDATE opml_subscriptions
            SET etag = COALESCE($2, etag),
                last_modified = COALESCE($3, last_modified),
                last_synced_at = $4::timestamptz,
                next_sync_at = $4::timestamptz + make_interval(secs => $5::int),
                consecutive_failures = 0,
                last_error = NULL
          WHERE id = $1`,
        [sub.id, response.etag, response.lastModified, now.toISOString(), sub.poll_interval_sec],
      );
      return { subscriptionId: sub.id, status: "not_modified" };
    }

    if (response.status < 200 || response.status >= 300) {
      throw new Error(`OPML endpoint returned HTTP ${response.status}`);
    }

    const xml = response.body.toString("utf8");
    const parsed = parseOpmlDocument(xml);
    const summary = await importOpmlForUser(pool, sub.user_id, xml, {
      opmlSubscriptionId: sub.id,
      reconcileRemovals: true,
    });

    await pool.query(
      `UPDATE opml_subscriptions
          SET title = COALESCE($2, title),
              etag = $3,
              last_modified = $4,
              last_synced_at = $5::timestamptz,
              next_sync_at = $5::timestamptz + make_interval(secs => $6::int),
              consecutive_failures = 0,
              last_error = NULL
        WHERE id = $1`,
      [
        sub.id,
        parsed.title,
        response.etag,
        response.lastModified,
        now.toISOString(),
        sub.poll_interval_sec,
      ],
    );

    return { subscriptionId: sub.id, status: "updated", summary };
  } catch (err) {
    const errorMessage = err instanceof Error ? err.message : String(err);
    const failures = sub.consecutive_failures + 1;
    const backoffSec = computeBackoffIntervalSec(failures, sub.poll_interval_sec);

    await pool.query(
      `UPDATE opml_subscriptions
          SET consecutive_failures = $2,
              last_error = $3,
              next_sync_at = $4::timestamptz + make_interval(secs => $5::int)
        WHERE id = $1`,
      [sub.id, failures, errorMessage.slice(0, 1000), now.toISOString(), backoffSec],
    );

    return { subscriptionId: sub.id, status: "error", errorMessage };
  }
}

export async function syncDueOpmlSubscriptions(
  pool: Pool,
  httpClient: SsrfHttpClient,
  options: { limit?: number; now?: Date } = {},
): Promise<LiveOpmlSyncResult[]> {
  const limit = options.limit ?? 10;
  const now = options.now ?? new Date();
  const due = await pool.query<{ id: string }>(
    `SELECT id
       FROM opml_subscriptions
      WHERE deleted_at IS NULL
        AND next_sync_at <= $1
      ORDER BY next_sync_at ASC
      LIMIT $2`,
    [now.toISOString(), limit],
  );

  const results: LiveOpmlSyncResult[] = [];
  for (const row of due.rows) {
    results.push(await syncLiveOpmlSubscription(pool, row.id, httpClient, { now }));
  }
  return results;
}
