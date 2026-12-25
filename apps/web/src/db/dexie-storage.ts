import {
  type CachedReaderPreferences,
  type EntryHydratedBody,
  type EntryMetadata,
  type ReaderStorageRepository,
  type SourceItem,
  sortEntriesChronologically,
} from "@reader/core";
import Dexie, { type EntityTable } from "dexie";

interface StoredPreferenceRecord {
  key: "reader_prefs";
  value: CachedReaderPreferences;
}

class ReaderDexieDb extends Dexie {
  sources!: EntityTable<SourceItem, "id">;
  entries!: EntityTable<EntryMetadata, "id">;
  entryBodies!: EntityTable<EntryHydratedBody, "id">;
  preferences!: EntityTable<StoredPreferenceRecord, "key">;

  constructor(name = "reader_pwa_cache_v1") {
    super(name);
    this.version(1).stores({
      sources: "id, title, feed_url",
      entries: "id, source_id, published_at, unseen, unread",
      entryBodies: "id",
      preferences: "key",
    });
  }
}

const DEFAULT_PREFS: CachedReaderPreferences = {
  badgeMode: "unseen",
  collapseDuplicates: false,
  theme: "system",
};

export function createDexieStorageRepository(dbName?: string): ReaderStorageRepository {
  const db = new ReaderDexieDb(dbName);

  return {
    async getSources() {
      const all = await db.sources.toArray();
      return all.sort((a, b) => a.title.localeCompare(b.title));
    },

    async putSources(sources) {
      await db.transaction("rw", db.sources, async () => {
        await db.sources.clear();
        if (sources.length > 0) {
          await db.sources.bulkPut([...sources]);
        }
      });
    },

    async deleteSource(sourceId) {
      await db.transaction("rw", db.sources, db.entries, async () => {
        await db.sources.delete(sourceId);
        await db.entries.where("source_id").equals(sourceId).delete();
      });
    },

    async getEntries(filter) {
      let entries = filter?.sourceId
        ? await db.entries.where("source_id").equals(filter.sourceId).toArray()
        : await db.entries.toArray();

      if (filter?.onlyUnread) {
        entries = entries.filter((e) => e.unread);
      }
      if (filter?.onlyUnseen) {
        entries = entries.filter((e) => e.unseen);
      }

      return sortEntriesChronologically(entries);
    },

    async putEntries(entries) {
      if (entries.length === 0) {
        return;
      }
      await db.entries.bulkPut([...entries]);
    },

    async patchEntryState(entryId, patch) {
      await db.entries.update(entryId, patch);
    },

    async markEntriesSeen(entryIds) {
      if (entryIds.length === 0) {
        return;
      }
      await db.transaction("rw", db.entries, async () => {
        for (const id of entryIds) {
          await db.entries.update(id, { unseen: false });
        }
      });
    },

    async getEntryBody(entryId) {
      return (await db.entryBodies.get(entryId)) ?? null;
    },

    async putEntryBody(body) {
      await db.entryBodies.put(body);
    },

    async getPreferences() {
      const record = await db.preferences.get("reader_prefs");
      return record ? { ...DEFAULT_PREFS, ...record.value } : { ...DEFAULT_PREFS };
    },

    async setPreferences(patch) {
      const current = await this.getPreferences();
      const next: CachedReaderPreferences = { ...current, ...patch };
      await db.preferences.put({ key: "reader_prefs", value: next });
      return next;
    },

    async clearAll() {
      await db.transaction(
        "rw",
        db.sources,
        db.entries,
        db.entryBodies,
        db.preferences,
        async () => {
          await db.sources.clear();
          await db.entries.clear();
          await db.entryBodies.clear();
          await db.preferences.clear();
        },
      );
    },
  };
}
