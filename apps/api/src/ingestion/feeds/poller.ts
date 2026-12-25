import type { Pool } from "pg";
import { type EvaluableFilterRule, evaluateFilterRules } from "../../graph/filter-rules.ts";
import { MAX_FEED_BYTES, MAX_HTML_BYTES, type SsrfHttpClient } from "../../http/ssrf-client.ts";
import { type ParsedFeedItem, parseFeedDocument } from "../../parser/feed-parser.ts";
import { extractSyntheticFeedFromHtml } from "../discovery/discover.ts";

export const MIN_POLL_INTERVAL_SEC = 300; // 5 minutes (high-frequency news)
export const MEDIUM_HIGH_POLL_INTERVAL_SEC = 600; // 10 minutes
export const MEDIUM_POLL_INTERVAL_SEC = 900; // 15 minutes
export const DEFAULT_POLL_INTERVAL_SEC = 1800; // 30 minutes
export const SLOW_POLL_INTERVAL_SEC = 3600; // 60 minutes
export const MAX_BACKOFF_INTERVAL_SEC = 86_400; // 24 hours

export interface SourceRow {
  id: string;
  user_id: string;
  kind: string;
  title: string;
  site_url: string | null;
  feed_url: string | null;
  etag: string | null;
  last_modified: string | null;
  poll_interval_sec: number;
  consecutive_failures: number;
  exclude_shorts: boolean;
  poll_strategy: "feed" | "synthetic_html";
}

export interface PollSourceResult {
  sourceId: string;
  status: "updated" | "not_modified" | "skipped" | "error";
  insertedCount: number;
  updatedCount: number;
  filteredShortsCount: number;
  filteredRulesCount: number;
  nextPollIntervalSec: number;
  errorMessage?: string;
}

export function computeAdaptivePollIntervalSec(
  publishedDates: Date[],
  now: Date = new Date(),
): number {
  if (publishedDates.length === 0) {
    return DEFAULT_POLL_INTERVAL_SEC;
  }

  const windowMs = 24 * 60 * 60 * 1000;
  const recent24h = publishedDates.filter((d) => now.getTime() - d.getTime() <= windowMs).length;
  if (recent24h >= 6) {
    return MIN_POLL_INTERVAL_SEC; // 5 min
  }
  if (recent24h >= 2) {
    return MEDIUM_HIGH_POLL_INTERVAL_SEC; // 10 min
  }
  if (recent24h >= 1) {
    return MEDIUM_POLL_INTERVAL_SEC; // 15 min
  }

  const weekMs = 7 * windowMs;
  const recent7d = publishedDates.filter((d) => now.getTime() - d.getTime() <= weekMs).length;
  if (recent7d >= 2) {
    return DEFAULT_POLL_INTERVAL_SEC; // 30 min
  }

  return SLOW_POLL_INTERVAL_SEC; // 60 min
}

export function computeBackoffIntervalSec(
  consecutiveFailures: number,
  baseIntervalSec: number = DEFAULT_POLL_INTERVAL_SEC,
): number {
  const safeBase = Math.max(MIN_POLL_INTERVAL_SEC, baseIntervalSec);
  const exponent = Math.min(Math.max(0, consecutiveFailures - 1), 6);
  return Math.min(MAX_BACKOFF_INTERVAL_SEC, safeBase * 2 ** exponent);
}

