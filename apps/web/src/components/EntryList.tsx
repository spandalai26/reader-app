import type { EntryMetadata } from "@reader/core";
import { useEffect, useRef } from "react";
import { formatRelativeTime } from "../reader-logic.ts";

export type EntryFilterMode = "all" | "unread" | "unseen";

interface EntryListProps {
  entries: EntryMetadata[];
  selectedEntryId: string | null;
  filterMode: EntryFilterMode;
  collapseDuplicates: boolean;
  loading: boolean;
  hasMore: boolean;
  loadingMore: boolean;
  headerTitle: string;
  activeBadgeCount: number;
  badgeLabel: string;
  onOpenMobileSidebar: () => void;
  onChangeFilterMode: (mode: EntryFilterMode) => void;
  onToggleCollapseDuplicates: () => void;
  onRefreshAll: () => Promise<void>;
  onLoadMore: () => Promise<void>;
  onSelectEntry: (entry: EntryMetadata) => void;
  onExternalHandoff: (entry: EntryMetadata) => void;
  onToggleRead: (entry: EntryMetadata) => void;
  onEntriesScrolledPast: (entryIds: string[]) => void;
}

export function EntryList({
  entries,
  selectedEntryId,
  filterMode,
  collapseDuplicates,
  loading,
  hasMore,
  loadingMore,
  headerTitle,
  activeBadgeCount,
  badgeLabel,
  onOpenMobileSidebar,
  onChangeFilterMode,
  onToggleCollapseDuplicates,
  onRefreshAll,
  onLoadMore,
  onSelectEntry,
  onExternalHandoff,
  onToggleRead,
  onEntriesScrolledPast,
}: EntryListProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const itemRefs = useRef<Map<string, HTMLElement>>(new Map());
  const seenVisibleIds = useRef<Set<string>>(new Set());
  const pendingSeenBatch = useRef<Set<string>>(new Set());
  const flushTimer = useRef<number | null>(null);

  // Viewport scroll-past observer (FR-104):
  // Marks an entry unseen -> false ONLY once it has entered and then scrolled past the top edge.
  useEffect(() => {
    const root = scrollRef.current;
    if (!root || typeof IntersectionObserver === "undefined" || entries.length === 0) {
      return;
    }

    const flushBatch = () => {
      if (pendingSeenBatch.current.size === 0) {
        return;
      }
      const batch = Array.from(pendingSeenBatch.current);
      pendingSeenBatch.current.clear();
      onEntriesScrolledPast(batch);
    };

    const scheduleFlush = () => {
      if (flushTimer.current !== null) {
        window.clearTimeout(flushTimer.current);
      }
      flushTimer.current = window.setTimeout(flushBatch, 250);
    };

    const observer = new IntersectionObserver(
      (observerEntries) => {
        const rootTop = root.getBoundingClientRect().top;
        for (const item of observerEntries) {
          const entryId = item.target.getAttribute("data-entry-id");
          const isUnseen = item.target.getAttribute("data-unseen") === "true";
          if (!entryId || !isUnseen) {
            continue;
          }
          if (item.isIntersecting) {
            seenVisibleIds.current.add(entryId);
          } else if (
            seenVisibleIds.current.has(entryId) &&
            item.boundingClientRect.bottom <= rootTop + 12
          ) {
            seenVisibleIds.current.delete(entryId);
            pendingSeenBatch.current.add(entryId);
            scheduleFlush();
          }
        }
      },
      { root, threshold: 0.1 },
    );

    for (const entry of entries) {
      const el = itemRefs.current.get(entry.id);
      if (el) {
        observer.observe(el);
      }
    }

    return () => {
      observer.disconnect();
      if (flushTimer.current !== null) {
        window.clearTimeout(flushTimer.current);
      }
    };
  }, [entries, onEntriesScrolledPast]);

  return (
    <section
      className="flex h-full min-w-0 flex-1 flex-col border-r lg:max-w-md xl:max-w-lg"
      style={{
        backgroundColor: "var(--bg-primary)",
        borderColor: "var(--border-subtle)",
      }}
    >
      {/* Top Toolbar */}
      <header
        className="flex flex-col gap-2 border-b px-3 py-2.5"
        style={{
          backgroundColor: "var(--bg-surface)",
          borderColor: "var(--border-subtle)",
          paddingTop: "calc(0.625rem + var(--safe-area-top))",
        }}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <button
              type="button"
              onClick={onOpenMobileSidebar}
              aria-label="Open feeds menu"
              className="rounded-md border px-2 py-1 text-sm lg:hidden"
              style={{
                borderColor: "var(--border-subtle)",
                color: "var(--text-primary)",
              }}
            >
              ☰
            </button>
            <h1 className="truncate text-base font-semibold">{headerTitle}</h1>
            {activeBadgeCount > 0 && (
              <span
                className="shrink-0 rounded-full px-2 py-0.5 text-xs font-medium"
                style={{ backgroundColor: "var(--accent)", color: "var(--accent-contrast)" }}
                title={`${activeBadgeCount} ${badgeLabel}`}
              >
                {activeBadgeCount}
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={() => void onRefreshAll()}
            disabled={loading}
            className="shrink-0 rounded-md border px-2.5 py-1 text-xs font-medium disabled:opacity-50"
            style={{
              backgroundColor: "var(--bg-elevated)",
              borderColor: "var(--border-subtle)",
              color: "var(--text-primary)",
            }}
          >
            {loading ? "Syncing…" : "Refresh"}
          </button>
        </div>

        {/* Chronological filters & duplicate cluster toggle */}
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <div
            className="inline-flex rounded-md p-0.5"
            style={{ backgroundColor: "var(--bg-elevated)" }}
          >
            {(["all", "unread", "unseen"] as const).map((mode) => (
              <button
                key={mode}
                type="button"
                onClick={() => onChangeFilterMode(mode)}
                className="rounded px-2.5 py-1 font-medium capitalize"
                style={
                  filterMode === mode
                    ? { backgroundColor: "var(--bg-surface)", color: "var(--text-primary)" }
                    : { color: "var(--text-secondary)" }
                }
              >
                {mode}
              </button>
            ))}
          </div>

          <label
            className="inline-flex cursor-pointer items-center gap-1.5 select-none"
            style={{ color: "var(--text-secondary)" }}
          >
            <input
              type="checkbox"
              checked={collapseDuplicates}
              onChange={onToggleCollapseDuplicates}
              className="accent-sky-600"
            />
            <span>Cluster duplicates</span>
          </label>
        </div>
      </header>

      {/* Reverse-Chronological Entries Stream */}
      <div ref={scrollRef} className="flex-1 overflow-y-auto">
        {entries.length === 0 ? (
          <div className="p-6 text-center text-sm" style={{ color: "var(--text-muted)" }}>
            {loading
              ? "Loading chronological stream…"
              : "No entries match this view. Subscribe to a feed or import an OPML file to start reading."}
          </div>
        ) : (
          <ul className="divide-y" style={{ borderColor: "var(--border-subtle)" }}>
            {entries.map((entry) => {
              const isSelected = entry.id === selectedEntryId;
              return (
                <li
                  key={entry.id}
                  data-entry-id={entry.id}
                  data-unseen={entry.unseen ? "true" : "false"}
                  ref={(el) => {
                    if (el) {
                      itemRefs.current.set(entry.id, el);
                    } else {
                      itemRefs.current.delete(entry.id);
                    }
                  }}
                  className="transition-colors"
                  style={{
                    backgroundColor: isSelected ? "var(--bg-selected)" : "var(--bg-surface)",
                    borderColor: "var(--border-subtle)",
                  }}
                >
                  <div className="flex flex-col gap-1.5 px-3.5 py-3">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <div className="flex min-w-0 items-center gap-1.5">
                        {entry.unseen ? (
                          <span
                            className="inline-block h-2 w-2 shrink-0 rounded-full"
                            style={{ backgroundColor: "var(--unseen-dot)" }}
                            title="Unseen & Unread"
                          />
                        ) : entry.unread ? (
                          <span
                            className="inline-block h-2 w-2 shrink-0 rounded-full border"
                            style={{ borderColor: "var(--unread-dot)" }}
                            title="Seen, still Unread"
                          />
                        ) : null}
                        <span
                          className="truncate font-medium"
                          style={{ color: "var(--text-secondary)" }}
                        >
                          {entry.source_title ?? "Feed"}
                        </span>
                        {entry.duplicate_count && entry.duplicate_count > 0 ? (
                          <span
                            className="shrink-0 rounded px-1.5 py-0.2 text-[10px] font-medium"
                            style={{
                              backgroundColor: "var(--bg-elevated)",
                              color: "var(--text-muted)",
                            }}
                          >
                            +{entry.duplicate_count} dup
                          </span>
                        ) : null}
                      </div>
                      <time
                        dateTime={entry.published_at}
                        className="shrink-0 text-[11px]"
                        style={{ color: "var(--text-muted)" }}
                      >
                        {formatRelativeTime(entry.published_at)}
                      </time>
                    </div>

                    <button
                      type="button"
                      onClick={() => onSelectEntry(entry)}
                      className="text-left"
                    >
                      <h2
                        className={`text-sm leading-snug ${
                          entry.unread ? "font-semibold" : "font-normal"
                        }`}
                        style={{
                          color: entry.unread ? "var(--text-primary)" : "var(--text-muted)",
                        }}
                      >
                        {entry.title}
                      </h2>
                      {entry.summary && (
                        <p
                          className="mt-1 line-clamp-2 text-xs leading-relaxed"
                          style={{ color: "var(--text-secondary)" }}
                        >
                          {entry.summary}
                        </p>
                      )}
                    </button>

                    <div className="mt-0.5 flex items-center justify-between gap-2 text-xs">
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => onToggleRead(entry)}
                          className="rounded px-1.5 py-0.5 font-medium"
                          style={{
                            backgroundColor: "var(--bg-elevated)",
                            color: "var(--text-secondary)",
                          }}
                        >
                          {entry.unread ? "Mark read" : "Mark unread"}
                        </button>
                        {entry.media_type === "podcast" && (
                          <span
                            className="rounded px-1.5 py-0.5 text-[11px]"
                            style={{
                              backgroundColor: "var(--bg-elevated)",
                              color: "var(--text-secondary)",
                            }}
                          >
                            Podcast
                          </span>
                        )}
                      </div>

                      {entry.canonical_url && (
                        <button
                          type="button"
                          onClick={() => onExternalHandoff(entry)}
                          className="inline-flex items-center gap-1 rounded px-2 py-0.5 font-medium"
                          style={{ color: "var(--accent)" }}
                          title="Open original link in browser and mark read (V)"
                        >
                          Open ↗
                        </button>
                      )}
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        )}

        {hasMore && (
          <div className="p-3 text-center">
            <button
              type="button"
              disabled={loadingMore}
              onClick={() => void onLoadMore()}
              className="w-full rounded-lg border px-3 py-2 text-xs font-semibold disabled:opacity-50"
              style={{
                backgroundColor: "var(--bg-elevated)",
                borderColor: "var(--border-subtle)",
                color: "var(--text-primary)",
              }}
            >
              {loadingMore ? "Loading older entries…" : "Load more entries"}
            </button>
          </div>
        )}
      </div>

      {/* Keyboard hints footer (desktop) */}
      <div
        className="hidden items-center justify-between border-t px-3 py-1.5 text-[11px] lg:flex"
        style={{
          backgroundColor: "var(--bg-surface)",
          borderColor: "var(--border-subtle)",
          color: "var(--text-muted)",
        }}
      >
        <span>Chronological (newest first)</span>
        <span>J/K nav · M read · S star · V open</span>
      </div>
    </section>
  );
}
