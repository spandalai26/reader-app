import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { inflateRawSync } from "node:zlib";
import type { Pool } from "pg";
import { createApp } from "./app.ts";
import { SESSION_COOKIE_NAME, generatePersonalAccessToken, hashToken } from "./auth/tokens.ts";
import { LOCAL_OWNER_ID, createPool } from "./db.ts";

function extractZipEntries(zipBuffer: Buffer): Map<string, string> {
  const files = new Map<string, string>();
  let offset = 0;

  while (offset + 30 <= zipBuffer.length) {
    const signature = zipBuffer.readUInt32LE(offset);
    if (signature !== 0x04034b50) {
      break;
    }

    const compressionMethod = zipBuffer.readUInt16LE(offset + 8);
    const compressedSize = zipBuffer.readUInt32LE(offset + 18);
    const nameLen = zipBuffer.readUInt16LE(offset + 26);
    const extraLen = zipBuffer.readUInt16LE(offset + 28);

    const nameStart = offset + 30;
    const dataStart = nameStart + nameLen + extraLen;
    const dataEnd = dataStart + compressedSize;

    const name = zipBuffer.subarray(nameStart, nameStart + nameLen).toString("utf8");
    const compressedData = zipBuffer.subarray(dataStart, dataEnd);
    const content =
      compressionMethod === 8
        ? inflateRawSync(compressedData).toString("utf8")
        : compressedData.toString("utf8");

    files.set(name, content);
    offset = dataEnd;
  }

  return files;
}