async function upsertParsedItem(
  pool: Pool,
  source: SourceRow,
  item: ParsedFeedItem,
): Promise<{ entryId: string; inserted: boolean }> {
  const metadataJson = JSON.stringify(item.metadata);

  // Deduplicate cleanly on (source_id, guid) when GUID exists, else (source_id, dedupe_hash).
  // Never reset user_entry_states on conflict.
  const existing = item.guid
    ? await pool.query<{ id: string }>(
        `SELECT id FROM entries
          WHERE source_id = $1 AND (guid = $2 OR dedupe_hash = $3)
          LIMIT 1`,
        [source.id, item.guid, item.dedupeHash],
      )
    : await pool.query<{ id: string }>(
        `SELECT id FROM entries
          WHERE source_id = $1 AND dedupe_hash = $2
          LIMIT 1`,
        [source.id, item.dedupeHash],
      );

  const existingRow = existing.rows[0];
  if (existingRow) {
    await pool.query(
      `UPDATE entries
          SET guid = COALESCE(entries.guid, $2),
              canonical_url = COALESCE($3, entries.canonical_url),
              title = $4,
              author = COALESCE($5, entries.author),
              summary = COALESCE($6, entries.summary),
              content_html = COALESCE($7, entries.content_html),
              content_text = COALESCE($8, entries.content_text),
              media_type = $9,
              enclosure_url = COALESCE($10, entries.enclosure_url),
              enclosure_mime = COALESCE($11, entries.enclosure_mime),
              duration_sec = COALESCE($12, entries.duration_sec),
              is_short = $13,
              cluster_key = COALESCE($14, entries.cluster_key),
              metadata = entries.metadata || $15::jsonb,
              updated_at = NOW()
        WHERE id = $1`,
      [
        existingRow.id,
        item.guid,
        item.canonicalUrl,
        item.title,
        item.author,
        item.summary,
        item.contentHtml,
        item.contentText,
        item.mediaType,
        item.enclosureUrl,
        item.enclosureMime,
        item.durationSec,
        item.isShort,
        item.clusterKey,
        metadataJson,
      ],
    );

    // Ensure user_entry_states row exists without ever modifying existing unseen/unread flags
    await pool.query(
      `INSERT INTO user_entry_states (user_id, entry_id, unseen, unread)
       VALUES ($1, $2, TRUE, TRUE)
       ON CONFLICT (user_id, entry_id) DO NOTHING`,
      [source.user_id, existingRow.id],
    );

    return { entryId: existingRow.id, inserted: false };
  }

  const inserted = await pool.query<{ id: string }>(
    `INSERT INTO entries (
       user_id, source_id, guid, dedupe_hash, canonical_url, title, author,
       summary, content_html, content_text, media_type, enclosure_url,
       enclosure_mime, duration_sec, is_short, cluster_key, metadata, published_at
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17::jsonb, $18)
     RETURNING id`,
    [
      source.user_id,
      source.id,
      item.guid,
      item.dedupeHash,
      item.canonicalUrl,
      item.title,
      item.author,
      item.summary,
      item.contentHtml,
      item.contentText,
      item.mediaType,
      item.enclosureUrl,
      item.enclosureMime,
      item.durationSec,
      item.isShort,
      item.clusterKey,
      metadataJson,
      item.publishedAt.toISOString(),
    ],
  );

  const entryId = inserted.rows[0]?.id;
  if (!entryId) {
    throw new Error("Failed to insert entry row.");
  }

  await pool.query(
    `INSERT INTO user_entry_states (user_id, entry_id, unseen, unread)
     VALUES ($1, $2, TRUE, TRUE)
     ON CONFLICT (user_id, entry_id) DO NOTHING`,
    [source.user_id, entryId],
  );

  return { entryId, inserted: true };
}

