import type { DiscoveredFeedCandidate, NodeItem } from "@reader/core";
import type React from "react";
import { useEffect, useState } from "react";

interface DiscoverSaveModalProps {
  isOpen: boolean;
  initialTab?: "discover" | "save";
  nodes: NodeItem[];
  onClose: () => void;
  onDiscover: (url: string) => Promise<DiscoveredFeedCandidate[]>;
  onSubscribeCandidate: (candidate: DiscoveredFeedCandidate, nodeIds: string[]) => Promise<void>;
  onSaveUrl: (input: {
    url: string;
    title?: string;
    nodeIds: string[];
    readLater: boolean;
    noteMarkdown?: string;
  }) => Promise<void>;
  onIssueIngestToken: (name: string) => Promise<string>;
}

export function DiscoverSaveModal({
  isOpen,
  initialTab = "discover",
  nodes,
  onClose,
  onDiscover,
  onSubscribeCandidate,
  onSaveUrl,
  onIssueIngestToken,
}: DiscoverSaveModalProps) {
  const [tab, setTab] = useState<"discover" | "save">(initialTab);
  useEffect(() => {
    if (isOpen) {
      setTab(initialTab);
    }
  }, [isOpen, initialTab]);
  const [discoverUrl, setDiscoverUrl] = useState("");
  const [candidates, setCandidates] = useState<DiscoveredFeedCandidate[]>([]);
  const [selectedNodeIds, setSelectedNodeIds] = useState<string[]>([]);

  const [saveUrl, setSaveUrl] = useState("");
  const [saveTitle, setSaveTitle] = useState("");
  const [saveNote, setSaveNote] = useState("");
  const [saveReadLater, setSaveReadLater] = useState(true);

  const [issuedToken, setIssuedToken] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  if (!isOpen) {
    return null;
  }

  const toggleNodeId = (id: string) => {
    setSelectedNodeIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  };

  const handleDiscover = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!discoverUrl.trim()) return;
    setBusy(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const found = await onDiscover(discoverUrl.trim());
      setCandidates(found);
      if (found.length === 0) {
        setStatusMessage("No feeds found at that URL.");
      }
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Discovery failed");
    } finally {
      setBusy(false);
    }
  };

  const handleSubscribe = async (candidate: DiscoveredFeedCandidate) => {
    setBusy(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      await onSubscribeCandidate(candidate, selectedNodeIds);
      setStatusMessage(`Subscribed to "${candidate.title}".`);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Subscription failed");
    } finally {
      setBusy(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!saveUrl.trim()) return;
    setBusy(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      await onSaveUrl({
        url: saveUrl.trim(),
        ...(saveTitle.trim() ? { title: saveTitle.trim() } : {}),
        nodeIds: selectedNodeIds,
        readLater: saveReadLater,
        ...(saveNote.trim() ? { noteMarkdown: saveNote.trim() } : {}),
      });
      setSaveUrl("");
      setSaveTitle("");
      setSaveNote("");
      setStatusMessage("Link saved to your chronological archive.");
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Failed to save URL");
    } finally {
      setBusy(false);
    }
  };

  const handleMintToken = async () => {
    setBusy(true);
    setErrorMessage(null);
    try {
      const token = await onIssueIngestToken(
        `Shortcut / Bookmarklet (${new Date().toISOString().slice(0, 10)})`,
      );
      setIssuedToken(token);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Failed to issue ingest token");
    } finally {
      setBusy(false);
    }
  };

  const apiOrigin =
    typeof window !== "undefined" ? window.location.origin : "http://localhost:5173";
  const bookmarkletHref = issuedToken
    ? `javascript:void(fetch('${apiOrigin}/api/v1/entries/save-url',{method:'POST',headers:{'Content-Type':'application/json','Authorization':'Bearer ${issuedToken}'},body:JSON.stringify({url:location.href,title:document.title,read_later:true})}).then(()=>alert('Saved to Reader!')))`
    : null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-3 sm:p-4">
      <div
        className="flex max-h-[90vh] w-full max-w-lg flex-col overflow-hidden rounded-xl border shadow-xl"
        style={{
          backgroundColor: "var(--bg-surface)",
          borderColor: "var(--border-subtle)",
          color: "var(--text-primary)",
        }}
      >
        <div
          className="flex items-center justify-between border-b px-4 py-3"
          style={{ borderColor: "var(--border-subtle)" }}
        >
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setTab("discover");
                setErrorMessage(null);
                setStatusMessage(null);
              }}
              className="rounded-md px-2.5 py-1 text-xs font-semibold"
              style={
                tab === "discover"
                  ? { backgroundColor: "var(--accent)", color: "var(--accent-contrast)" }
                  : { backgroundColor: "var(--bg-elevated)", color: "var(--text-secondary)" }
              }
            >
              Discover Feed
            </button>
            <button
              type="button"
              onClick={() => {
                setTab("save");
                setErrorMessage(null);
                setStatusMessage(null);
              }}
              className="rounded-md px-2.5 py-1 text-xs font-semibold"
              style={
                tab === "save"
                  ? { backgroundColor: "var(--accent)", color: "var(--accent-contrast)" }
                  : { backgroundColor: "var(--bg-elevated)", color: "var(--text-secondary)" }
              }
            >
              Save Link / Read Later
            </button>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="rounded px-2 py-1 text-sm"
            style={{ color: "var(--text-secondary)" }}
          >
            ✕
          </button>
        </div>

        <div className="space-y-4 overflow-y-auto p-4 text-sm">
          {statusMessage && (
            <div
              className="rounded-lg p-2.5 text-xs font-medium"
              style={{ backgroundColor: "var(--bg-selected)", color: "var(--text-primary)" }}
            >
              {statusMessage}
            </div>
          )}
          {errorMessage && (
            <div
              className="rounded-lg p-2.5 text-xs font-medium"
              style={{ backgroundColor: "var(--bg-elevated)", color: "var(--danger)" }}
            >
              {errorMessage}
            </div>
          )}

          {nodes.length > 0 && (
            <div className="space-y-1.5">
              <div className="text-xs font-medium" style={{ color: "var(--text-secondary)" }}>
                Attach topics / tags (optional)
              </div>
              <div className="flex flex-wrap gap-1.5">
                {nodes.map((node) => {
                  const active = selectedNodeIds.includes(node.id);
                  return (
                    <button
                      key={node.id}
                      type="button"
                      onClick={() => toggleNodeId(node.id)}
                      className="rounded-full border px-2.5 py-0.5 text-xs font-medium"
                      style={
                        active
                          ? {
                              backgroundColor: "var(--accent)",
                              borderColor: "var(--accent)",
                              color: "var(--accent-contrast)",
                            }
                          : {
                              backgroundColor: "var(--tag-bg)",
                              borderColor: "var(--border-subtle)",
                              color: "var(--tag-text)",
                            }
                      }
                    >
                      #{node.name}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {tab === "discover" ? (
            <div className="space-y-3">
              <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
                Paste any blog homepage, YouTube channel/playlist URL, subreddit
                (reddit.com/r/name), or direct RSS/Atom/JSON feed. Sites without native RSS offer
                synthetic feed tracking.
              </p>
              <form onSubmit={handleDiscover} className="flex gap-2">
                <input
                  type="url"
                  required
                  placeholder="https://example.com or youtube.com/@channel"
                  value={discoverUrl}
                  onChange={(e) => setDiscoverUrl(e.target.value)}
                  className="min-w-0 flex-1 rounded-md border px-2.5 py-1.5 text-xs"
                  style={{
                    backgroundColor: "var(--bg-primary)",
                    borderColor: "var(--border-subtle)",
                    color: "var(--text-primary)",
                  }}
                />
                <button
                  type="submit"
                  disabled={busy}
                  className="shrink-0 rounded-md px-3 py-1.5 text-xs font-semibold disabled:opacity-50"
                  style={{ backgroundColor: "var(--accent)", color: "var(--accent-contrast)" }}
                >
                  {busy ? "Scanning…" : "Discover"}
                </button>
              </form>

              {candidates.length > 0 && (
                <ul className="space-y-2">
                  {candidates.map((cand) => (
                    <li
                      key={cand.feed_url}
                      className="flex items-center justify-between gap-2 rounded-lg border p-2.5 text-xs"
                      style={{
                        backgroundColor: "var(--bg-elevated)",
                        borderColor: "var(--border-subtle)",
                      }}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5 font-semibold">
                          <span className="truncate">{cand.title}</span>
                          <span
                            className="shrink-0 rounded px-1.5 py-0.5 text-[10px] uppercase"
                            style={{
                              backgroundColor: "var(--bg-surface)",
                              color: "var(--text-secondary)",
                            }}
                          >
                            {cand.is_synthetic ? "Synthetic HTML" : cand.kind}
                          </span>
                        </div>
                        <div
                          className="truncate text-[11px]"
                          style={{ color: "var(--text-muted)" }}
                        >
                          {cand.feed_url}
                        </div>
                      </div>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleSubscribe(cand)}
                        className="shrink-0 rounded-md px-2.5 py-1 text-xs font-semibold disabled:opacity-50"
                        style={{
                          backgroundColor: "var(--accent)",
                          color: "var(--accent-contrast)",
                        }}
                      >
                        Subscribe
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ) : (
            <div className="space-y-4">
              <form onSubmit={handleSave} className="space-y-2.5">
                <div>
                  <label
                    htmlFor="save-url-input"
                    className="mb-1 block text-xs font-medium"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    Webpage URL
                  </label>
                  <input
                    id="save-url-input"
                    type="url"
                    required
                    placeholder="https://example.com/long-read"
                    value={saveUrl}
                    onChange={(e) => setSaveUrl(e.target.value)}
                    className="w-full rounded-md border px-2.5 py-1.5 text-xs"
                    style={{
                      backgroundColor: "var(--bg-primary)",
                      borderColor: "var(--border-subtle)",
                      color: "var(--text-primary)",
                    }}
                  />
                </div>
                <div>
                  <label
                    htmlFor="save-title-input"
                    className="mb-1 block text-xs font-medium"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    Custom Title (optional)
                  </label>
                  <input
                    id="save-title-input"
                    type="text"
                    placeholder="Auto-detected from page if omitted"
                    value={saveTitle}
                    onChange={(e) => setSaveTitle(e.target.value)}
                    className="w-full rounded-md border px-2.5 py-1.5 text-xs"
                    style={{
                      backgroundColor: "var(--bg-primary)",
                      borderColor: "var(--border-subtle)",
                      color: "var(--text-primary)",
                    }}
                  />
                </div>
                <div>
                  <label
                    htmlFor="save-note-input"
                    className="mb-1 block text-xs font-medium"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    Private Note (optional)
                  </label>
                  <textarea
                    id="save-note-input"
                    rows={2}
                    placeholder="Why you saved this link…"
                    value={saveNote}
                    onChange={(e) => setSaveNote(e.target.value)}
                    className="w-full rounded-md border px-2.5 py-1.5 text-xs"
                    style={{
                      backgroundColor: "var(--bg-primary)",
                      borderColor: "var(--border-subtle)",
                      color: "var(--text-primary)",
                    }}
                  />
                </div>
                <div className="flex items-center justify-between">
                  <label
                    className="inline-flex items-center gap-1.5 text-xs"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    <input
                      type="checkbox"
                      checked={saveReadLater}
                      onChange={(e) => setSaveReadLater(e.target.checked)}
                    />
                    <span>Add to Read Later queue</span>
                  </label>
                  <button
                    type="submit"
                    disabled={busy}
                    className="rounded-md px-3 py-1.5 text-xs font-semibold disabled:opacity-50"
                    style={{ backgroundColor: "var(--accent)", color: "var(--accent-contrast)" }}
                  >
                    {busy ? "Saving…" : "Save Link"}
                  </button>
                </div>
              </form>

              <div
                className="space-y-2 border-t pt-3"
                style={{ borderColor: "var(--border-subtle)" }}
              >
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-semibold">
                    Apple Shortcut / Bookmarklet Token (ingest:write)
                  </h3>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleMintToken()}
                    className="rounded border px-2 py-1 text-xs font-medium"
                    style={{
                      backgroundColor: "var(--bg-elevated)",
                      borderColor: "var(--border-subtle)",
                    }}
                  >
                    Generate Token
                  </button>
                </div>
                {issuedToken && (
                  <div
                    className="space-y-2 rounded-lg border p-2.5 text-xs"
                    style={{
                      backgroundColor: "var(--bg-elevated)",
                      borderColor: "var(--border-subtle)",
                    }}
                  >
                    <p style={{ color: "var(--text-secondary)" }}>
                      Copy now (shown once). POST to <code>/api/v1/entries/save-url</code> with{" "}
                      <code>Authorization: Bearer &lt;token&gt;</code>:
                    </p>
                    <code className="block break-all rounded bg-black/10 p-1.5 text-[11px]">
                      {issuedToken}
                    </code>
                    {bookmarkletHref && (
                      <div>
                        <a
                          href={bookmarkletHref}
                          className="inline-block rounded px-2.5 py-1 text-xs font-semibold"
                          style={{
                            backgroundColor: "var(--accent)",
                            color: "var(--accent-contrast)",
                          }}
                        >
                          Drag to Bookmarks: Save to Reader
                        </a>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
