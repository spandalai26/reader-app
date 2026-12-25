import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ApiClientError, createReaderApiClient } from "./api-client.ts";
import {
  applyExplicitRead,
  applyScrollPast,
  applyToggleRead,
  computeBadgeSummary,
  createInitialReadState,
  sortEntriesChronologically,
} from "./read-state.ts";

describe("Two-stage read state machine (FR-104) & chronological sorting", () => {
  it("enforces unseen vs unread transitions strictly", () => {
    const initial = createInitialReadState();
    assert.deepEqual(initial, { unseen: true, unread: true });

    // Viewport scroll-past clears unseen ONLY, keeping unread=true
    const afterScroll = applyScrollPast(initial);
    assert.equal(afterScroll.changed, true);
    assert.deepEqual(afterScroll.next, { unseen: false, unread: true });

    // Second scroll-past is a no-op
    const secondScroll = applyScrollPast(afterScroll.next);
    assert.equal(secondScroll.changed, false);

    // Explicit open / external handoff marks unread=false and unseen=false
    const afterOpen = applyExplicitRead(initial);
    assert.equal(afterOpen.changed, true);
    assert.deepEqual(afterOpen.next, { unseen: false, unread: false });

    // Toggling read on a read item marks unread=true without resurrecting unseen=true
    const toggledUnread = applyToggleRead(afterOpen.next);
    assert.equal(toggledUnread.changed, true);
    assert.deepEqual(toggledUnread.next, { unseen: false, unread: true });

    // Toggling read back marks unread=false
    const toggledRead = applyToggleRead(toggledUnread.next);
    assert.equal(toggledRead.changed, true);
    assert.deepEqual(toggledRead.next, { unseen: false, unread: false });
  });

  it("defaults badge counts to unseen_total and supports switching to unread_total", () => {
    const sample = [
      { source_id: "src-1", unseen: true, unread: true },
      { source_id: "src-1", unseen: false, unread: true },
      { source_id: "src-2", unseen: false, unread: false },
    ];

    const unseenMode = computeBadgeSummary(sample);
    assert.equal(unseenMode.badge_mode, "unseen");
    assert.equal(unseenMode.active_count, 1);
    assert.equal(unseenMode.unseen_total, 1);
    assert.equal(unseenMode.unread_total, 2);
    assert.deepEqual(unseenMode.by_source["src-1"], { unseen_count: 1, unread_count: 2 });

    const unreadMode = computeBadgeSummary(sample, "unread");
    assert.equal(unreadMode.active_count, 2);
  });

  it("sorts entries strictly in reverse-chronological order (published_at DESC)", () => {
    const sorted = sortEntriesChronologically([
      { id: "a", published_at: "2026-12-10T00:00:00Z" },
      { id: "b", published_at: "2026-12-15T12:00:00Z" },
      { id: "c", published_at: "2026-12-12T08:00:00Z" },
    ]);
    assert.deepEqual(
      sorted.map((e) => e.id),
      ["b", "c", "a"],
    );
  });
});

describe("Platform-agnostic ReaderApiClient", () => {
  it("constructs query parameters, attaches Bearer tokens, and surfaces ApiClientError", async () => {
    const calls: Array<{ url: string; method?: string; headers?: Record<string, string> }> = [];
    const client = createReaderApiClient({
      baseUrl: "/api/v1",
      getBearerToken: () => "rdr_test_token",
      fetchImpl: async (url, init) => {
        calls.push({ url, method: init?.method, headers: init?.headers });
        if (url.includes("/fail")) {
          return {
            ok: false,
            status: 404,
            json: async () => ({ code: "NOT_FOUND", message: "Missing entry" }),
            text: async () => "",
          };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ entries: [], has_more: false }),
          text: async () => "<opml/>",
        };
      },
    });

    const list = await client.listEntries({
      source_id: "11111111-1111-1111-1111-111111111111",
      only_unread: true,
      collapse_duplicates: true,
      limit: 25,
    });
    assert.deepEqual(list, { entries: [], has_more: false });
    assert.equal(
      calls[0]?.url,
      "/api/v1/entries?source_id=11111111-1111-1111-1111-111111111111&only_unread=true&collapse_duplicates=true&limit=25",
    );
    assert.equal(calls[0]?.headers?.Authorization, "Bearer rdr_test_token");

    await assert.rejects(
      () => client.getEntryBody("fail"),
      (err: unknown) =>
        err instanceof ApiClientError && err.status === 404 && err.code === "NOT_FOUND",
    );
  });
});
