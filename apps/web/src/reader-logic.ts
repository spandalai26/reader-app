import {
  type EntryMetadata,
  applyExplicitRead,
  applyScrollPast,
  applyToggleRead,
} from "@reader/core";

export type ReaderShortcutAction =
  | "next"
  | "prev"
  | "toggle_read"
  | "toggle_favorite"
  | "toggle_read_later"
  | "open_external"
  | "focus_search"
  | "focus_notes"
  | "rate_1"
  | "rate_2"
  | "rate_3"
  | "rate_4"
  | "rate_5"
  | "clear_rating"
  | null;

export function resolveKeyboardShortcut(
  key: string,
  options: { isEditableTarget?: boolean; hasModifier?: boolean } = {},
): ReaderShortcutAction {
  if (options.isEditableTarget || options.hasModifier) {
    return null;
  }
  switch (key.toLowerCase()) {
    case "j":
      return "next";
    case "k":
      return "prev";
    case "m":
      return "toggle_read";
    case "s":
      return "toggle_favorite";
    case "l":
      return "toggle_read_later";
    case "v":
      return "open_external";
    case "/":
      return "focus_search";
    case "n":
      return "focus_notes";
    case "1":
      return "rate_1";
    case "2":
      return "rate_2";
    case "3":
      return "rate_3";
    case "4":
      return "rate_4";
    case "5":
      return "rate_5";
    case "0":
      return "clear_rating";
    default:
      return null;
  }
}

export function getAdjacentEntryId(
  entries: readonly Pick<EntryMetadata, "id">[],
  selectedId: string | null,
  direction: "next" | "prev",
): string | null {
  if (entries.length === 0) {
    return null;
  }
  if (!selectedId) {
    return entries[0]?.id ?? null;
  }
  const idx = entries.findIndex((entry) => entry.id === selectedId);
  if (idx === -1) {
    return entries[0]?.id ?? null;
  }
  if (direction === "next") {
    return entries[Math.min(entries.length - 1, idx + 1)]?.id ?? null;
  }
  return entries[Math.max(0, idx - 1)]?.id ?? null;
}

/**
 * Transitions viewport scrolled-past items from unseen=true to unseen=false ONLY,
 * preserving unread state strictly per FR-104.
 */
export function applyScrollPastBatch(
  entries: readonly EntryMetadata[],
  scrolledIds: readonly string[],
): { entries: EntryMetadata[]; newlySeenIds: string[] } {
  if (scrolledIds.length === 0) {
    return { entries: [...entries], newlySeenIds: [] };
  }
  const idSet = new Set(scrolledIds);
  const newlySeenIds: string[] = [];

  const nextEntries = entries.map((entry) => {
    if (!idSet.has(entry.id)) {
      return entry;
    }
    const result = applyScrollPast({ unseen: entry.unseen, unread: entry.unread });
    if (!result.changed) {
      return entry;
    }
    newlySeenIds.push(entry.id);
    return {
      ...entry,
      unseen: result.next.unseen,
      unread: result.next.unread,
    };
  });

  return { entries: nextEntries, newlySeenIds };
}

export function applyExplicitReadToList(
  entries: readonly EntryMetadata[],
  entryId: string,
): { entries: EntryMetadata[]; changed: boolean } {
  let changed = false;
  const nextEntries = entries.map((entry) => {
    if (entry.id !== entryId) {
      return entry;
    }
    const res = applyExplicitRead({ unseen: entry.unseen, unread: entry.unread });
    if (!res.changed) {
      return entry;
    }
    changed = true;
    return { ...entry, unseen: res.next.unseen, unread: res.next.unread };
  });
  return { entries: nextEntries, changed };
}

export function applyToggleReadToList(
  entries: readonly EntryMetadata[],
  entryId: string,
): { entries: EntryMetadata[]; nextUnread: boolean | null } {
  let nextUnread: boolean | null = null;
  const nextEntries = entries.map((entry) => {
    if (entry.id !== entryId) {
      return entry;
    }
    const res = applyToggleRead({ unseen: entry.unseen, unread: entry.unread });
    nextUnread = res.next.unread;
    return { ...entry, unseen: res.next.unseen, unread: res.next.unread };
  });
  return { entries: nextEntries, nextUnread };
}

/**
 * Merges paginated entry batches without duplicates while preserving strict
 * reverse-chronological ordering (published_at DESC, id DESC).
 */
export function mergeEntryPages(
  existing: readonly EntryMetadata[],
  incoming: readonly EntryMetadata[],
): EntryMetadata[] {
  const byId = new Map<string, EntryMetadata>();
  for (const item of existing) {
    byId.set(item.id, item);
  }
  for (const item of incoming) {
    byId.set(item.id, item);
  }
  return Array.from(byId.values()).sort((a, b) => {
    const diff = Date.parse(b.published_at) - Date.parse(a.published_at);
    if (diff !== 0) {
      return diff;
    }
    return b.id.localeCompare(a.id);
  });
}

export function formatRelativeTime(isoDate: string, nowMs: number = Date.now()): string {
  const ts = Date.parse(isoDate);
  if (Number.isNaN(ts)) {
    return "";
  }
  const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000));
  if (diffSec < 60) {
    return "just now";
  }
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) {
    return `${diffMin}m ago`;
  }
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) {
    return `${diffHr}h ago`;
  }
  const diffDays = Math.floor(diffHr / 24);
  if (diffDays < 7) {
    return `${diffDays}d ago`;
  }
  return new Date(ts).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}
