import {
  type AnnotationItem,
  ApiClientError,
  type BadgeMode,
  type EntryHydratedBody,
  type EntryMetadata,
  type FilterRule,
  type LayoutMode,
  type ListEntriesParams,
  type NodeItem,
  type OpmlSubscription,
  type SourceItem,
  type ThemeMode,
  computeBadgeSummary,
  createReaderApiClient,
  sortEntriesChronologically,
} from "@reader/core";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { DiscoverSaveModal } from "./components/DiscoverSaveModal.tsx";
import { type EntryFilterMode, EntryList } from "./components/EntryList.tsx";
import { FilterRulesModal } from "./components/FilterRulesModal.tsx";
import { OpmlModal } from "./components/OpmlModal.tsx";
import { PreviewPane } from "./components/PreviewPane.tsx";
import { type ActiveView, Sidebar } from "./components/Sidebar.tsx";
import { ThemeModal } from "./components/ThemeModal.tsx";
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

function buildEntriesQueryParams(
  view: ActiveView,
  collapseDuplicates: boolean,
  searchQuery: string,
  offset: number,
): ListEntriesParams {
  const params: ListEntriesParams = {
    collapse_duplicates: collapseDuplicates,
    limit: PAGE_SIZE,
    offset,
  };
  if (view.kind === "source") {
    params.source_id = view.sourceId;
  } else if (view.kind === "node") {
    params.node_id = view.nodeId;
  } else if (view.kind === "favorites") {
    params.favorite = true;
  } else if (view.kind === "read_later") {
    params.read_later = true;
  } else if (view.kind === "rated") {
    params.min_rating = 4;
  }
  if (searchQuery.trim()) {
    params.q = searchQuery.trim();
  }
  return params;
}

