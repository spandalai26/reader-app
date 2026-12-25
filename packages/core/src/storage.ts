import type {
  BadgeMode,
  EntryHydratedBody,
  EntryMetadata,
  LayoutMode,
  NodeItem,
  SourceItem,
  ThemeMode,
} from "./schemas.ts";

export interface CachedReaderPreferences {
  badgeMode: BadgeMode;
  collapseDuplicates: boolean;
  theme: ThemeMode;
  layoutMode: LayoutMode;
  customCss: string;
}

/**
 * Platform-agnostic local cache repository implemented by Dexie.js (IndexedDB)
 * in apps/web and swappable for SQLite/filesystem in native mobile clients.
 */
export interface ReaderStorageRepository {
  getSources(): Promise<SourceItem[]>;
  putSources(sources: readonly SourceItem[]): Promise<void>;
  deleteSource(sourceId: string): Promise<void>;

  getNodes(): Promise<NodeItem[]>;
  putNodes(nodes: readonly NodeItem[]): Promise<void>;
  deleteNode(nodeId: string): Promise<void>;

  getEntries(filter?: {
    sourceId?: string | null;
    nodeId?: string | null;
    favorite?: boolean;
    readLater?: boolean;
    minRating?: number | null;
    onlyUnread?: boolean;
    onlyUnseen?: boolean;
  }): Promise<EntryMetadata[]>;
  putEntries(entries: readonly EntryMetadata[]): Promise<void>;
  patchEntryState(
    entryId: string,
    patch: Partial<
      Pick<
        EntryMetadata,
        "unseen" | "unread" | "favorite" | "read_later" | "rating" | "node_ids" | "annotation_count"
      >
    >,
  ): Promise<void>;
  markEntriesSeen(entryIds: readonly string[]): Promise<void>;

  getEntryBody(entryId: string): Promise<EntryHydratedBody | null>;
  putEntryBody(body: EntryHydratedBody): Promise<void>;

  getPreferences(): Promise<CachedReaderPreferences>;
  setPreferences(patch: Partial<CachedReaderPreferences>): Promise<CachedReaderPreferences>;

  clearAll(): Promise<void>;
}
