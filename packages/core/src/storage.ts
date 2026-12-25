import type { BadgeMode, EntryHydratedBody, EntryMetadata, SourceItem } from "./schemas.ts";

export interface CachedReaderPreferences {
  badgeMode: BadgeMode;
  collapseDuplicates: boolean;
  theme: "light" | "dark" | "system";
}

/**
 * Platform-agnostic local cache repository implemented by Dexie.js (IndexedDB)
 * in apps/web and swappable for SQLite/filesystem in native mobile clients.
 */
export interface ReaderStorageRepository {
  getSources(): Promise<SourceItem[]>;
  putSources(sources: readonly SourceItem[]): Promise<void>;
  deleteSource(sourceId: string): Promise<void>;

  getEntries(filter?: {
    sourceId?: string | null;
    onlyUnread?: boolean;
    onlyUnseen?: boolean;
  }): Promise<EntryMetadata[]>;
  putEntries(entries: readonly EntryMetadata[]): Promise<void>;
  patchEntryState(
    entryId: string,
    patch: Partial<Pick<EntryMetadata, "unseen" | "unread" | "favorite" | "read_later">>,
  ): Promise<void>;
  markEntriesSeen(entryIds: readonly string[]): Promise<void>;

  getEntryBody(entryId: string): Promise<EntryHydratedBody | null>;
  putEntryBody(body: EntryHydratedBody): Promise<void>;

  getPreferences(): Promise<CachedReaderPreferences>;
  setPreferences(patch: Partial<CachedReaderPreferences>): Promise<CachedReaderPreferences>;

  clearAll(): Promise<void>;
}
