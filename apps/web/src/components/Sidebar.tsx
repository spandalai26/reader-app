import type { BadgeMode, NodeItem, SourceItem, ThemeMode } from "@reader/core";
import type React from "react";
import { useState } from "react";

export type ActiveView =
  | { kind: "master" }
  | { kind: "favorites" }
  | { kind: "read_later" }
  | { kind: "rated" }
  | { kind: "node"; nodeId: string }
  | { kind: "source"; sourceId: string };

interface SidebarProps {
  sources: SourceItem[];
  nodes: NodeItem[];
  activeView: ActiveView;
  badgeMode: BadgeMode;
  unseenTotal: number;
  unreadTotal: number;
  theme: ThemeMode;
  isOpenMobile: boolean;
  onCloseMobile: () => void;
  onSelectView: (view: ActiveView) => void;
  onAddFeed: (feedUrl: string) => Promise<void>;
  onCreateNode: (name: string, kind: "tag" | "folder") => Promise<void>;
  onDeleteNode: (nodeId: string) => Promise<void>;
  onToggleSourceNode: (sourceId: string, nodeId: string, attached: boolean) => Promise<void>;
  onRefreshSource: (sourceId: string) => Promise<void>;
  onDeleteSource: (sourceId: string) => Promise<void>;
  onToggleBadgeMode: (mode: BadgeMode) => Promise<void>;
  onCycleTheme: () => void;
  onOpenDiscoverModal: (tab: "discover" | "save") => void;
  onOpenFilterRulesModal: () => void;
  onOpenThemeModal: () => void;
  onOpenOpmlModal: () => void;
}