export function App() {
  const [sources, setSources] = useState<SourceItem[]>([]);
  const [nodes, setNodes] = useState<NodeItem[]>([]);
  const [filterRules, setFilterRules] = useState<FilterRule[]>([]);
  const [entries, setEntries] = useState<EntryMetadata[]>([]);
  const [opmlSubscriptions, setOpmlSubscriptions] = useState<OpmlSubscription[]>([]);

  const [activeView, setActiveView] = useState<ActiveView>({ kind: "master" });
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedEntryId, setSelectedEntryId] = useState<string | null>(null);
  const [selectedBody, setSelectedBody] = useState<EntryHydratedBody | null>(null);
  const [selectedAnnotations, setSelectedAnnotations] = useState<AnnotationItem[]>([]);
  const [loadingBody, setLoadingBody] = useState(false);

  const [filterMode, setFilterMode] = useState<EntryFilterMode>("all");
  const [collapseDuplicates, setCollapseDuplicates] = useState(false);
  const [badgeMode, setBadgeMode] = useState<BadgeMode>("unseen");
  const [theme, setTheme] = useState<ThemeMode>("system");
  const [layoutMode, setLayoutMode] = useState<LayoutMode>("list");
  const [customCss, setCustomCss] = useState("");

  const [loading, setLoading] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [offlineBanner, setOfflineBanner] = useState<string | null>(null);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [opmlModalOpen, setOpmlModalOpen] = useState(false);
  const [discoverModalTab, setDiscoverModalTab] = useState<"discover" | "save" | null>(null);
  const [filterRulesModalOpen, setFilterRulesModalOpen] = useState(false);
  const [themeModalOpen, setThemeModalOpen] = useState(false);

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const noteInputRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  // Apply user-defined CSS custom property overrides safely
  useEffect(() => {
    const styleId = "reader-user-custom-css";
    let el = document.getElementById(styleId) as HTMLStyleElement | null;
    if (!customCss.trim()) {
      el?.remove();
      return;
    }
    if (!el) {
      el = document.createElement("style");
      el.id = styleId;
      document.head.appendChild(el);
    }
    el.textContent = customCss.replace(/<\/style/gi, "");
  }, [customCss]);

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
    async (opts?: { view?: ActiveView; collapse?: boolean; q?: string }) => {
      const targetView = opts?.view ?? activeView;
      const targetCollapse = opts?.collapse ?? collapseDuplicates;
      const targetQuery = opts?.q ?? searchQuery;

      setLoading(true);
      try {
        const [fetchedSources, fetchedNodes, fetchedEntries, fetchedRules, prefs, opmlSubs] =
          await Promise.all([
            api.listSources(),
            api.listNodes(),
            api.listEntries(buildEntriesQueryParams(targetView, targetCollapse, targetQuery, 0)),
            api.listFilterRules(),
            api.getPreferences(),
            api.listOpmlSubscriptions(),
          ]);

        const ordered = sortEntriesChronologically(fetchedEntries.entries);
        setSources(fetchedSources);
        setNodes(fetchedNodes);
        setEntries(ordered);
        setHasMore(fetchedEntries.has_more);
        setFilterRules(fetchedRules);
        setOpmlSubscriptions(opmlSubs);
        setBadgeMode(prefs.badge_mode);
        setTheme(prefs.theme_mode);
        setLayoutMode(prefs.layout_mode);
        setCustomCss(prefs.custom_css);
        setOfflineBanner(null);

        await Promise.all([
          storage.putSources(fetchedSources),
          storage.putNodes(fetchedNodes),
          storage.putEntries(ordered),
          storage.setPreferences({
            badgeMode: prefs.badge_mode,
            theme: prefs.theme_mode,
            layoutMode: prefs.layout_mode,
            customCss: prefs.custom_css,
          }),
        ]);
      } catch (err) {
        if (err instanceof ApiClientError) {
          setOfflineBanner(
            `API error (${err.status}): ${err.message}. Check API logs or run npm run db:migrate.`,
          );
        } else {
          setOfflineBanner("Offline cache mode — showing locally cached feeds from IndexedDB.");
        }
        const [cachedSources, cachedNodes, cachedEntries] = await Promise.all([
          storage.getSources(),
          storage.getNodes(),
          storage.getEntries({
            sourceId: targetView.kind === "source" ? targetView.sourceId : null,
            nodeId: targetView.kind === "node" ? targetView.nodeId : null,
            favorite: targetView.kind === "favorites" ? true : undefined,
            readLater: targetView.kind === "read_later" ? true : undefined,
            minRating: targetView.kind === "rated" ? 4 : null,
          }),
        ]);
        setSources(cachedSources);
        setNodes(cachedNodes);
        setEntries(cachedEntries);
      } finally {
        setLoading(false);
      }
    },
    [activeView, collapseDuplicates, searchQuery],
  );

  const handleLoadMore = useCallback(async () => {
    if (loadingMore || !hasMore) return;
    setLoadingMore(true);
    try {
      const page = await api.listEntries(
        buildEntriesQueryParams(activeView, collapseDuplicates, searchQuery, entries.length),
      );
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
  }, [loadingMore, hasMore, activeView, collapseDuplicates, searchQuery, entries.length]);

  // Initial hydrate from IndexedDB, then live refresh
  const initialLoaded = useRef(false);
  useEffect(() => {
    if (initialLoaded.current) return;
    initialLoaded.current = true;
    void (async () => {
      const [prefs, cachedSources, cachedNodes, cachedEntries] = await Promise.all([
        storage.getPreferences(),
        storage.getSources(),
        storage.getNodes(),
        storage.getEntries(),
      ]);
      setBadgeMode(prefs.badgeMode);
      setCollapseDuplicates(prefs.collapseDuplicates);
      setTheme(prefs.theme);
      setLayoutMode(prefs.layoutMode);
      setCustomCss(prefs.customCss);
      if (cachedSources.length > 0) setSources(cachedSources);
      if (cachedNodes.length > 0) setNodes(cachedNodes);
      if (cachedEntries.length > 0) setEntries(cachedEntries);
      await refreshFromServer({
        view: { kind: "master" },
        collapse: prefs.collapseDuplicates,
        q: "",
      });
    })();
  }, [refreshFromServer]);

  // Debounced server-side full-text search refresh
  const searchDebounceInitialized = useRef(false);
  useEffect(() => {
    if (!searchDebounceInitialized.current) {
      searchDebounceInitialized.current = true;
      return;
    }
    const timer = window.setTimeout(() => {
      void refreshFromServer({ q: searchQuery });
    }, 250);
    return () => window.clearTimeout(timer);
  }, [searchQuery, refreshFromServer]);

  const visibleEntries = useMemo(() => {
    return entries.filter((entry) => {
      if (filterMode === "unread" && !entry.unread) return false;
      if (filterMode === "unseen" && !entry.unseen) return false;
      return true;
    });
  }, [entries, filterMode]);

  const selectedEntry = useMemo(
    () => entries.find((e) => e.id === selectedEntryId) ?? null,
    [entries, selectedEntryId],
  );

  const hydrateEntryDetails = useCallback(async (entryId: string) => {
    setLoadingBody(true);
    setSelectedAnnotations([]);
    const cached = await storage.getEntryBody(entryId);
    setSelectedBody(cached ?? null);
    try {
      const [body, notes] = await Promise.all([
        api.getEntryBody(entryId),
        api.listAnnotations(entryId),
      ]);
      setSelectedBody(body);
      setSelectedAnnotations(notes);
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
      void hydrateEntryDetails(entry.id);

      // Opening inline preview transitions unread -> false & unseen -> false (FR-104)
      const { entries: nextList, changed } = applyExplicitReadToList(entries, entry.id);
      if (changed) {
        setEntries(nextList);
        void storage.patchEntryState(entry.id, { unread: false, unseen: false });
        void api.updateEntryState(entry.id, { unread: false }).catch(() => {});
      }
    },
    [entries, hydrateEntryDetails],
  );

  const handleExternalHandoff = useCallback(
    (entry: EntryMetadata) => {
      if (entry.canonical_url) {
        window.open(entry.canonical_url, "_blank", "noopener,noreferrer");
      }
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

  const handleToggleReadLater = useCallback((entry: EntryMetadata) => {
    const nextReadLater = !entry.read_later;
    setEntries((prev) =>
      prev.map((item) => (item.id === entry.id ? { ...item, read_later: nextReadLater } : item)),
    );
    void storage.patchEntryState(entry.id, { read_later: nextReadLater });
    void api.updateEntryState(entry.id, { read_later: nextReadLater }).catch(() => {});
  }, []);

  const handleSetRating = useCallback((entry: EntryMetadata, rating: number | null) => {
    setEntries((prev) => prev.map((item) => (item.id === entry.id ? { ...item, rating } : item)));
    void storage.patchEntryState(entry.id, { rating });
    void api.updateEntryState(entry.id, { rating }).catch(() => {});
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

  const handleSavePreferences = useCallback(
    async (patch: {
      badge_mode?: BadgeMode;
      theme_mode?: ThemeMode;
      layout_mode?: LayoutMode;
      custom_css?: string;
    }) => {
      if (patch.badge_mode) setBadgeMode(patch.badge_mode);
      if (patch.theme_mode) setTheme(patch.theme_mode);
      if (patch.layout_mode) setLayoutMode(patch.layout_mode);
      if (patch.custom_css !== undefined) setCustomCss(patch.custom_css);

      await storage.setPreferences({
        ...(patch.badge_mode ? { badgeMode: patch.badge_mode } : {}),
        ...(patch.theme_mode ? { theme: patch.theme_mode } : {}),
        ...(patch.layout_mode ? { layoutMode: patch.layout_mode } : {}),
        ...(patch.custom_css !== undefined ? { customCss: patch.custom_css } : {}),
      });
      await api.updatePreferences(patch).catch(() => {});
    },
    [],
  );

  // Keyboard shortcuts: J/K nav, M read, S star, L read later, V open, / search, N notes, 1-5/0 rating
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const isEditable =
        target !== null &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable);

      if (event.key === "Escape") {
        setDiscoverModalTab(null);
        setFilterRulesModalOpen(false);
        setThemeModalOpen(false);
        setOpmlModalOpen(false);
        return;
      }

      const action = resolveKeyboardShortcut(event.key, {
        isEditableTarget: isEditable,
        hasModifier: event.metaKey || event.ctrlKey || event.altKey,
      });

      if (!action) return;

      if (action === "focus_search") {
        event.preventDefault();
        searchInputRef.current?.focus();
        return;
      }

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
      } else if (action === "toggle_read_later") {
        event.preventDefault();
        handleToggleReadLater(selectedEntry);
      } else if (action === "open_external") {
        event.preventDefault();
        handleExternalHandoff(selectedEntry);
      } else if (action === "focus_notes") {
        event.preventDefault();
        noteInputRef.current?.focus();
      } else if (action === "clear_rating") {
        event.preventDefault();
        handleSetRating(selectedEntry, null);
      } else if (action.startsWith("rate_")) {
        event.preventDefault();
        const rating = Number(action.slice(5));
        handleSetRating(selectedEntry, rating);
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
    handleToggleReadLater,
    handleExternalHandoff,
    handleSetRating,
  ]);

  const sourcesWithLiveCounts = useMemo(() => {
    return sources.map((source) => {
      const counts = badgeSummary.by_source[source.id];
      return {
        ...source,
        unseen_count:
          activeView.kind === "master" && counts ? counts.unseen_count : (source.unseen_count ?? 0),
        unread_count:
          activeView.kind === "master" && counts ? counts.unread_count : (source.unread_count ?? 0),
      };
    });
  }, [sources, badgeSummary.by_source, activeView.kind]);

  const headerTitle = useMemo(() => {
    if (activeView.kind === "favorites") return "Favorites";
    if (activeView.kind === "read_later") return "Read Later";
    if (activeView.kind === "rated") return "Top Rated (4★+)";
    if (activeView.kind === "node") {
      const found = nodes.find((n) => n.id === activeView.nodeId);
      return found ? `#${found.name}` : "Topic";
    }
    if (activeView.kind === "source") {
      return sources.find((s) => s.id === activeView.sourceId)?.title ?? "Feed";
    }
    return "Master Feed";
  }, [activeView, nodes, sources]);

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
          nodes={nodes}
          activeView={activeView}
          badgeMode={badgeMode}
          unseenTotal={badgeSummary.unseen_total}
          unreadTotal={badgeSummary.unread_total}
          theme={theme}
          isOpenMobile={mobileSidebarOpen}
          onCloseMobile={() => setMobileSidebarOpen(false)}
          onSelectView={(view) => {
            setActiveView(view);
            setSelectedEntryId(null);
            void refreshFromServer({ view });
          }}
          onAddFeed={async (feedUrl) => {
            const res = await api.createSource({
              feed_url: feedUrl,
              exclude_shorts: true,
              poll_strategy: "feed",
              poll_now: true,
            });
            await refreshFromServer();
            if (res.poll?.status === "error" && res.poll.error_message) {
              throw new Error(res.poll.error_message);
            }
          }}
          onCreateNode={async (name, kind) => {
            await api.createNode({ name, kind });
            await refreshFromServer();
          }}
          onDeleteNode={async (nodeId) => {
            await api.deleteNode(nodeId);
            await storage.deleteNode(nodeId);
            const nextView: ActiveView =
              activeView.kind === "node" && activeView.nodeId === nodeId
                ? { kind: "master" }
                : activeView;
            setActiveView(nextView);
            await refreshFromServer({ view: nextView });
          }}
          onToggleSourceNode={async (sourceId, nodeId, attached) => {
            if (attached) {
              await api.detachSourceNode(sourceId, nodeId);
            } else {
              await api.attachSourceNode(sourceId, nodeId);
            }
            await refreshFromServer();
          }}
          onRefreshSource={async (sourceId) => {
            await api.refreshSource(sourceId);
            await refreshFromServer();
          }}
          onDeleteSource={async (sourceId) => {
            await api.deleteSource(sourceId);
            await storage.deleteSource(sourceId);
            const nextView: ActiveView =
              activeView.kind === "source" && activeView.sourceId === sourceId
                ? { kind: "master" }
                : activeView;
            setActiveView(nextView);
            await refreshFromServer({ view: nextView });
          }}
          onToggleBadgeMode={(mode) => handleSavePreferences({ badge_mode: mode })}
          onCycleTheme={() => {
            const nextTheme: ThemeMode =
              theme === "system" ? "dark" : theme === "dark" ? "light" : "system";
            void handleSavePreferences({ theme_mode: nextTheme });
          }}
          onOpenDiscoverModal={(tab) => setDiscoverModalTab(tab)}
          onOpenFilterRulesModal={() => setFilterRulesModalOpen(true)}
          onOpenThemeModal={() => setThemeModalOpen(true)}
          onOpenOpmlModal={() => setOpmlModalOpen(true)}
        />

        <EntryList
          entries={visibleEntries}
          nodes={nodes}
          selectedEntryId={selectedEntryId}
          filterMode={filterMode}
          layoutMode={layoutMode}
          searchQuery={searchQuery}
          searchInputRef={searchInputRef}
          collapseDuplicates={collapseDuplicates}
          loading={loading}
          hasMore={hasMore}
          loadingMore={loadingMore}
          headerTitle={headerTitle}
          activeBadgeCount={badgeSummary.active_count}
          badgeLabel={badgeMode}
          onOpenMobileSidebar={() => setMobileSidebarOpen(true)}
          onChangeFilterMode={setFilterMode}
          onChangeLayoutMode={(mode) => void handleSavePreferences({ layout_mode: mode })}
          onChangeSearchQuery={setSearchQuery}
          onToggleCollapseDuplicates={() => {
            const next = !collapseDuplicates;
            setCollapseDuplicates(next);
            void storage.setPreferences({ collapseDuplicates: next });
            void refreshFromServer({ collapse: next });
          }}
          onRefreshAll={async () => {
            await Promise.all(
              sources
                .filter((s) => Boolean(s.feed_url))
                .map((s) => api.refreshSource(s.id).catch(() => {})),
            );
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
          nodes={nodes}
          annotations={selectedAnnotations}
          loadingBody={loadingBody}
          noteInputRef={noteInputRef}
          onCloseMobile={() => setSelectedEntryId(null)}
          onExternalHandoff={handleExternalHandoff}
          onToggleRead={handleToggleRead}
          onToggleFavorite={handleToggleFavorite}
          onToggleReadLater={handleToggleReadLater}
          onSetRating={handleSetRating}
          onToggleEntryNode={async (entry, nodeId, attached) => {
            const res = attached
              ? await api.detachEntryNode(entry.id, nodeId)
              : await api.attachEntryNode(entry.id, nodeId);
            setEntries((prev) =>
              prev.map((item) =>
                item.id === entry.id ? { ...item, node_ids: res.node_ids } : item,
              ),
            );
            void storage.patchEntryState(entry.id, { node_ids: res.node_ids });
            const updatedNodes = await api.listNodes().catch(() => null);
            if (updatedNodes) setNodes(updatedNodes);
          }}
          onQuickCreateNodeAndAttach={async (entry, name) => {
            const created = await api.createNode({ name, kind: "tag" });
            const res = await api.attachEntryNode(entry.id, created.id);
            setEntries((prev) =>
              prev.map((item) =>
                item.id === entry.id ? { ...item, node_ids: res.node_ids } : item,
              ),
            );
            void storage.patchEntryState(entry.id, { node_ids: res.node_ids });
            const updatedNodes = await api.listNodes().catch(() => null);
            if (updatedNodes) setNodes(updatedNodes);
          }}
          onCreateAnnotation={async (entryId, input) => {
            const created = await api.createAnnotation(entryId, input);
            setSelectedAnnotations((prev) => [...prev, created]);
            setEntries((prev) =>
              prev.map((item) =>
                item.id === entryId
                  ? { ...item, annotation_count: (item.annotation_count ?? 0) + 1 }
                  : item,
              ),
            );
          }}
          onUpdateAnnotation={async (annotationId, input) => {
            const updated = await api.updateAnnotation(annotationId, input);
            setSelectedAnnotations((prev) =>
              prev.map((item) => (item.id === annotationId ? updated : item)),
            );
          }}
          onDeleteAnnotation={async (annotationId, entryId) => {
            await api.deleteAnnotation(annotationId);
            setSelectedAnnotations((prev) => prev.filter((item) => item.id !== annotationId));
            setEntries((prev) =>
              prev.map((item) =>
                item.id === entryId
                  ? {
                      ...item,
                      annotation_count: Math.max(0, (item.annotation_count ?? 1) - 1),
                    }
                  : item,
              ),
            );
          }}
        />
      </div>

      <DiscoverSaveModal
        isOpen={discoverModalTab !== null}
        initialTab={discoverModalTab ?? "discover"}
        nodes={nodes}
        onClose={() => setDiscoverModalTab(null)}
        onDiscover={async (url) => {
          const res = await api.discoverSources(url);
          return res.candidates;
        }}
        onSubscribeCandidate={async (candidate, nodeIds) => {
          await api.createSource({
            feed_url: candidate.feed_url,
            title: candidate.title,
            exclude_shorts: true,
            poll_strategy: candidate.poll_strategy,
            node_ids: nodeIds,
            poll_now: true,
          });
          await refreshFromServer();
        }}
        onSaveUrl={async (input) => {
          await api.saveUrl({
            url: input.url,
            ...(input.title ? { title: input.title } : {}),
            node_ids: input.nodeIds,
            read_later: input.readLater,
            ...(input.noteMarkdown ? { note_markdown: input.noteMarkdown } : {}),
          });
          await refreshFromServer();
        }}
        onIssueIngestToken={async (name) => {
          const res = await api.createToken({ name, scopes: ["ingest:write"] });
          return res.token;
        }}
      />

      <FilterRulesModal
        isOpen={filterRulesModalOpen}
        rules={filterRules}
        sources={sources}
        onClose={() => setFilterRulesModalOpen(false)}
        onCreateRule={async (input) => {
          await api.createFilterRule(input);
          await refreshFromServer();
        }}
        onDeleteRule={async (ruleId) => {
          await api.deleteFilterRule(ruleId);
          await refreshFromServer();
        }}
      />

      <ThemeModal
        isOpen={themeModalOpen}
        theme={theme}
        layoutMode={layoutMode}
        customCss={customCss}
        onClose={() => setThemeModalOpen(false)}
        onSavePreferences={handleSavePreferences}
      />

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
