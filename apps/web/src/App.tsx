import {
  ApiClientError,
  type BadgeMode,
  type EntryHydratedBody,
  type EntryMetadata,
  type OpmlSubscription,
  type SourceItem,
  computeBadgeSummary,
  createReaderApiClient,
  sortEntriesChronologically,
} from "@reader/core";
import { useCallback, useEffect, useMemo, useState } from "react";
import { type EntryFilterMode, EntryList } from "./components/EntryList.tsx";
import { OpmlModal } from "./components/OpmlModal.tsx";
import { PreviewPane } from "./components/PreviewPane.tsx";
import { Sidebar } from "./components/Sidebar.tsx";
import { createDexieStorageRepository } from "./db/dexie-storage.ts";
import {
  applyExplicitReadToList,
  applyScrollPastBatch,
  applyToggleReadToList,
  getAdjacentEntryId,
  mergeEntryPages,
  resolveKeyboardShortcut,
} from "./reader-logic.ts";

const PAGE_SIZE = 50;

const storage = createDexieStorageRepository();
const api = createReaderApiClient({
  baseUrl: "/api/v1",
  fetchImpl: (url, init) => fetch(url, init),
});

export function App() {
  const [sources, setSources] = useState<SourceItem[]>([]);
  const [entries, setEntries] = useState<EntryMetadata[]>([]);
  const [opmlSubscriptions, setOpmlSubscriptions] = useState<OpmlSubscription[]>([]);
  const [selectedSourceId, setSelectedSourceId] = useState<string | null>(null);
  const [selectedEntryId, setSelectedEntryId] = useState<string | null>(null);
  const [selectedBody, setSelectedBody] = useState<EntryHydratedBody | null>(null);
  const [loadingBody, setLoadingBody] = useState(false);

  const [filterMode, setFilterMode] = useState<EntryFilterMode>("all");
  const [collapseDuplicates, setCollapseDuplicates] = useState(false);
  const [badgeMode, setBadgeMode] = useState<BadgeMode>("unseen");
  const [theme, setTheme] = useState<"light" | "dark" | "system">("system");

  const [loading, setLoading] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [offlineBanner, setOfflineBanner] = useState<string | null>(null);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [opmlModalOpen, setOpmlModalOpen] = useState(false);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  const badgeSummary = useMemo(() => computeBadgeSummary(entries, badgeMode), [entries, badgeMode]);

  // Sync PWA app badge & document title with active badge count (default: unseen)
  useEffect(() => {
    const count = badgeSummary.active_count;
    document.title = count > 0 ? `(${count}) Reader` : "Reader";
    const nav = navigator as Navigator & {
      setAppBadge?: (count?: number) => Promise<void>;
      clearAppBadge?: () => Promise<void>;
    };
    if (count > 0 && typeof nav.setAppBadge === "function") {
      void nav.setAppBadge(count).catch(() => {});
    } else if (count === 0 && typeof nav.clearAppBadge === "function") {
      void nav.clearAppBadge().catch(() => {});
    }
  }, [badgeSummary.active_count]);

  const refreshFromServer = useCallback(
    async (opts?: { sourceId?: string | null; collapse?: boolean }) => {
      setLoading(true);
      try {
        const [fetchedSources, fetchedEntries, badges, opmlSubs] = await Promise.all([
          api.listSources(),
          api.listEntries({
            source_id: opts?.sourceId ?? selectedSourceId,
            collapse_duplicates: opts?.collapse ?? collapseDuplicates,
            limit: PAGE_SIZE,
            offset: 0,
          }),
          api.getBadges(),
          api.listOpmlSubscriptions(),
        ]);

        const ordered = sortEntriesChronologically(fetchedEntries.entries);
        setSources(fetchedSources);
        setEntries(ordered);
        setHasMore(fetchedEntries.has_more);
        setOpmlSubscriptions(opmlSubs);
        setBadgeMode(badges.badge_mode ?? "unseen");
        setOfflineBanner(null);

        await Promise.all([
          storage.putSources(fetchedSources),
          storage.putEntries(ordered),
          storage.setPreferences({ badgeMode: badges.badge_mode ?? "unseen" }),
        ]);
      } catch (err) {
        if (err instanceof ApiClientError) {
          setOfflineBanner(
            `API error (${err.status}): ${err.message}. Check API logs or run npm run db:migrate.`,
          );
        } else {
          setOfflineBanner("Offline cache mode — showing locally cached feeds from IndexedDB.");
        }
        const [cachedSources, cachedEntries] = await Promise.all([
          storage.getSources(),
          storage.getEntries({ sourceId: opts?.sourceId ?? selectedSourceId }),
        ]);
        setSources(cachedSources);
        setEntries(cachedEntries);
      } finally {
        setLoading(false);
      }
    },
    [selectedSourceId, collapseDuplicates],
  );

  const handleLoadMore = useCallback(async () => {
    if (loadingMore || !hasMore) {
      return;
    }
    setLoadingMore(true);
    try {
      const page = await api.listEntries({
        source_id: selectedSourceId,
        collapse_duplicates: collapseDuplicates,
        limit: PAGE_SIZE,
        offset: entries.length,
      });
      setEntries((prev) => mergeEntryPages(prev, page.entries));
      setHasMore(page.has_more);
      await storage.putEntries(page.entries);
    } catch (err) {
      if (err instanceof ApiClientError) {
        setOfflineBanner(`API error (${err.status}): ${err.message}`);
      }
    } finally {
      setLoadingMore(false);
    }
  }, [loadingMore, hasMore, selectedSourceId, collapseDuplicates, entries.length]);

  // Hydrate immediately from Dexie IndexedDB, then refresh from API
  useEffect(() => {
    let active = true;
    void (async () => {
      const [prefs, cachedSources, cachedEntries] = await Promise.all([
        storage.getPreferences(),
        storage.getSources(),
        storage.getEntries(),
      ]);
      if (!active) return;
      setBadgeMode(prefs.badgeMode);
      setCollapseDuplicates(prefs.collapseDuplicates);
      setTheme(prefs.theme);
      if (cachedSources.length > 0) setSources(cachedSources);
      if (cachedEntries.length > 0) setEntries(cachedEntries);
      await refreshFromServer({ sourceId: null, collapse: prefs.collapseDuplicates });
    })();
    return () => {
      active = false;
    };
  }, [refreshFromServer]);

  const visibleEntries = useMemo(() => {
    return entries.filter((entry) => {
      if (selectedSourceId && entry.source_id !== selectedSourceId) {
        return false;
      }
      if (filterMode === "unread" && !entry.unread) {
        return false;
      }
      if (filterMode === "unseen" && !entry.unseen) {
        return false;
      }
      return true;
    });
  }, [entries, selectedSourceId, filterMode]);

  const selectedEntry = useMemo(
    () => entries.find((e) => e.id === selectedEntryId) ?? null,
    [entries, selectedEntryId],
  );

  const hydrateBody = useCallback(async (entryId: string) => {
    setLoadingBody(true);
    const cached = await storage.getEntryBody(entryId);
    if (cached) {
      setSelectedBody(cached);
    } else {
      setSelectedBody(null);
    }
    try {
      const body = await api.getEntryBody(entryId);
      setSelectedBody(body);
      await storage.putEntryBody(body);
    } catch {
      // Keep cached body if offline
    } finally {
      setLoadingBody(false);
    }
  }, []);

  const handleSelectEntry = useCallback(
    (entry: EntryMetadata) => {
      setSelectedEntryId(entry.id);
      void hydrateBody(entry.id);

      // Opening inline preview transitions unread -> false & unseen -> false (FR-104)
      const { entries: nextList, changed } = applyExplicitReadToList(entries, entry.id);
      if (changed) {
        setEntries(nextList);
        void storage.patchEntryState(entry.id, { unread: false, unseen: false });
        void api.updateEntryState(entry.id, { unread: false }).catch(() => {});
      }
    },
    [entries, hydrateBody],
  );

  const handleExternalHandoff = useCallback(
    (entry: EntryMetadata) => {
      if (entry.canonical_url) {
        window.open(entry.canonical_url, "_blank", "noopener,noreferrer");
      }
      // External browser handoff transitions unread -> false & unseen -> false (FR-104, FR-105)
      const { entries: nextList, changed } = applyExplicitReadToList(entries, entry.id);
      if (changed) {
        setEntries(nextList);
        void storage.patchEntryState(entry.id, { unread: false, unseen: false });
        void api.updateEntryState(entry.id, { unread: false }).catch(() => {});
      }
    },
    [entries],
  );

  const handleToggleRead = useCallback(
    (entry: EntryMetadata) => {
      const { entries: nextList, nextUnread } = applyToggleReadToList(entries, entry.id);
      if (nextUnread === null) return;
      setEntries(nextList);
      void storage.patchEntryState(entry.id, { unread: nextUnread, unseen: false });
      void api.updateEntryState(entry.id, { unread: nextUnread, unseen: false }).catch(() => {});
    },
    [entries],
  );

  const handleToggleFavorite = useCallback((entry: EntryMetadata) => {
    const nextFav = !entry.favorite;
    setEntries((prev) =>
      prev.map((item) => (item.id === entry.id ? { ...item, favorite: nextFav } : item)),
    );
    void storage.patchEntryState(entry.id, { favorite: nextFav });
    void api.updateEntryState(entry.id, { favorite: nextFav }).catch(() => {});
  }, []);

  const handleEntriesScrolledPast = useCallback((scrolledIds: string[]) => {
    setEntries((prev) => {
      const { entries: nextEntries, newlySeenIds } = applyScrollPastBatch(prev, scrolledIds);
      if (newlySeenIds.length > 0) {
        void storage.markEntriesSeen(newlySeenIds);
        void api.markEntriesSeen(newlySeenIds).catch(() => {});
      }
      return nextEntries;
    });
  }, []);

  // Keyboard shortcuts: J/K navigation, M toggle read, S toggle star, V open external
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const isEditable =
        target !== null &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable);

      const action = resolveKeyboardShortcut(event.key, {
        isEditableTarget: isEditable,
        hasModifier: event.metaKey || event.ctrlKey || event.altKey,
      });

      if (!action) return;

      if (action === "next" || action === "prev") {
        event.preventDefault();
        const nextId = getAdjacentEntryId(visibleEntries, selectedEntryId, action);
        if (nextId) {
          const targetEntry = visibleEntries.find((e) => e.id === nextId);
          if (targetEntry) {
            handleSelectEntry(targetEntry);
          }
        }
        return;
      }

      if (!selectedEntry) return;

      if (action === "toggle_read") {
        event.preventDefault();
        handleToggleRead(selectedEntry);
      } else if (action === "toggle_favorite") {
        event.preventDefault();
        handleToggleFavorite(selectedEntry);
      } else if (action === "open_external") {
        event.preventDefault();
        handleExternalHandoff(selectedEntry);
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    visibleEntries,
    selectedEntryId,
    selectedEntry,
    handleSelectEntry,
    handleToggleRead,
    handleToggleFavorite,
    handleExternalHandoff,
  ]);

  const sourcesWithLiveCounts = useMemo(() => {
    return sources.map((source) => {
      const counts = badgeSummary.by_source[source.id];
      return {
        ...source,
        unseen_count: counts ? counts.unseen_count : (source.unseen_count ?? 0),
        unread_count: counts ? counts.unread_count : (source.unread_count ?? 0),
      };
    });
  }, [sources, badgeSummary.by_source]);

  const headerTitle = selectedSourceId
    ? (sources.find((s) => s.id === selectedSourceId)?.title ?? "Feed")
    : "Master Feed";

  return (
    <div className="flex h-full w-full flex-col overflow-hidden">
      {offlineBanner && (
        <div
          className="px-3 py-1.5 text-center text-xs font-medium"
          style={{ backgroundColor: "var(--bg-elevated)", color: "var(--text-secondary)" }}
        >
          {offlineBanner}
        </div>
      )}

      <div className="flex min-h-0 flex-1 overflow-hidden">
        <Sidebar
          sources={sourcesWithLiveCounts}
          selectedSourceId={selectedSourceId}
          badgeMode={badgeMode}
          unseenTotal={badgeSummary.unseen_total}
          unreadTotal={badgeSummary.unread_total}
          theme={theme}
          isOpenMobile={mobileSidebarOpen}
          onCloseMobile={() => setMobileSidebarOpen(false)}
          onSelectSource={(sourceId) => {
            setSelectedSourceId(sourceId);
            setSelectedEntryId(null);
            void refreshFromServer({ sourceId });
          }}
          onAddFeed={async (feedUrl) => {
            const res = await api.createSource({
              feed_url: feedUrl,
              exclude_shorts: true,
              poll_now: true,
            });
            await refreshFromServer();
            if (res.poll?.status === "error" && res.poll.error_message) {
              throw new Error(res.poll.error_message);
            }
          }}
          onRefreshSource={async (sourceId) => {
            await api.refreshSource(sourceId);
            await refreshFromServer();
          }}
          onDeleteSource={async (sourceId) => {
            await api.deleteSource(sourceId);
            await storage.deleteSource(sourceId);
            if (selectedSourceId === sourceId) {
              setSelectedSourceId(null);
            }
            await refreshFromServer({
              sourceId: selectedSourceId === sourceId ? null : selectedSourceId,
            });
          }}
          onToggleBadgeMode={async (mode) => {
            setBadgeMode(mode);
            await storage.setPreferences({ badgeMode: mode });
            await api.updateBadgePreferences(mode).catch(() => {});
          }}
          onCycleTheme={() => {
            const nextTheme = theme === "system" ? "dark" : theme === "dark" ? "light" : "system";
            setTheme(nextTheme);
            void storage.setPreferences({ theme: nextTheme });
          }}
          onOpenOpmlModal={() => setOpmlModalOpen(true)}
        />

        <EntryList
          entries={visibleEntries}
          selectedEntryId={selectedEntryId}
          filterMode={filterMode}
          collapseDuplicates={collapseDuplicates}
          loading={loading}
          hasMore={hasMore}
          loadingMore={loadingMore}
          headerTitle={headerTitle}
          activeBadgeCount={badgeSummary.active_count}
          badgeLabel={badgeMode}
          onOpenMobileSidebar={() => setMobileSidebarOpen(true)}
          onChangeFilterMode={setFilterMode}
          onToggleCollapseDuplicates={() => {
            const next = !collapseDuplicates;
            setCollapseDuplicates(next);
            void storage.setPreferences({ collapseDuplicates: next });
            void refreshFromServer({ collapse: next });
          }}
          onRefreshAll={async () => {
            await Promise.all(sources.map((s) => api.refreshSource(s.id).catch(() => {})));
            await refreshFromServer();
          }}
          onLoadMore={handleLoadMore}
          onSelectEntry={handleSelectEntry}
          onExternalHandoff={handleExternalHandoff}
          onToggleRead={handleToggleRead}
          onEntriesScrolledPast={handleEntriesScrolledPast}
        />

        <PreviewPane
          entry={selectedEntry}
          body={selectedBody}
          loadingBody={loadingBody}
          onCloseMobile={() => setSelectedEntryId(null)}
          onExternalHandoff={handleExternalHandoff}
          onToggleRead={handleToggleRead}
          onToggleFavorite={handleToggleFavorite}
        />
      </div>

      <OpmlModal
        isOpen={opmlModalOpen}
        subscriptions={opmlSubscriptions}
        opmlExportUrl={api.getOpmlExportUrl()}
        jsonExportUrl={api.getAccountExportUrl()}
        zipExportUrl={api.getArchiveZipUrl()}
        onClose={() => setOpmlModalOpen(false)}
        onImportOpmlXml={async (xml) => {
          const res = await api.importOpml(xml);
          await refreshFromServer();
          return `Imported ${res.imported_count} new feeds (${res.existing_count} already subscribed).`;
        }}
        onAddLiveOpml={async (url) => {
          await api.createOpmlSubscription({ opml_url: url, sync_now: true });
          await refreshFromServer();
        }}
        onSyncLiveOpml={async (subscriptionId) => {
          await api.syncOpmlSubscription(subscriptionId);
          await refreshFromServer();
        }}
        onDeleteLiveOpml={async (subscriptionId) => {
          await api.deleteOpmlSubscription(subscriptionId);
          await refreshFromServer();
        }}
      />
    </div>
  );
}
