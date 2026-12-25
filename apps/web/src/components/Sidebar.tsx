import type { BadgeMode, SourceItem } from "@reader/core";
import type React from "react";
import { useState } from "react";

interface SidebarProps {
  sources: SourceItem[];
  selectedSourceId: string | null;
  badgeMode: BadgeMode;
  unseenTotal: number;
  unreadTotal: number;
  theme: "light" | "dark" | "system";
  isOpenMobile: boolean;
  onCloseMobile: () => void;
  onSelectSource: (sourceId: string | null) => void;
  onAddFeed: (feedUrl: string) => Promise<void>;
  onRefreshSource: (sourceId: string) => Promise<void>;
  onDeleteSource: (sourceId: string) => Promise<void>;
  onToggleBadgeMode: (mode: BadgeMode) => Promise<void>;
  onCycleTheme: () => void;
  onOpenOpmlModal: () => void;
}

export function Sidebar({
  sources,
  selectedSourceId,
  badgeMode,
  unseenTotal,
  unreadTotal,
  theme,
  isOpenMobile,
  onCloseMobile,
  onSelectSource,
  onAddFeed,
  onRefreshSource,
  onDeleteSource,
  onToggleBadgeMode,
  onCycleTheme,
  onOpenOpmlModal,
}: SidebarProps) {
  const [feedUrl, setFeedUrl] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const activeTotal = badgeMode === "unread" ? unreadTotal : unseenTotal;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = feedUrl.trim();
    if (!trimmed) {
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await onAddFeed(trimmed);
      setFeedUrl("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to subscribe to feed");
    } finally {
      setSubmitting(false);
    }
  };

  const content = (
    <aside
      className="flex h-full w-72 max-w-[85vw] flex-col border-r"
      style={{
        backgroundColor: "var(--bg-surface)",
        borderColor: "var(--border-subtle)",
        paddingTop: "var(--safe-area-top)",
        paddingBottom: "var(--safe-area-bottom)",
      }}
    >
      <div
        className="flex items-center justify-between border-b px-4 py-3"
        style={{ borderColor: "var(--border-subtle)" }}
      >
        <div className="flex items-center gap-2">
          <span
            className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-sm font-bold"
            style={{ backgroundColor: "var(--accent)", color: "var(--accent-contrast)" }}
          >
            R
          </span>
          <span className="text-base font-semibold tracking-tight">Reader</span>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={onCycleTheme}
            title={`Theme: ${theme}`}
            className="rounded-md px-2 py-1 text-xs font-medium"
            style={{ backgroundColor: "var(--bg-elevated)", color: "var(--text-secondary)" }}
          >
            {theme === "dark" ? "Dark" : theme === "light" ? "Light" : "Auto"}
          </button>
          <button
            type="button"
            onClick={onCloseMobile}
            className="rounded-md px-2 py-1 text-sm lg:hidden"
            style={{ color: "var(--text-secondary)" }}
            aria-label="Close sidebar"
          >
            ✕
          </button>
        </div>
      </div>

      {/* Add feed form */}
      <form
        onSubmit={handleSubmit}
        className="border-b p-3"
        style={{ borderColor: "var(--border-subtle)" }}
      >
        <label
          htmlFor="subscribe-feed-url"
          className="mb-1.5 block text-xs font-medium"
          style={{ color: "var(--text-muted)" }}
        >
          Subscribe to RSS / Atom / JSON Feed
        </label>
        <div className="flex gap-1.5">
          <input
            id="subscribe-feed-url"
            type="url"
            required
            placeholder="https://example.com/feed.xml"
            value={feedUrl}
            onChange={(e) => setFeedUrl(e.target.value)}
            className="min-w-0 flex-1 rounded-md border px-2.5 py-1.5 text-sm outline-none"
            style={{
              backgroundColor: "var(--bg-primary)",
              borderColor: "var(--border-subtle)",
              color: "var(--text-primary)",
            }}
          />
          <button
            type="submit"
            disabled={submitting}
            className="shrink-0 rounded-md px-3 py-1.5 text-sm font-medium disabled:opacity-50"
            style={{ backgroundColor: "var(--accent)", color: "var(--accent-contrast)" }}
          >
            {submitting ? "…" : "Add"}
          </button>
        </div>
        {error && (
          <p className="mt-1.5 text-xs" style={{ color: "var(--danger)" }}>
            {error}
          </p>
        )}
      </form>

      {/* Badge mode toggle */}
      <div
        className="flex items-center justify-between border-b px-3 py-2 text-xs"
        style={{ borderColor: "var(--border-subtle)", color: "var(--text-secondary)" }}
      >
        <span>Badge counts</span>
        <div
          className="inline-flex rounded-md p-0.5"
          style={{ backgroundColor: "var(--bg-elevated)" }}
        >
          <button
            type="button"
            onClick={() => void onToggleBadgeMode("unseen")}
            className="rounded px-2 py-0.5 font-medium"
            style={
              badgeMode === "unseen"
                ? { backgroundColor: "var(--accent)", color: "var(--accent-contrast)" }
                : { color: "var(--text-secondary)" }
            }
          >
            Unseen ({unseenTotal})
          </button>
          <button
            type="button"
            onClick={() => void onToggleBadgeMode("unread")}
            className="rounded px-2 py-0.5 font-medium"
            style={
              badgeMode === "unread"
                ? { backgroundColor: "var(--accent)", color: "var(--accent-contrast)" }
                : { color: "var(--text-secondary)" }
            }
          >
            Unread ({unreadTotal})
          </button>
        </div>
      </div>

      {/* Master Feed + Feeds List */}
      <nav className="flex-1 overflow-y-auto p-2" aria-label="Feeds">
        <button
          type="button"
          onClick={() => {
            onSelectSource(null);
            onCloseMobile();
          }}
          className="mb-2 flex w-full items-center justify-between rounded-lg px-3 py-2 text-left text-sm font-semibold transition-colors"
          style={{
            backgroundColor: selectedSourceId === null ? "var(--bg-selected)" : "transparent",
            color: "var(--text-primary)",
          }}
        >
          <span>Master Feed</span>
          {activeTotal > 0 && (
            <span
              className="rounded-full px-2 py-0.5 text-xs font-semibold"
              style={{ backgroundColor: "var(--accent)", color: "var(--accent-contrast)" }}
            >
              {activeTotal}
            </span>
          )}
        </button>

        <div
          className="mb-1 px-3 text-[11px] font-semibold tracking-wider uppercase"
          style={{ color: "var(--text-muted)" }}
        >
          Subscriptions ({sources.length})
        </div>

        {sources.length === 0 ? (
          <p className="px-3 py-2 text-xs" style={{ color: "var(--text-muted)" }}>
            No feeds yet. Add a feed URL above or import an OPML file.
          </p>
        ) : (
          <ul className="space-y-0.5">
            {sources.map((source) => {
              const count =
                badgeMode === "unread" ? (source.unread_count ?? 0) : (source.unseen_count ?? 0);
              const isSelected = selectedSourceId === source.id;
              return (
                <li key={source.id} className="group flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => {
                      onSelectSource(source.id);
                      onCloseMobile();
                    }}
                    className="flex min-w-0 flex-1 items-center justify-between rounded-lg px-3 py-1.5 text-left text-sm transition-colors"
                    style={{
                      backgroundColor: isSelected ? "var(--bg-selected)" : "transparent",
                      color: "var(--text-primary)",
                    }}
                  >
                    <span className="truncate">{source.title}</span>
                    {count > 0 && (
                      <span
                        className="ml-2 shrink-0 rounded-full px-1.5 py-0.5 text-xs font-medium"
                        style={{
                          backgroundColor: "var(--bg-elevated)",
                          color: "var(--text-secondary)",
                        }}
                      >
                        {count}
                      </span>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => void onRefreshSource(source.id)}
                    title="Refresh feed"
                    aria-label={`Refresh ${source.title}`}
                    className="rounded p-1 text-xs opacity-60 hover:opacity-100"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    ↻
                  </button>
                  <button
                    type="button"
                    onClick={() => void onDeleteSource(source.id)}
                    title="Unsubscribe"
                    aria-label={`Unsubscribe ${source.title}`}
                    className="rounded p-1 text-xs opacity-60 hover:opacity-100"
                    style={{ color: "var(--danger)" }}
                  >
                    ×
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </nav>

      {/* OPML & Zero-Lock-In Export Footer */}
      <div className="border-t p-3" style={{ borderColor: "var(--border-subtle)" }}>
        <button
          type="button"
          onClick={onOpenOpmlModal}
          className="w-full rounded-lg border px-3 py-2 text-sm font-medium transition-colors"
          style={{
            backgroundColor: "var(--bg-elevated)",
            borderColor: "var(--border-subtle)",
            color: "var(--text-primary)",
          }}
        >
          OPML, Live Sync &amp; Exports
        </button>
      </div>
    </aside>
  );

  return (
    <>
      {/* Desktop persistent sidebar */}
      <div className="hidden h-full shrink-0 lg:block">{content}</div>

      {/* Mobile slide-over drawer */}
      {isOpenMobile && (
        <div className="fixed inset-0 z-40 flex lg:hidden">
          <div className="relative z-50 h-full">{content}</div>
          <button
            type="button"
            aria-label="Close sidebar overlay"
            className="flex-1 bg-black/50"
            onClick={onCloseMobile}
          />
        </div>
      )}
    </>
  );
}