describe("Phase 0 API: Dual-Mode Auth, Export & Account Deletion", () => {
  let pool: Pool;
  const createdTokenIds: string[] = [];
  const createdUserIds: string[] = [];

  before(async () => {
    pool = createPool();
    await pool.query("SELECT 1");
  });

  after(async () => {
    if (createdTokenIds.length > 0) {
      await pool.query("DELETE FROM personal_access_tokens WHERE id = ANY($1::uuid[])", [
        createdTokenIds,
      ]);
    }
    if (createdUserIds.length > 0) {
      await pool.query("DELETE FROM users WHERE id = ANY($1::uuid[])", [createdUserIds]);
    }
    await pool.end();
  });

  it("responds ok on GET /health without auth", async () => {
    const app = createApp({ pool, authMode: "multi_user" });
    const res = await app.request("/health");
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { status: "ok" });
  });

  it("auto-authenticates seeded Local Owner in AUTH_MODE=local and issues SHA-256 hashed PATs", async () => {
    const localApp = createApp({ pool, authMode: "local" });

    const sessionRes = await localApp.request("/api/v1/auth/session");
    assert.equal(sessionRes.status, 200);
    assert.deepEqual(await sessionRes.json(), {
      user_id: LOCAL_OWNER_ID,
      display_name: "Local Owner",
      auth_mode: "local",
    });

    const tokenRes = await localApp.request("/api/v1/auth/tokens", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Phase 0 Test Token", scopes: ["ingest:write", "sync:rw"] }),
    });
    assert.equal(tokenRes.status, 201);
    const body = (await tokenRes.json()) as { id: string; token: string; scopes: string[] };
    createdTokenIds.push(body.id);

    assert.ok(body.token.startsWith("rdr_"));
    assert.deepEqual(body.scopes, ["ingest:write", "sync:rw"]);

    // Confirm raw token is never persisted — only its SHA-256 hash
    const dbRow = await pool.query<{ token_hash: string; last_used_at: Date | null }>(
      "SELECT token_hash, last_used_at FROM personal_access_tokens WHERE id = $1",
      [body.id],
    );
    assert.equal(dbRow.rows[0]?.token_hash, hashToken(body.token));
    assert.notEqual(dbRow.rows[0]?.token_hash, body.token);
    assert.equal(dbRow.rows[0]?.last_used_at, null);

    // Invalid Bearer token must fail with 401 even in AUTH_MODE=local
    const badBearerRes = await localApp.request("/api/v1/auth/session", {
      headers: { Authorization: "Bearer rdr_invalid_token_value" },
    });
    assert.equal(badBearerRes.status, 401);
  });

  it("enforces multi_user session cookies, Bearer token scopes, and revocation", async () => {
    const multiApp = createApp({ pool, authMode: "multi_user" });

    // Unauthenticated rejected in multi_user mode
    const unauthRes = await multiApp.request("/api/v1/auth/session");
    assert.equal(unauthRes.status, 401);

    // Create an isolated test user
    const userId = randomUUID();
    createdUserIds.push(userId);
    await pool.query("INSERT INTO users (id, email, display_name) VALUES ($1, $2, $3)", [
      userId,
      `phase0-auth-${userId}@example.test`,
      "Phase 0 Auth Tester",
    ]);

    // Active HttpOnly session cookie authenticates cleanly
    const activeSessionRaw = generatePersonalAccessToken();
    await pool.query(
      `INSERT INTO web_sessions (user_id, token_hash, expires_at)
       VALUES ($1, $2, NOW() + INTERVAL '1 hour')`,
      [userId, hashToken(activeSessionRaw)],
    );

    const cookieRes = await multiApp.request("/api/v1/auth/session", {
      headers: { Cookie: `${SESSION_COOKIE_NAME}=${activeSessionRaw}` },
    });
    assert.equal(cookieRes.status, 200);
    assert.deepEqual(await cookieRes.json(), {
      user_id: userId,
      display_name: "Phase 0 Auth Tester",
      auth_mode: "multi_user",
    });

    // Expired session cookie is rejected
    const expiredSessionRaw = generatePersonalAccessToken();
    await pool.query(
      `INSERT INTO web_sessions (user_id, token_hash, expires_at)
       VALUES ($1, $2, NOW() - INTERVAL '1 minute')`,
      [userId, hashToken(expiredSessionRaw)],
    );
    const expiredCookieRes = await multiApp.request("/api/v1/auth/session", {
      headers: { Cookie: `${SESSION_COOKIE_NAME}=${expiredSessionRaw}` },
    });
    assert.equal(expiredCookieRes.status, 401);

    // Issue a narrow ingest:write-only PAT via active session
    const patRes = await multiApp.request("/api/v1/auth/tokens", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `${SESSION_COOKIE_NAME}=${activeSessionRaw}`,
      },
      body: JSON.stringify({ name: "Share Sheet Token", scopes: ["ingest:write"] }),
    });
    assert.equal(patRes.status, 201);
    const pat = (await patRes.json()) as { id: string; token: string; scopes: string[] };

    // Valid Bearer PAT resolves session and updates last_used_at
    const patSessionRes = await multiApp.request("/api/v1/auth/session", {
      headers: { Authorization: `Bearer ${pat.token}` },
    });
    assert.equal(patSessionRes.status, 200);

    const usedCheck = await pool.query<{ last_used_at: Date | null }>(
      "SELECT last_used_at FROM personal_access_tokens WHERE id = $1",
      [pat.id],
    );
    assert.ok(usedCheck.rows[0]?.last_used_at instanceof Date);

    // Scope enforcement: ingest:write-only cannot mint tokens (admin) or export (sync:rw)
    const forbiddenMint = await multiApp.request("/api/v1/auth/tokens", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${pat.token}`,
      },
      body: JSON.stringify({ name: "Escalation", scopes: ["admin"] }),
    });
    assert.equal(forbiddenMint.status, 403);

    const forbiddenExport = await multiApp.request("/api/v1/account/export", {
      headers: { Authorization: `Bearer ${pat.token}` },
    });
    assert.equal(forbiddenExport.status, 403);

    // Revoking the PAT invalidates it immediately
    await pool.query("UPDATE personal_access_tokens SET revoked_at = NOW() WHERE id = $1", [
      pat.id,
    ]);
    const revokedRes = await multiApp.request("/api/v1/auth/session", {
      headers: { Authorization: `Bearer ${pat.token}` },
    });
    assert.equal(revokedRes.status, 401);
  });

  it("exports full JSON & ZIP archive and cascade-deletes all user data on DELETE /api/v1/account", async () => {
    const multiApp = createApp({ pool, authMode: "multi_user" });

    const userId = randomUUID();
    createdUserIds.push(userId);
    await pool.query("INSERT INTO users (id, email, display_name) VALUES ($1, $2, $3)", [
      userId,
      `phase0-export-${userId}@example.test`,
      "Export & Delete User",
    ]);

    const adminToken = generatePersonalAccessToken();
    await pool.query(
      `INSERT INTO personal_access_tokens (user_id, name, token_hash, scopes)
       VALUES ($1, 'Admin PAT', $2, ARRAY['admin'])`,
      [userId, hashToken(adminToken)],
    );

    const sourceId = randomUUID();
    await pool.query(
      `INSERT INTO sources (id, user_id, kind, title, site_url, feed_url)
       VALUES ($1, $2, 'rss', 'Example & Engineering Blog', 'https://example.test', 'https://example.test/feed.xml')`,
      [sourceId, userId],
    );

    const olderEntryId = randomUUID();
    const newerEntryId = randomUUID();
    await pool.query(
      `INSERT INTO entries (id, user_id, source_id, guid, dedupe_hash, title, content_text, published_at)
       VALUES
         ($1, $2, $3, 'guid-1', 'hash-1', 'Older Post', 'Older body', '2026-12-01T10:00:00Z'),
         ($4, $2, $3, 'guid-2', 'hash-2', 'Newer Post', 'Newer body', '2026-12-10T10:00:00Z')`,
      [olderEntryId, userId, sourceId, newerEntryId],
    );

    await pool.query(
      `INSERT INTO user_entry_states (user_id, entry_id, unseen, unread, favorite)
       VALUES ($1, $2, FALSE, TRUE, TRUE)`,
      [userId, newerEntryId],
    );

    const nodeId = randomUUID();
    await pool.query(
      `INSERT INTO nodes (id, user_id, name, slug, kind)
       VALUES ($1, $2, 'Systems', 'systems', 'tag')`,
      [nodeId, userId],
    );

    await pool.query(
      `INSERT INTO entry_nodes (user_id, entry_id, node_id)
       VALUES ($1, $2, $3)`,
      [userId, newerEntryId, nodeId],
    );

    await pool.query(
      `INSERT INTO annotations (user_id, entry_id, quote_text, note_markdown)
       VALUES ($1, $2, 'Key insight', 'Remember this architecture pattern.')`,
      [userId, newerEntryId],
    );

    // 1. JSON export preserves chronological order (published_at DESC) and all entities
    const jsonExportRes = await multiApp.request("/api/v1/account/export", {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(jsonExportRes.status, 200);
    const exported = (await jsonExportRes.json()) as {
      user: { id: string; display_name: string };
      sources: Array<{ id: string }>;
      entries: Array<{ id: string; title: string }>;
      entry_states: Array<{ entry_id: string; favorite: boolean }>;
      nodes: Array<{ id: string }>;
      entry_nodes: Array<{ entry_id: string; node_id: string }>;
      annotations: Array<{ note_markdown: string }>;
    };

    assert.equal(exported.user.id, userId);
    assert.equal(exported.sources.length, 1);
    assert.deepEqual(
      exported.entries.map((entry) => entry.title),
      ["Newer Post", "Older Post"],
    );
    assert.equal(exported.entry_states.length, 1);
    assert.equal(exported.entry_states[0]?.favorite, true);
    assert.equal(exported.nodes.length, 1);
    assert.equal(exported.entry_nodes.length, 1);
    assert.equal(exported.annotations[0]?.note_markdown, "Remember this architecture pattern.");

    // 2. ZIP archive contains valid account-export.json and XML-escaped subscriptions.opml
    const zipRes = await multiApp.request("/api/v1/export/archive.zip", {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(zipRes.status, 200);
    assert.equal(zipRes.headers.get("content-type"), "application/zip");

    const zipBuf = Buffer.from(await zipRes.arrayBuffer());
    assert.equal(zipBuf.readUInt32LE(0), 0x04034b50); // PK\x03\x04 ZIP header

    const zipFiles = extractZipEntries(zipBuf);
    assert.ok(zipFiles.has("account-export.json"));
    assert.ok(zipFiles.has("subscriptions.opml"));

    const opmlXml = zipFiles.get("subscriptions.opml") ?? "";
    assert.ok(opmlXml.includes("Example &amp; Engineering Blog"));
    assert.ok(opmlXml.includes('xmlUrl="https://example.test/feed.xml"'));

    // 3. DELETE /api/v1/account cascades across every dependent table
    const deleteRes = await multiApp.request("/api/v1/account", {
      method: "DELETE",
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(deleteRes.status, 204);
    assert.ok(deleteRes.headers.get("set-cookie")?.includes("Max-Age=0"));

    // Verify 0 remaining rows across all dependent tables
    const remaining = await pool.query<{ total: string }>(
      `SELECT (
        (SELECT count(*) FROM users WHERE id = $1) +
        (SELECT count(*) FROM sources WHERE user_id = $1) +
        (SELECT count(*) FROM entries WHERE user_id = $1) +
        (SELECT count(*) FROM user_entry_states WHERE user_id = $1) +
        (SELECT count(*) FROM nodes WHERE user_id = $1) +
        (SELECT count(*) FROM entry_nodes WHERE user_id = $1) +
        (SELECT count(*) FROM annotations WHERE user_id = $1) +
        (SELECT count(*) FROM personal_access_tokens WHERE user_id = $1)
      )::text AS total`,
      [userId],
    );
    assert.equal(remaining.rows[0]?.total, "0");

    // Deleted user's PAT is now rejected
    const postDeleteRes = await multiApp.request("/api/v1/auth/session", {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(postDeleteRes.status, 401);
  });
});