export async function pollSourceById(
  pool: Pool,
  sourceId: string,
  httpClient: SsrfHttpClient,
  options: { now?: Date } = {},
): Promise<PollSourceResult> {
  const now = options.now ?? new Date();
  const sourceRes = await pool.query<SourceRow>(
    `SELECT id, user_id, kind, title, site_url, feed_url, etag, last_modified,
            poll_interval_sec, consecutive_failures, exclude_shorts,
            COALESCE(poll_strategy, 'feed') AS poll_strategy
       FROM sources
      WHERE id = $1 AND deleted_at IS NULL
      LIMIT 1`,
    [sourceId],
  );

  const source = sourceRes.rows[0];
  if (!source || !source.feed_url) {
    return {
      sourceId,
      status: "skipped",
      insertedCount: 0,
      updatedCount: 0,
      filteredShortsCount: 0,
      filteredRulesCount: 0,
      nextPollIntervalSec: DEFAULT_POLL_INTERVAL_SEC,
    };
  }

  try {
    const isSynthetic = source.poll_strategy === "synthetic_html";
    const response = await httpClient.fetch(source.feed_url, {
      etag: source.etag,
      lastModified: source.last_modified,
      maxBytes: isSynthetic ? MAX_HTML_BYTES : MAX_FEED_BYTES,
      ...(isSynthetic ? { accept: "text/html, application/xhtml+xml;q=0.9, */*;q=0.5" } : {}),
    });

    if (response.notModified) {
      const nextInterval = Math.max(MIN_POLL_INTERVAL_SEC, source.poll_interval_sec);
      await pool.query(
        `UPDATE sources
            SET etag = COALESCE($2, etag),
                last_modified = COALESCE($3, last_modified),
                last_polled_at = $4::timestamptz,
                next_poll_at = $4::timestamptz + make_interval(secs => $5::int),
                consecutive_failures = 0,
                last_error = NULL,
                updated_at = NOW()
          WHERE id = $1`,
        [source.id, response.etag, response.lastModified, now.toISOString(), nextInterval],
      );
      return {
        sourceId: source.id,
        status: "not_modified",
        insertedCount: 0,
        updatedCount: 0,
        filteredShortsCount: 0,
        filteredRulesCount: 0,
        nextPollIntervalSec: nextInterval,
      };
    }

    if (response.status < 200 || response.status >= 300) {
      throw new Error(`Feed returned HTTP ${response.status}`);
    }

    const parsed = isSynthetic
      ? extractSyntheticFeedFromHtml(response.body.toString("utf8"), response.finalUrl, { now })
      : parseFeedDocument(response.body, response.finalUrl, { now });

    // Load active global + per-source keyword/URL allowlist & blocklist rules (FR-202)
    const rulesRes = await pool.query<EvaluableFilterRule>(
      `SELECT id, source_id, rule_type, match_field, pattern, is_regex
         FROM filter_rules
        WHERE user_id = $1
          AND deleted_at IS NULL
          AND (source_id IS NULL OR source_id = $2)`,
      [source.user_id, source.id],
    );
    const activeRules = rulesRes.rows;

    let insertedCount = 0;
    let updatedCount = 0;
    let filteredShortsCount = 0;
    let filteredRulesCount = 0;

    for (const item of parsed.items) {
      if (source.exclude_shorts && item.isShort) {
        filteredShortsCount += 1;
        continue;
      }

      let itemToSave = item;
      if (activeRules.length > 0) {
        const evalResult = evaluateFilterRules(
          {
            title: item.title,
            summary: item.summary,
            contentText: item.contentText,
            canonicalUrl: item.canonicalUrl,
            author: item.author,
          },
          activeRules,
        );
        if (evalResult.blocked) {
          filteredRulesCount += 1;
          continue;
        }
        if (evalResult.matchedAllowRules.length > 0) {
          itemToSave = {
            ...item,
            metadata: {
              ...item.metadata,
              matched_allow_rules: evalResult.matchedAllowRules,
            },
          };
        }
      }

      const outcome = await upsertParsedItem(pool, source, itemToSave);
      if (outcome.inserted) {
        insertedCount += 1;
      } else {
        updatedCount += 1;
      }
    }

    const adaptiveInterval = computeAdaptivePollIntervalSec(
      parsed.items.map((item) => item.publishedAt),
      now,
    );

    const nextKind = isSynthetic ? "manual_url" : parsed.kind;
    const nextTitle =
      source.title === source.feed_url && parsed.title ? parsed.title : source.title;
    const nextSiteUrl = source.site_url ?? parsed.siteUrl;

    await pool.query(
      `UPDATE sources
          SET kind = $2,
              title = $3,
              site_url = $4,
              etag = $5,
              last_modified = $6,
              poll_interval_sec = $7::int,
              last_polled_at = $8::timestamptz,
              next_poll_at = $8::timestamptz + make_interval(secs => $7::int),
              consecutive_failures = 0,
              last_error = NULL,
              sync_seq = nextval('global_sync_seq'),
              updated_at = NOW()
        WHERE id = $1`,
      [
        source.id,
        nextKind,
        nextTitle,
        nextSiteUrl,
        response.etag,
        response.lastModified,
        adaptiveInterval,
        now.toISOString(),
      ],
    );

    return {
      sourceId: source.id,
      status: "updated",
      insertedCount,
      updatedCount,
      filteredShortsCount,
      filteredRulesCount,
      nextPollIntervalSec: adaptiveInterval,
    };
  } catch (err) {
    const errorMessage = err instanceof Error ? err.message : String(err);
    const failures = source.consecutive_failures + 1;
    const backoffSec = computeBackoffIntervalSec(failures, source.poll_interval_sec);

    await pool.query(
      `UPDATE sources
          SET consecutive_failures = $2,
              last_error = $3,
              last_polled_at = $4::timestamptz,
              next_poll_at = $4::timestamptz + make_interval(secs => $5::int),
              updated_at = NOW()
        WHERE id = $1`,
      [source.id, failures, errorMessage.slice(0, 1000), now.toISOString(), backoffSec],
    );

    return {
      sourceId: source.id,
      status: "error",
      insertedCount: 0,
      updatedCount: 0,
      filteredShortsCount: 0,
      filteredRulesCount: 0,
      nextPollIntervalSec: backoffSec,
      errorMessage,
    };
  }
}

export async function pollDueSources(
  pool: Pool,
  httpClient: SsrfHttpClient,
  options: { limit?: number; now?: Date } = {},
): Promise<PollSourceResult[]> {
  const limit = options.limit ?? 25;
  const now = options.now ?? new Date();
  const due = await pool.query<{ id: string }>(
    `SELECT id
       FROM sources
      WHERE deleted_at IS NULL
        AND feed_url IS NOT NULL
        AND next_poll_at <= $1
      ORDER BY next_poll_at ASC
      LIMIT $2`,
    [now.toISOString(), limit],
  );

  const results: PollSourceResult[] = [];
  for (const row of due.rows) {
    results.push(await pollSourceById(pool, row.id, httpClient, { now }));
  }
  return results;
}
