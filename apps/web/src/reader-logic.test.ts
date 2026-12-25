import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { EntryMetadata } from "@reader/core";
import {
  applyExplicitReadToList,
  applyScrollPastBatch,
  applyToggleReadToList,
  getAdjacentEntryId,
  mergeEntryPages,
  resolveKeyboardShortcut,
} from "./reader-logic.ts";

function makeEntry(overrides: Partial<EntryMetadata> & { id: string }): EntryMetadata {
  return {
    source_id: "00000000-0000-0000-0000-000000000100",
    title: `Entry ${overrides.id}`,
    media_type: "article",
    published_at: "2026-12-20T12:00:00.000Z",
    unseen: true,
    unread: true,
    favorite: false,
    read_later: false,
    sync_seq: 1,
    ...overrides,
  };
}

describe("Web Reader UI logic: scroll-past unseen, explicit read, and J/K/M/S shortcuts", () => {
  it("scroll-past clears unseen ONLY while preserving unread=true", () => {
    const list = [makeEntry({ id: "e1" }), makeEntry({ id: "e2" })];
    const afterScroll = applyScrollPastBatch(list, ["e1"]);

    assert.deepEqual(afterScroll.newlySeenIds, ["e1"]);
    assert.equal(afterScroll.entries[0]?.unseen, false);
    assert.equal(afterScroll.entries[0]?.unread, true);
    assert.equal(afterScroll.entries[1]?.unseen, true);
    assert.equal(afterScroll.entries[1]?.unread, true);
  });

  it("explicit open marks both unread=false and unseen=false, and toggle flips unread cleanly", () => {
    const list = [makeEntry({ id: "e1" })];
    const opened = applyExplicitReadToList(list, "e1");
    assert.equal(opened.changed, true);
    assert.equal(opened.entries[0]?.unseen, false);
    assert.equal(opened.entries[0]?.unread, false);

    const toggled = applyToggleReadToList(opened.entries, "e1");
    assert.equal(toggled.nextUnread, true);
    assert.equal(toggled.entries[0]?.unseen, false);
    assert.equal(toggled.entries[0]?.unread, true);
  });

  it("maps J/K/M/S/L/V///N/1-5/0 keyboard shortcuts and ignores editable inputs", () => {
    assert.equal(resolveKeyboardShortcut("j"), "next");
    assert.equal(resolveKeyboardShortcut("K"), "prev");
    assert.equal(resolveKeyboardShortcut("m"), "toggle_read");
    assert.equal(resolveKeyboardShortcut("s"), "toggle_favorite");
    assert.equal(resolveKeyboardShortcut("l"), "toggle_read_later");
    assert.equal(resolveKeyboardShortcut("v"), "open_external");
    assert.equal(resolveKeyboardShortcut("/"), "focus_search");
    assert.equal(resolveKeyboardShortcut("n"), "focus_notes");
    assert.equal(resolveKeyboardShortcut("5"), "rate_5");
    assert.equal(resolveKeyboardShortcut("0"), "clear_rating");
    assert.equal(resolveKeyboardShortcut("j", { isEditableTarget: true }), null);
    assert.equal(resolveKeyboardShortcut("m", { hasModifier: true }), null);

    const entries = [makeEntry({ id: "e1" }), makeEntry({ id: "e2" }), makeEntry({ id: "e3" })];
    assert.equal(getAdjacentEntryId(entries, null, "next"), "e1");
    assert.equal(getAdjacentEntryId(entries, "e1", "next"), "e2");
    assert.equal(getAdjacentEntryId(entries, "e2", "prev"), "e1");
    assert.equal(getAdjacentEntryId(entries, "e3", "next"), "e3");
  });

  it("merges paginated entry batches without duplicates in strict reverse-chronological order", () => {
    const page1 = [
      makeEntry({ id: "e3", published_at: "2026-12-20T15:00:00.000Z" }),
      makeEntry({ id: "e2", published_at: "2026-12-20T12:00:00.000Z" }),
    ];
    const page2 = [
      makeEntry({ id: "e2", published_at: "2026-12-20T12:00:00.000Z", unread: false }),
      makeEntry({ id: "e1", published_at: "2026-12-20T09:00:00.000Z" }),
    ];
    const merged = mergeEntryPages(page1, page2);
    assert.deepEqual(
      merged.map((e) => e.id),
      ["e3", "e2", "e1"],
    );
    assert.equal(merged[1]?.unread, false);
  });
});