export function Sidebar({
  sources,
  nodes,
  activeView,
  badgeMode,
  unseenTotal,
  unreadTotal,
  theme,
  isOpenMobile,
  onCloseMobile,
  onSelectView,
  onAddFeed,
  onCreateNode,
  onDeleteNode,
  onToggleSourceNode,
  onRefreshSource,
  onDeleteSource,
  onToggleBadgeMode,
  onCycleTheme,
  onOpenDiscoverModal,
  onOpenFilterRulesModal,
  onOpenThemeModal,
  onOpenOpmlModal,
}: SidebarProps) {
  const [feedUrl, setFeedUrl] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [newNodeName, setNewNodeName] = useState("");
  const [newNodeKind, setNewNodeKind] = useState<"tag" | "folder">("tag");
  const [creatingNode, setCreatingNode] = useState(false);
  const [editingSourceTagsId, setEditingSourceTagsId] = useState<string | null>(null);

  const activeTotal = badgeMode === "unread" ? unreadTotal : unseenTotal;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = feedUrl.trim();
    if (!trimmed) return;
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

  const handleCreateNode = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newNodeName.trim();
    if (!trimmed) return;
    setCreatingNode(true);
    setError(null);
    try {
      await onCreateNode(trimmed, newNodeKind);
      setNewNodeName("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create topic");
    } finally {
      setCreatingNode(false);
    }
  };

  const selectAndClose = (view: ActiveView) => {
    onSelectView(view);
    onCloseMobile();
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

      {/* Add feed / Discover / Save Link actions */}
      <div className="border-b p-3 space-y-2" style={{ borderColor: "var(--border-subtle)" }}>
        <form onSubmit={handleSubmit}>
          <label
            htmlFor="subscribe-feed-url"
            className="mb-1 block text-xs font-medium"
            style={{ color: "var(--text-muted)" }}
          >
            Quick Subscribe (Feed URL)
          </label>
          <div className="flex gap-1.5">
            <input
              id="subscribe-feed-url"
              type="url"
              required
              placeholder="https://example.com/feed.xml"
              value={feedUrl}
              onChange={(e) => setFeedUrl(e.target.value)}
              className="min-w-0 flex-1 rounded-md border px-2 py-1.5 text-xs outline-none"
              style={{
                backgroundColor: "var(--bg-primary)",
                borderColor: "var(--border-subtle)",
                color: "var(--text-primary)",
              }}
            />
            <button
              type="submit"
              disabled={submitting}
              className="shrink-0 rounded-md px-2.5 py-1.5 text-xs font-medium disabled:opacity-50"
              style={{ backgroundColor: "var(--accent)", color: "var(--accent-contrast)" }}
            >
              {submitting ? "…" : "Add"}
            </button>
          </div>
        </form>

        <div className="grid grid-cols-2 gap-1.5">
          <button
            type="button"
            onClick={() => onOpenDiscoverModal("discover")}
            className="rounded-md border px-2 py-1 text-xs font-medium"
            style={{
              backgroundColor: "var(--bg-elevated)",
              borderColor: "var(--border-subtle)",
              color: "var(--text-primary)",
            }}
          >
            + Discover
          </button>
          <button
            type="button"
            onClick={() => onOpenDiscoverModal("save")}
            className="rounded-md border px-2 py-1 text-xs font-medium"
            style={{
              backgroundColor: "var(--bg-elevated)",
              borderColor: "var(--border-subtle)",
              color: "var(--text-primary)",
            }}
          >
            + Save URL
          </button>
        </div>

        {error && (
          <p className="text-xs" style={{ color: "var(--danger)" }}>
            {error}
          </p>
        )}
      </div>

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

      {/* Navigation: Virtual Views, Graph Nodes, Subscriptions */}
      <nav className="flex-1 overflow-y-auto p-2 space-y-4" aria-label="Feeds and Views">
        {/* Virtual Views */}
        <div className="space-y-0.5">
          <button
            type="button"
            onClick={() => selectAndClose({ kind: "master" })}
            className="flex w-full items-center justify-between rounded-lg px-3 py-1.5 text-left text-sm font-semibold transition-colors"
            style={{
              backgroundColor: activeView.kind === "master" ? "var(--bg-selected)" : "transparent",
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

          <button
            type="button"
            onClick={() => selectAndClose({ kind: "favorites" })}
            className="flex w-full items-center justify-between rounded-lg px-3 py-1.5 text-left text-sm font-medium transition-colors"
            style={{
              backgroundColor:
                activeView.kind === "favorites" ? "var(--bg-selected)" : "transparent",
              color: "var(--text-primary)",
            }}
          >
            <span>★ Favorites</span>
          </button>

          <button
            type="button"
            onClick={() => selectAndClose({ kind: "read_later" })}
            className="flex w-full items-center justify-between rounded-lg px-3 py-1.5 text-left text-sm font-medium transition-colors"
            style={{
              backgroundColor:
                activeView.kind === "read_later" ? "var(--bg-selected)" : "transparent",
              color: "var(--text-primary)",
            }}
          >
            <span>🔖 Read Later</span>
          </button>

          <button
            type="button"
            onClick={() => selectAndClose({ kind: "rated" })}
            className="flex w-full items-center justify-between rounded-lg px-3 py-1.5 text-left text-sm font-medium transition-colors"
            style={{
              backgroundColor: activeView.kind === "rated" ? "var(--bg-selected)" : "transparent",
              color: "var(--text-primary)",
            }}
          >
            <span>☆ Top Rated (4★+)</span>
          </button>
        </div>

        {/* Graph Topics & Tags */}
        <div>
          <div
            className="mb-1 px-3 text-[11px] font-semibold tracking-wider uppercase"
            style={{ color: "var(--text-muted)" }}
          >
            Topics &amp; Tags ({nodes.length})
          </div>

          <form onSubmit={handleCreateNode} className="mb-2 flex gap-1 px-2">
            <select
              aria-label="Topic kind"
              value={newNodeKind}
              onChange={(e) => setNewNodeKind(e.target.value as "tag" | "folder")}
              className="rounded border px-1 py-1 text-[11px]"
              style={{
                backgroundColor: "var(--bg-primary)",
                borderColor: "var(--border-subtle)",
                color: "var(--text-secondary)",
              }}
            >
              <option value="tag">#</option>
              <option value="folder">📁</option>
            </select>
            <input
              type="text"
              placeholder="New topic or tag…"
              value={newNodeName}
              onChange={(e) => setNewNodeName(e.target.value)}
              className="min-w-0 flex-1 rounded border px-2 py-1 text-xs outline-none"
              style={{
                backgroundColor: "var(--bg-primary)",
                borderColor: "var(--border-subtle)",
                color: "var(--text-primary)",
              }}
            />
            <button
              type="submit"
              disabled={creatingNode || !newNodeName.trim()}
              className="rounded px-2 py-1 text-xs font-medium disabled:opacity-40"
              style={{ backgroundColor: "var(--bg-elevated)", color: "var(--text-primary)" }}
            >
              +
            </button>
          </form>

          {nodes.length === 0 ? (
            <p className="px-3 py-1 text-xs" style={{ color: "var(--text-muted)" }}>
              Create tags or folders to categorize feeds and entries across multiple topics.
            </p>
          ) : (
            <ul className="space-y-0.5">
              {nodes.map((node) => {
                const count =
                  badgeMode === "unread" ? (node.unread_count ?? 0) : (node.unseen_count ?? 0);
                const isSelected = activeView.kind === "node" && activeView.nodeId === node.id;
                return (
                  <li key={node.id} className="group flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => selectAndClose({ kind: "node", nodeId: node.id })}
                      className="flex min-w-0 flex-1 items-center justify-between rounded-lg px-3 py-1 text-left text-xs font-medium transition-colors"
                      style={{
                        backgroundColor: isSelected ? "var(--bg-selected)" : "transparent",
                        color: "var(--text-primary)",
                      }}
                    >
                      <span className="truncate">
                        {node.kind === "folder" ? "📁 " : "#"}
                        {node.name}
                      </span>
                      {count > 0 && (
                        <span
                          className="ml-2 shrink-0 rounded-full px-1.5 py-0.5 text-[11px]"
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
                      onClick={() => void onDeleteNode(node.id)}
                      title={`Delete ${node.name}`}
                      aria-label={`Delete ${node.name}`}
                      className="rounded p-1 text-xs opacity-50 hover:opacity-100"
                      style={{ color: "var(--danger)" }}
                    >
                      ×
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        {/* Subscriptions */}
        <div>
          <div
            className="mb-1 px-3 text-[11px] font-semibold tracking-wider uppercase"
            style={{ color: "var(--text-muted)" }}
          >
            Subscriptions ({sources.length})
          </div>

          {sources.length === 0 ? (
            <p className="px-3 py-2 text-xs" style={{ color: "var(--text-muted)" }}>
              No feeds yet. Discover a site, paste a feed URL, or import OPML.
            </p>
          ) : (
            <ul className="space-y-0.5">
              {sources.map((source) => {
                const count =
                  badgeMode === "unread" ? (source.unread_count ?? 0) : (source.unseen_count ?? 0);
                const isSelected =
                  activeView.kind === "source" && activeView.sourceId === source.id;
                const isEditingTags = editingSourceTagsId === source.id;
                const sourceNodeIds = source.node_ids ?? [];
                return (
                  <li key={source.id} className="space-y-1">
                    <div className="group flex items-center gap-0.5">
                      <button
                        type="button"
                        onClick={() => selectAndClose({ kind: "source", sourceId: source.id })}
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
                      {nodes.length > 0 && (
                        <button
                          type="button"
                          onClick={() => setEditingSourceTagsId(isEditingTags ? null : source.id)}
                          title="Assign topics to feed"
                          aria-label={`Assign topics to ${source.title}`}
                          className="rounded p-1 text-xs opacity-60 hover:opacity-100"
                          style={{ color: "var(--text-secondary)" }}
                        >
                          #
                        </button>
                      )}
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
                    </div>

                    {isEditingTags && nodes.length > 0 && (
                      <div
                        className="mx-2 flex flex-wrap gap-1 rounded-md border p-1.5"
                        style={{
                          backgroundColor: "var(--bg-primary)",
                          borderColor: "var(--border-subtle)",
                        }}
                      >
                        {nodes.map((node) => {
                          const attached = sourceNodeIds.includes(node.id);
                          return (
                            <button
                              key={node.id}
                              type="button"
                              onClick={() => void onToggleSourceNode(source.id, node.id, attached)}
                              className="rounded-full px-2 py-0.5 text-[10px] font-medium"
                              style={
                                attached
                                  ? {
                                      backgroundColor: "var(--accent)",
                                      color: "var(--accent-contrast)",
                                    }
                                  : {
                                      backgroundColor: "var(--tag-bg)",
                                      color: "var(--tag-text)",
                                    }
                              }
                            >
                              {attached ? "✓ " : "+ "}
                              {node.name}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </nav>

      {/* Power-user tools & Zero-Lock-In Export Footer */}
      <div className="space-y-1.5 border-t p-3" style={{ borderColor: "var(--border-subtle)" }}>
        <div className="grid grid-cols-2 gap-1.5">
          <button
            type="button"
            onClick={onOpenFilterRulesModal}
            className="rounded-lg border px-2 py-1.5 text-xs font-medium transition-colors"
            style={{
              backgroundColor: "var(--bg-elevated)",
              borderColor: "var(--border-subtle)",
              color: "var(--text-primary)",
            }}
          >
            Filter Rules
          </button>
          <button
            type="button"
            onClick={onOpenThemeModal}
            className="rounded-lg border px-2 py-1.5 text-xs font-medium transition-colors"
            style={{
              backgroundColor: "var(--bg-elevated)",
              borderColor: "var(--border-subtle)",
              color: "var(--text-primary)",
            }}
          >
            Themes &amp; CSS
          </button>
        </div>
        <button
          type="button"
          onClick={onOpenOpmlModal}
          className="w-full rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors"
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
      <div className="hidden h-full shrink-0 lg:block">{content}</div>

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
