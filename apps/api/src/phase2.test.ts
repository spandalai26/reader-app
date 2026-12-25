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

describe("Phase 2 API: Graph Taxonomy, Discovery, Rules, Search, Ratings, Annotations & Themes", () => {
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

  async function createIsolatedUserWithToken(scopes: string[] = ["admin"]) {
    const userId = randomUUID();
    createdUserIds.push(userId);
    await pool.query("INSERT INTO users (id, email, display_name) VALUES ($1, $2, $3)", [
      userId,
      `phase2-${userId}@example.test`,
      "Phase 2 Tester",
    ]);
    const token = generatePersonalAccessToken();
    await pool.query(
      `INSERT INTO personal_access_tokens (user_id, name, token_hash, scopes)
       VALUES ($1, 'Phase 2 Token', $2, $3)`,
      [userId, hashToken(token), scopes],
    );
    return { userId, token, headers: { Authorization: `Bearer ${token}` } };
  }

  it("preserves multi-topic graph edges across favorite/read_later, soft-deletes tombstones, and filters chronologically", async () => {
    const rssXml = readFileSync(resolve(FIXTURES_DIR, "feeds/rss-sample.xml"), "utf8");
    const resolver: DnsResolver = async () => [{ address: "93.184.216.34", family: 4 }];
    const transport: HttpTransport = async (req) => {
      if (req.url.toString() === "https://example.com/rss.xml") {
        return {
          status: 200,
          headers: { "content-type": "application/rss+xml" },
          body: Buffer.from(rssXml, "utf8"),
        };
      }
      return { status: 404, headers: {}, body: Buffer.alloc(0) };
    };

    const httpClient = createSsrfHttpClient({ resolver, transport });
    const app = createApp({ pool, authMode: "multi_user", httpClient });
    const { userId, headers } = await createIsolatedUserWithToken();

    // 1. Create multi-parent graph nodes (Engineering folder + Systems & Sync tags)
    const folderRes = await app.request("/api/v1/nodes", {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Engineering", kind: "folder", color: "#0284c7" }),
    });
    assert.equal(folderRes.status, 201);
    const folder = (await folderRes.json()) as { id: string; slug: string };
    assert.equal(folder.slug, "engineering");

    const tag1Res = await app.request("/api/v1/nodes", {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Distributed Systems",
        kind: "tag",
        parent_node_ids: [folder.id],
      }),
    });
    assert.equal(tag1Res.status, 201);
    const tag1 = (await tag1Res.json()) as { id: string; parent_node_ids: string[] };
    assert.deepEqual(tag1.parent_node_ids, [folder.id]);

    const tag2Res = await app.request("/api/v1/nodes", {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ name: "PostgreSQL", kind: "tag" }),
    });
    assert.equal(tag2Res.status, 201);
    const tag2 = (await tag2Res.json()) as { id: string };

    // 2. Subscribe feed with source-level folder edge
    const subRes = await app.request("/api/v1/sources", {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        feed_url: "https://example.com/rss.xml",
        node_ids: [folder.id],
      }),
    });
    assert.equal(subRes.status, 201);
    const subBody = (await subRes.json()) as {
      source: { id: string; node_ids: string[] };
    };
    assert.deepEqual(subBody.source.node_ids, [folder.id]);

    // 3. List entries -> both inherit folder.id from source_nodes
    const entriesRes = await app.request("/api/v1/entries", { headers });
    const entriesData = (await entriesRes.json()) as {
      entries: Array<{ id: string; node_ids: string[]; favorite: boolean; read_later: boolean }>;
    };
    assert.equal(entriesData.entries.length, 2);
    const targetEntry = entriesData.entries[0];
    assert.ok(targetEntry);
    assert.ok(targetEntry.node_ids.includes(folder.id));

    // Attach two additional direct entry tags
    await app.request(`/api/v1/entries/${targetEntry.id}/nodes`, {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ node_id: tag1.id }),
    });
    const attach2 = await app.request(`/api/v1/entries/${targetEntry.id}/nodes`, {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ node_id: tag2.id }),
    });
    assert.equal(attach2.status, 200);
    const attach2Body = (await attach2.json()) as { node_ids: string[] };
    assert.equal(attach2Body.node_ids.length, 3);

    // 4. Mark favorite=true and read_later=true -> MUST retain ALL 3 graph node edges (FR-201)
    const favRes = await app.request(`/api/v1/entries/${targetEntry.id}/state`, {
      method: "PATCH",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ favorite: true, read_later: true, rating: 5 }),
    });
    assert.equal(favRes.status, 200);
    const favState = (await favRes.json()) as {
      favorite: boolean;
      read_later: boolean;
      rating: number | null;
    };
    assert.equal(favState.favorite, true);
    assert.equal(favState.read_later, true);
    assert.equal(favState.rating, 5);

    // Query virtual views: favorites, read_later, min_rating=4, and node_id
    const favList = (await (
      await app.request("/api/v1/entries?favorite=true", { headers })
    ).json()) as { entries: Array<{ id: string; node_ids: string[]; rating: number }> };
    assert.equal(favList.entries.length, 1);
    assert.equal(favList.entries[0]?.id, targetEntry.id);
    assert.equal(favList.entries[0]?.rating, 5);
    assert.ok(favList.entries[0]?.node_ids.includes(folder.id));
    assert.ok(favList.entries[0]?.node_ids.includes(tag1.id));
    assert.ok(favList.entries[0]?.node_ids.includes(tag2.id));

    const rlList = (await (
      await app.request("/api/v1/entries?read_later=true", { headers })
    ).json()) as { entries: Array<{ id: string }> };
    assert.equal(rlList.entries.length, 1);

    const byTagList = (await (
      await app.request(`/api/v1/entries?node_id=${tag2.id}`, { headers })
    ).json()) as { entries: Array<{ id: string }> };
    assert.equal(byTagList.entries.length, 1);
    assert.equal(byTagList.entries[0]?.id, targetEntry.id);

    // Badges by_node accurately counts both source_nodes and entry_nodes
    const badges = (await (await app.request("/api/v1/badges", { headers })).json()) as {
      by_node: Array<{ node_id: string; unseen_count: number; unread_count: number }>;
    };
    const folderBadge = badges.by_node.find((b) => b.node_id === folder.id);
    assert.equal(folderBadge?.unseen_count, 2);
    const tag2Badge = badges.by_node.find((b) => b.node_id === tag2.id);
    assert.equal(tag2Badge?.unseen_count, 1);

    // 5. Detach tag2 and delete tag1 -> verify soft-delete deleted_at tombstones in DB
    const detachRes = await app.request(`/api/v1/entries/${targetEntry.id}/nodes/${tag2.id}`, {
      method: "DELETE",
      headers,
    });
    assert.equal(detachRes.status, 200);
    const edgeRow = await pool.query<{ deleted_at: Date | null }>(
      "SELECT deleted_at FROM entry_nodes WHERE user_id = $1 AND entry_id = $2 AND node_id = $3",
      [userId, targetEntry.id, tag2.id],
    );
    assert.ok(edgeRow.rows[0]?.deleted_at instanceof Date);

    const delNodeRes = await app.request(`/api/v1/nodes/${tag1.id}`, {
      method: "DELETE",
      headers,
    });
    assert.equal(delNodeRes.status, 204);
    const deletedNodeRow = await pool.query<{ deleted_at: Date | null }>(
      "SELECT deleted_at FROM nodes WHERE id = $1",
      [tag1.id],
    );
    assert.ok(deletedNodeRow.rows[0]?.deleted_at instanceof Date);
  });

  it("evaluates allowlist/blocklist filter rules during ingestion and supports full-text search across titles, bodies, URLs, tags, and notes", async () => {
    const rssXml = readFileSync(resolve(FIXTURES_DIR, "feeds/rss-sample.xml"), "utf8");
    const resolver: DnsResolver = async () => [{ address: "93.184.216.34", family: 4 }];
    const transport: HttpTransport = async () => ({
      status: 200,
      headers: { "content-type": "application/rss+xml" },
      body: Buffer.from(rssXml, "utf8"),
    });

    const httpClient = createSsrfHttpClient({ resolver, transport });
    const app = createApp({ pool, authMode: "multi_user", httpClient });
    const { headers } = await createIsolatedUserWithToken();

    // 1. Add block rule for "Missing GUID" (blocks second RSS entry) + allow rule for "Offline-First"
    const blockRuleRes = await app.request("/api/v1/filter-rules", {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        rule_type: "block",
        match_field: "title",
        pattern: "Missing GUID",
        is_regex: false,
      }),
    });
    assert.equal(blockRuleRes.status, 201);

    const allowRuleRes = await app.request("/api/v1/filter-rules", {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        rule_type: "allow",
        match_field: "title_and_summary",
        pattern: "Offline-First",
        is_regex: false,
      }),
    });
    assert.equal(allowRuleRes.status, 201);

    // Reject unsafe ReDoS regex
    const badRegexRes = await app.request("/api/v1/filter-rules", {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        rule_type: "block",
        pattern: "(a+)+$",
        is_regex: true,
      }),
    });
    assert.equal(badRegexRes.status, 400);

    // 2. Poll RSS feed -> 1 entry inserted (with matched_allow_rules), 1 filtered out
    const subRes = await app.request("/api/v1/sources", {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ feed_url: "https://example.com/rss.xml" }),
    });
    assert.equal(subRes.status, 201);
    const subData = (await subRes.json()) as {
      poll: { inserted_count: number; filtered_rules_count: number };
    };
    assert.equal(subData.poll.inserted_count, 1);
    assert.equal(subData.poll.filtered_rules_count, 1);

    const listData = (await (await app.request("/api/v1/entries", { headers })).json()) as {
      entries: Array<{ id: string; matched_allow_rules?: string[] }>;
    };
    assert.equal(listData.entries.length, 1);
    const entryId = listData.entries[0]?.id;
    assert.ok(entryId);
    assert.deepEqual(listData.entries[0]?.matched_allow_rules, ["Offline-First"]);

    // 3. Attach tag "SyncArchitecture" and private annotation with unique phrase "quorum-delta-notes"
    const node = (await (
      await app.request("/api/v1/nodes", {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ name: "SyncArchitecture", kind: "tag" }),
      })
    ).json()) as { id: string };

    await app.request(`/api/v1/entries/${entryId}/nodes`, {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ node_id: node.id }),
    });

    const annCreateRes = await app.request(`/api/v1/entries/${entryId}/annotations`, {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        quote_text: "cursor pagination",
        note_markdown: "Remember quorum-delta-notes for mobile sync.",
      }),
    });
    assert.equal(annCreateRes.status, 201);
    const ann = (await annCreateRes.json()) as { id: string; version: number };
    assert.equal(ann.version, 1);

    // Update annotation normally -> version 2
    const annPatch1 = await app.request(`/api/v1/annotations/${ann.id}`, {
      method: "PATCH",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        note_markdown: "Remember quorum-delta-notes and tombstone retention.",
        base_version: 1,
      }),
    });
    assert.equal(annPatch1.status, 200);
    const annV2 = (await annPatch1.json()) as { version: number; note_markdown: string };
    assert.equal(annV2.version, 2);

    // Stale concurrent update (base_version=1 < 2) preserves BOTH edits non-destructively
    const annConflict = await app.request(`/api/v1/annotations/${ann.id}`, {
      method: "PATCH",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        note_markdown: "Offline iOS thought about delta batch size.",
        base_version: 1,
      }),
    });
    assert.equal(annConflict.status, 200);
    const annV3 = (await annConflict.json()) as { version: number; note_markdown: string };
    assert.equal(annV3.version, 3);
    assert.ok(annV3.note_markdown.includes("quorum-delta-notes"));
    assert.ok(annV3.note_markdown.includes("Offline iOS thought"));

    // 4. Full-text search across title, body, URL, tag, and personal note (FR-203)
    for (const term of [
      "Offline-First", // title
      "monotonic cursors", // body text
      "example.com/posts/offline-sync", // URL
      "SyncArchitecture", // graph tag name
      "quorum-delta-notes", // private annotation note
    ]) {
      const searchRes = await app.request(`/api/v1/entries?q=${encodeURIComponent(term)}`, {
        headers,
      });
      assert.equal(searchRes.status, 200);
      const searchData = (await searchRes.json()) as { entries: Array<{ id: string }> };
      assert.equal(searchData.entries.length, 1, `Expected 1 search hit for "${term}"`);
      assert.equal(searchData.entries[0]?.id, entryId);
    }

    // Soft-delete annotation -> searching by note term no longer matches
    const delAnnRes = await app.request(`/api/v1/annotations/${ann.id}`, {
      method: "DELETE",
      headers,
    });
    assert.equal(delAnnRes.status, 204);

    const postDelSearch = (await (
      await app.request("/api/v1/entries?q=quorum-delta-notes", { headers })
    ).json()) as { entries: unknown[] };
    assert.equal(postDelSearch.entries.length, 0);
  });

  it("discovers native & synthetic feeds, polls synthetic HTML idempotently, saves URLs via ingest:write token, and persists theme/CSS preferences", async () => {
    const articleHtml = readFileSync(resolve(FIXTURES_DIR, "html/article-sample.html"), "utf8");
    const noRssHtml = readFileSync(resolve(FIXTURES_DIR, "html/no-rss-blog.html"), "utf8");

    const resolver: DnsResolver = async () => [{ address: "93.184.216.34", family: 4 }];
    const transport: HttpTransport = async (req) => {
      const url = req.url.toString();
      if (url === "https://blog.example.com/article") {
        return {
          status: 200,
          headers: { "content-type": "text/html" },
          body: Buffer.from(articleHtml, "utf8"),
        };
      }
      if (url === "https://norss.example.com/") {
        return {
          status: 200,
          headers: { "content-type": "text/html" },
          body: Buffer.from(noRssHtml, "utf8"),
        };
      }
      return { status: 404, headers: {}, body: Buffer.alloc(0) };
    };

    const httpClient = createSsrfHttpClient({ resolver, transport });
    const app = createApp({ pool, authMode: "multi_user", httpClient });
    const { headers } = await createIsolatedUserWithToken(["admin"]);

    // 1. Discover native RSS from HTML + synthetic fallback for no-RSS blog
    const discoverNativeRes = await app.request("/api/v1/sources/discover", {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ url: "https://blog.example.com/article" }),
    });
    assert.equal(discoverNativeRes.status, 200);
    const nativeData = (await discoverNativeRes.json()) as {
      candidates: Array<{ feed_url: string; is_synthetic: boolean }>;
    };
    assert.equal(nativeData.candidates[0]?.feed_url, "https://blog.example.com/rss.xml");
    assert.equal(nativeData.candidates[0]?.is_synthetic, false);

    const discoverSynthRes = await app.request("/api/v1/sources/discover", {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ url: "https://norss.example.com/" }),
    });
    assert.equal(discoverSynthRes.status, 200);
    const synthData = (await discoverSynthRes.json()) as {
      candidates: Array<{ feed_url: string; poll_strategy: string; is_synthetic: boolean }>;
    };
    assert.equal(synthData.candidates[0]?.is_synthetic, true);
    assert.equal(synthData.candidates[0]?.poll_strategy, "synthetic_html");

    // 2. Subscribe to synthetic feed and verify idempotent re-polling
    const subSynthRes = await app.request("/api/v1/sources", {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        feed_url: "https://norss.example.com/",
        poll_strategy: "synthetic_html",
      }),
    });
    assert.equal(subSynthRes.status, 201);
    const subSynth = (await subSynthRes.json()) as {
      source: { id: string; poll_strategy: string };
      poll: { inserted_count: number };
    };
    assert.equal(subSynth.source.poll_strategy, "synthetic_html");
    assert.equal(subSynth.poll.inserted_count, 2);

    const repollSynth = (await (
      await app.request(`/api/v1/sources/${subSynth.source.id}/refresh`, {
        method: "POST",
        headers,
      })
    ).json()) as { inserted_count: number; updated_count: number };
    assert.equal(repollSynth.inserted_count, 0);
    assert.equal(repollSynth.updated_count, 2);

    // 3. Mint an ingest:write-only Bearer token (for Apple Shortcut / Bookmarklet) and save a URL
    const patRes = await app.request("/api/v1/auth/tokens", {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ name: "iOS Shortcut", scopes: ["ingest:write"] }),
    });
    assert.equal(patRes.status, 201);
    const pat = (await patRes.json()) as { token: string };
    const ingestHeaders = { Authorization: `Bearer ${pat.token}` };

    // Verify ingest:write-only token CANNOT read entries (403), but CAN save URLs (201)
    const deniedRead = await app.request("/api/v1/entries", { headers: ingestHeaders });
    assert.equal(deniedRead.status, 403);

    const saveRes = await app.request("/api/v1/entries/save-url", {
      method: "POST",
      headers: { ...ingestHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({
        url: "https://blog.example.com/article",
        read_later: true,
        note_markdown: "Saved via Shortcut",
      }),
    });
    assert.equal(saveRes.status, 201);
    const savedEntry = (await saveRes.json()) as {
      id: string;
      title: string;
      read_later: boolean;
      annotation_count: number;
    };
    assert.equal(savedEntry.title, "Sample Article With Alternate Feed");
    assert.equal(savedEntry.read_later, true);
    assert.equal(savedEntry.annotation_count, 1);

    // SSRF guard rejects loopback URL on save-url
    const ssrfSave = await app.request("/api/v1/entries/save-url", {
      method: "POST",
      headers: { ...ingestHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ url: "http://127.0.0.1:8080/secret" }),
    });
    assert.equal(ssrfSave.status, 400);

    // 4. Persist light/dark theme, layout, and custom CSS (stripping </style> injection)
    const prefUpdateRes = await app.request("/api/v1/preferences", {
      method: "PATCH",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        theme_mode: "dark",
        layout_mode: "magazine",
        custom_css: ":root { --accent: #10b981; }</style><script>alert(1)</script>",
      }),
    });
    assert.equal(prefUpdateRes.status, 200);
    const prefs = (await prefUpdateRes.json()) as {
      theme_mode: string;
      layout_mode: string;
      custom_css: string;
    };
    assert.equal(prefs.theme_mode, "dark");
    assert.equal(prefs.layout_mode, "magazine");
    assert.equal(prefs.custom_css.includes("</style"), false);
  });
});
