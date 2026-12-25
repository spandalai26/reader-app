import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { after, before, describe, it } from "node:test";
import type { Pool } from "pg";
import { createApp } from "./app.ts";
import { generatePersonalAccessToken, hashToken } from "./auth/tokens.ts";
import { createPool } from "./db.ts";
import { type DnsResolver, type HttpTransport, createSsrfHttpClient } from "./http/ssrf-client.ts";

const FIXTURES_DIR = resolve(import.meta.dirname, "../../../tests/fixtures");

describe("Phase 1 API: Feed Polling, Two-Stage Read State, Clustering & OPML Sync", () => {
  let pool: Pool;
  const createdUserIds: string[] = [];

  before(async () => {
    pool = createPool();
    await pool.query("SELECT 1");
  });

  after(async () => {
    if (createdUserIds.length > 0) {
      await pool.query("DELETE FROM users WHERE id = ANY($1::uuid[])", [createdUserIds]);
    }
    await pool.end();
  });

  async function createIsolatedUserWithToken() {
    const userId = randomUUID();
    createdUserIds.push(userId);
    await pool.query("INSERT INTO users (id, email, display_name) VALUES ($1, $2, $3)", [
      userId,
      `phase1-${userId}@example.test`,
      "Phase 1 Tester",
    ]);
    const token = generatePersonalAccessToken();
    await pool.query(
      `INSERT INTO personal_access_tokens (user_id, name, token_hash, scopes)
       VALUES ($1, 'Phase 1 Token', $2, ARRAY['admin'])`,
      [userId, hashToken(token)],
    );
    return { userId, headers: { Authorization: `Bearer ${token}` } };
  }

  it("polls RSS/JSON/YouTube fixtures idempotently, clusters duplicates, and enforces unseen vs unread", async () => {
    const rssXml = readFileSync(resolve(FIXTURES_DIR, "feeds/rss-sample.xml"), "utf8");
    const jsonFeed = readFileSync(resolve(FIXTURES_DIR, "feeds/jsonfeed-sample.json"), "utf8");
    const ytXml = readFileSync(resolve(FIXTURES_DIR, "feeds/youtube-sample.xml"), "utf8");

    let rssRequests = 0;
    const resolver: DnsResolver = async () => [{ address: "93.184.216.34", family: 4 }];
    const transport: HttpTransport = async (req) => {
      const url = req.url.toString();
      if (url === "https://example.com/rss.xml") {
        rssRequests += 1;
        if (req.headers["if-none-match"] === '"rss-v1"' && rssRequests === 2) {
          return { status: 304, headers: { etag: '"rss-v1"' }, body: Buffer.alloc(0) };
        }
        return {
          status: 200,
          headers: { "content-type": "application/rss+xml", etag: '"rss-v1"' },
          body: Buffer.from(rssXml, "utf8"),
        };
      }
      if (url === "https://json.example.com/feed.json") {
        return {
          status: 200,
          headers: { "content-type": "application/feed+json" },
          body: Buffer.from(jsonFeed, "utf8"),
        };
      }
      if (url === "https://www.youtube.com/feeds/videos.xml?channel_id=UC_x5XG1OV2P6uZZ5FSM9Ttw") {
        return {
          status: 200,
          headers: { "content-type": "application/atom+xml" },
          body: Buffer.from(ytXml, "utf8"),
        };
      }
      return { status: 404, headers: {}, body: Buffer.from("not found") };
    };

    const httpClient = createSsrfHttpClient({ resolver, transport });
    const app = createApp({ pool, authMode: "multi_user", httpClient });
    const { headers } = await createIsolatedUserWithToken();

    // 1. Subscribe & poll RSS feed
    const subRssRes = await app.request("/api/v1/sources", {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ feed_url: "https://example.com/rss.xml" }),
    });
    assert.equal(subRssRes.status, 201);
    const subRssBody = (await subRssRes.json()) as {
      source: { id: string; title: string; unseen_count: number; unread_count: number };
      poll: { status: string; inserted_count: number };
    };
    assert.equal(subRssBody.poll.status, "updated", JSON.stringify(subRssBody.poll));
    assert.equal(subRssBody.source.title, "Example RSS Blog");
    assert.equal(subRssBody.poll.inserted_count, 2);
    assert.equal(subRssBody.source.unseen_count, 2);
    assert.equal(subRssBody.source.unread_count, 2);

    // 2. Conditional refresh gets 304 Not Modified
    const refresh304Res = await app.request(`/api/v1/sources/${subRssBody.source.id}/refresh`, {
      method: "POST",
      headers,
    });
    assert.equal(refresh304Res.status, 200);
    const refresh304 = (await refresh304Res.json()) as { status: string; inserted_count: number };
    assert.equal(refresh304.status, "not_modified");
    assert.equal(refresh304.inserted_count, 0);

    // 3. List entries in strict published_at DESC order
    const entriesRes = await app.request("/api/v1/entries", { headers });
    assert.equal(entriesRes.status, 200);
    const entriesData = (await entriesRes.json()) as {
      entries: Array<{
        id: string;
        title: string;
        unseen: boolean;
        unread: boolean;
        published_at: string;
        duplicate_count: number;
      }>;
    };
    assert.equal(entriesData.entries.length, 2);
    assert.ok(entriesData.entries[0] && entriesData.entries[1]);
    assert.ok(
      Date.parse(entriesData.entries[0].published_at) >=
        Date.parse(entriesData.entries[1].published_at),
    );
    assert.equal(entriesData.entries[0].unseen, true);
    assert.equal(entriesData.entries[0].unread, true);

    const firstEntryId = entriesData.entries[0].id;
    const secondEntryId = entriesData.entries[1].id;

    // 4. Scroll-past mark-seen transitions unseen -> false ONLY (unread remains true)
    const markSeenRes = await app.request("/api/v1/entries/mark-seen", {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ entry_ids: [firstEntryId] }),
    });
    assert.equal(markSeenRes.status, 200);

    // Verify badges: unseen_total = 1, unread_total = 2, default badge_mode = unseen
    const badges1 = (await (await app.request("/api/v1/badges", { headers })).json()) as {
      badge_mode: string;
      unseen_total: number;
      unread_total: number;
    };
    assert.equal(badges1.badge_mode, "unseen");
    assert.equal(badges1.unseen_total, 1);
    assert.equal(badges1.unread_total, 2);

    // 5. Re-polling 200 OK RSS feed is 100% idempotent and NEVER resets unseen/unread
    const refresh200Res = await app.request(`/api/v1/sources/${subRssBody.source.id}/refresh`, {
      method: "POST",
      headers,
    });
    assert.equal(refresh200Res.status, 200);
    const refresh200 = (await refresh200Res.json()) as {
      status: string;
      inserted_count: number;
      updated_count: number;
    };
    assert.equal(refresh200.status, "updated");
    assert.equal(refresh200.inserted_count, 0);
    assert.equal(refresh200.updated_count, 2);

    const badgesAfterRepoll = (await (await app.request("/api/v1/badges", { headers })).json()) as {
      unseen_total: number;
      unread_total: number;
    };
    assert.equal(badgesAfterRepoll.unseen_total, 1);
    assert.equal(badgesAfterRepoll.unread_total, 2);

    // 6. Explicitly opening / marking second entry read sets BOTH unread=false and unseen=false
    const markReadRes = await app.request(`/api/v1/entries/${secondEntryId}/state`, {
      method: "PATCH",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ unread: false }),
    });
    assert.equal(markReadRes.status, 200);
    const markReadState = (await markReadRes.json()) as { unseen: boolean; unread: boolean };
    assert.equal(markReadState.unread, false);
    assert.equal(markReadState.unseen, false);

    // Hydrate body on demand and verify XSS was sanitized
    const bodyRes = await app.request(`/api/v1/entries/${secondEntryId}/body`, { headers });
    assert.equal(bodyRes.status, 200);
    const hydrated = (await bodyRes.json()) as { content_html: string | null };
    assert.equal(hydrated.content_html?.includes("<script"), false);

    // Switch badge preference to unread
    const prefRes = await app.request("/api/v1/badges/preferences", {
      method: "PATCH",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ badge_mode: "unread" }),
    });
    assert.equal(prefRes.status, 200);

    // 7. Subscribe JSON Feed (shares one story with RSS) and verify duplicate clustering
    const subJsonRes = await app.request("/api/v1/sources", {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ feed_url: "https://json.example.com/feed.json" }),
    });
    assert.equal(subJsonRes.status, 201);

    const uncollapsed = (await (await app.request("/api/v1/entries", { headers })).json()) as {
      entries: Array<{ title: string; duplicate_count: number }>;
    };
    const collapsed = (await (
      await app.request("/api/v1/entries?collapse_duplicates=true", { headers })
    ).json()) as {
      entries: Array<{ title: string; duplicate_count: number }>;
    };
    assert.equal(uncollapsed.entries.length, 4);
    assert.equal(collapsed.entries.length, 3);
    const clusteredStory = collapsed.entries.find(
      (e) => e.title === "Building Offline-First Sync Engines",
    );
    assert.equal(clusteredStory?.duplicate_count, 1);

    // 8. Subscribe YouTube feed with exclude_shorts=true -> filters out /shorts/
    const subYtRes = await app.request("/api/v1/sources", {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        feed_url: "https://www.youtube.com/feeds/videos.xml?channel_id=UC_x5XG1OV2P6uZZ5FSM9Ttw",
        exclude_shorts: true,
      }),
    });
    assert.equal(subYtRes.status, 201);
    const subYtBody = (await subYtRes.json()) as {
      poll: { inserted_count: number; filtered_shorts_count: number };
    };
    assert.equal(subYtBody.poll.inserted_count, 1);
    assert.equal(subYtBody.poll.filtered_shorts_count, 1);
  });

  it("imports/exports OPML cleanly and reconciles additions/removals for live OPML subscriptions", async () => {
    const initialOpml = readFileSync(resolve(FIXTURES_DIR, "opml/subscriptions.opml"), "utf8");
    const updatedOpml = `<?xml version="1.0" encoding="UTF-8"?>
<opml version="2.0">
  <head><title>Reader Live OPML v2</title></head>
  <body>
    <outline text="Engineering" title="Engineering">
      <outline type="rss" text="Example RSS Blog" title="Example RSS Blog" xmlUrl="https://example.com/rss.xml" htmlUrl="https://example.com/" />
      <outline type="rss" text="New Added Feed" title="New Added Feed" xmlUrl="https://example.com/new.xml" htmlUrl="https://example.com/new" />
    </outline>
  </body>
</opml>`;

    let liveVersion = 1;
    const resolver: DnsResolver = async () => [{ address: "93.184.216.34", family: 4 }];
    const transport: HttpTransport = async (req) => {
      if (req.url.toString() === "https://lists.example.com/feeds.opml") {
        return {
          status: 200,
          headers: {
            "content-type": "application/xml",
            etag: `"opml-v${liveVersion}"`,
          },
          body: Buffer.from(liveVersion === 1 ? initialOpml : updatedOpml, "utf8"),
        };
      }
      return { status: 404, headers: {}, body: Buffer.alloc(0) };
    };

    const httpClient = createSsrfHttpClient({ resolver, transport });
    const app = createApp({ pool, authMode: "multi_user", httpClient });
    const { headers } = await createIsolatedUserWithToken();

    // 1. Live OPML URL subscribe (syncs 3 initial feeds)
    const liveRes = await app.request("/api/v1/opml/subscriptions", {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ opml_url: "https://lists.example.com/feeds.opml" }),
    });
    assert.equal(liveRes.status, 201);
    const liveData = (await liveRes.json()) as {
      subscription: { id: string; title: string };
      sync: { status: string; summary: { imported_count: number } };
    };
    assert.equal(liveData.sync.status, "updated");
    assert.equal(liveData.sync.summary.imported_count, 3);

    // 2. Export OPML and verify all 3 feeds + categories are present
    const exportRes = await app.request("/api/v1/opml/export", { headers });
    assert.equal(exportRes.status, 200);
    const exportedXml = await exportRes.text();
    assert.ok(exportedXml.includes("https://example.com/rss.xml"));
    assert.ok(exportedXml.includes("https://example.com/podcast.xml"));
    assert.ok(exportedXml.includes('text="Engineering"'));

    // 3. Remote OPML updates: drops 2 feeds, adds 1 feed -> live sync reconciles cleanly
    liveVersion = 2;
    const resyncRes = await app.request(
      `/api/v1/opml/subscriptions/${liveData.subscription.id}/sync`,
      { method: "POST", headers },
    );
    assert.equal(resyncRes.status, 200);
    const resync = (await resyncRes.json()) as {
      status: string;
      summary: { imported_count: number; existing_count: number; removed_count: number };
    };
    assert.equal(resync.status, "updated");
    assert.equal(resync.summary.imported_count, 1);
    assert.equal(resync.summary.existing_count, 1);
    assert.equal(resync.summary.removed_count, 2);

    const sourcesAfter = (await (await app.request("/api/v1/sources", { headers })).json()) as {
      sources: Array<{ feed_url: string }>;
    };
    assert.deepEqual(sourcesAfter.sources.map((s) => s.feed_url).sort(), [
      "https://example.com/new.xml",
      "https://example.com/rss.xml",
    ]);

    // 4. Bulk OPML import endpoint is idempotent on re-import
    const bulkRes = await app.request("/api/v1/opml/import", {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/xml" },
      body: initialOpml,
    });
    assert.equal(bulkRes.status, 200);
    const bulkSummary = (await bulkRes.json()) as {
      imported_count: number;
      existing_count: number;
    };
    assert.equal(bulkSummary.imported_count, 2); // podcast + youtube re-added; rss already active
    assert.equal(bulkSummary.existing_count, 1);

    // 5. Rejects SSRF-unsafe URL protocols cleanly at source creation
    const badProtoRes = await app.request("/api/v1/sources", {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ feed_url: "file:///etc/passwd" }),
    });
    assert.equal(badProtoRes.status, 400);
  });
});
