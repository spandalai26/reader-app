import type { AnnotationItem, EntryHydratedBody, EntryMetadata, NodeItem } from "@reader/core";
import type React from "react";
import { useState } from "react";

interface PreviewPaneProps {
  entry: EntryMetadata | null;
  body: EntryHydratedBody | null;
  nodes: NodeItem[];
  annotations: AnnotationItem[];
  loadingBody: boolean;
  noteInputRef: React.RefObject<HTMLTextAreaElement | null>;
  onCloseMobile: () => void;
  onExternalHandoff: (entry: EntryMetadata) => void;
  onToggleRead: (entry: EntryMetadata) => void;
  onToggleFavorite: (entry: EntryMetadata) => void;
  onToggleReadLater: (entry: EntryMetadata) => void;
  onSetRating: (entry: EntryMetadata, rating: number | null) => void;
  onToggleEntryNode: (entry: EntryMetadata, nodeId: string, attached: boolean) => Promise<void>;
  onQuickCreateNodeAndAttach: (entry: EntryMetadata, name: string) => Promise<void>;
  onCreateAnnotation: (
    entryId: string,
    input: { quote_text?: string | null; note_markdown: string },
  ) => Promise<void>;
  onUpdateAnnotation: (
    annotationId: string,
    input: { note_markdown: string; base_version?: number },
  ) => Promise<void>;
  onDeleteAnnotation: (annotationId: string, entryId: string) => Promise<void>;
}

export function PreviewPane({
  entry,
  body,
  nodes,
  annotations,
  loadingBody,
  noteInputRef,
  onCloseMobile,
  onExternalHandoff,
  onToggleRead,
  onToggleFavorite,
  onToggleReadLater,
  onSetRating,
  onToggleEntryNode,
  onQuickCreateNodeAndAttach,
  onCreateAnnotation,
  onUpdateAnnotation,
  onDeleteAnnotation,
}: PreviewPaneProps) {
  const [newTagName, setNewTagName] = useState("");
  const [quoteText, setQuoteText] = useState("");
  const [noteMarkdown, setNoteMarkdown] = useState("");
  const [savingNote, setSavingNote] = useState(false);

  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
  const [editingNoteDraft, setEditingNoteDraft] = useState("");

  if (!entry) {
    return (
      <section
        className="hidden h-full flex-1 flex-col items-center justify-center p-8 text-center lg:flex"
        style={{ backgroundColor: "var(--bg-surface)", color: "var(--text-muted)" }}
      >
        <p className="text-base font-medium">Select an article to preview</p>
        <p className="mt-1 text-xs">
          Use <kbd className="rounded border px-1">J</kbd> /{" "}
          <kbd className="rounded border px-1">K</kbd> to navigate,{" "}
          <kbd className="rounded border px-1">M</kbd> read,{" "}
          <kbd className="rounded border px-1">S</kbd> star,{" "}
          <kbd className="rounded border px-1">L</kbd> read later,{" "}
          <kbd className="rounded border px-1">1</kbd>–<kbd className="rounded border px-1">5</kbd>{" "}
          rate, or <kbd className="rounded border px-1">N</kbd> to add a private note.
        </p>
      </section>
    );
  }

  const publishedDate = new Date(entry.published_at).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });

  const htmlContent = body?.extracted_html ?? body?.content_html ?? null;
  const entryNodeIds = entry.node_ids ?? [];

  const handleAddNote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!noteMarkdown.trim()) return;
    setSavingNote(true);
    try {
      await onCreateAnnotation(entry.id, {
        quote_text: quoteText.trim() || null,
        note_markdown: noteMarkdown.trim(),
      });
      setQuoteText("");
      setNoteMarkdown("");
    } finally {
      setSavingNote(false);
    }
  };

  const handleQuickTag = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newTagName.trim();
    if (!trimmed) return;
    await onQuickCreateNodeAndAttach(entry, trimmed);
    setNewTagName("");
  };

  return (
    <article
      className="fixed inset-0 z-30 flex h-full min-w-0 flex-1 flex-col lg:static lg:z-auto"
      style={{
        backgroundColor: "var(--bg-surface)",
        paddingTop: "var(--safe-area-top)",
        paddingBottom: "var(--safe-area-bottom)",
      }}
    >
      {/* Reader Header Controls */}
      <header
        className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5"
        style={{ borderColor: "var(--border-subtle)" }}
      >
        <button
          type="button"
          onClick={onCloseMobile}
          className="rounded-md border px-2.5 py-1 text-xs font-medium lg:hidden"
          style={{
            borderColor: "var(--border-subtle)",
            color: "var(--text-primary)",
          }}
        >
          ← Back
        </button>

        <div className="ml-auto flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => onToggleRead(entry)}
            className="rounded-md border px-2 py-1 text-xs font-medium"
            style={{
              backgroundColor: "var(--bg-elevated)",
              borderColor: "var(--border-subtle)",
              color: "var(--text-primary)",
            }}
          >
            {entry.unread ? "Read (M)" : "Unread (M)"}
          </button>

          <button
            type="button"
            onClick={() => onToggleFavorite(entry)}
            className="rounded-md border px-2 py-1 text-xs font-medium"
            style={{
              backgroundColor: entry.favorite ? "var(--accent)" : "var(--bg-elevated)",
              borderColor: "var(--border-subtle)",
              color: entry.favorite ? "var(--accent-contrast)" : "var(--text-primary)",
            }}
          >
            {entry.favorite ? "★ Starred (S)" : "☆ Star (S)"}
          </button>

          <button
            type="button"
            onClick={() => onToggleReadLater(entry)}
            className="rounded-md border px-2 py-1 text-xs font-medium"
            style={{
              backgroundColor: entry.read_later ? "var(--accent)" : "var(--bg-elevated)",
              borderColor: "var(--border-subtle)",
              color: entry.read_later ? "var(--accent-contrast)" : "var(--text-primary)",
            }}
          >
            {entry.read_later ? "🔖 Saved (L)" : "Read Later (L)"}
          </button>

          {entry.canonical_url && (
            <button
              type="button"
              onClick={() => onExternalHandoff(entry)}
              className="rounded-md px-2.5 py-1 text-xs font-semibold"
              style={{ backgroundColor: "var(--accent)", color: "var(--accent-contrast)" }}
            >
              Open ↗
            </button>
          )}
        </div>
      </header>

      {/* Article Body + Curation Controls */}
      <div className="flex-1 overflow-y-auto px-4 py-5 sm:px-8">
        <div className="mx-auto max-w-2xl space-y-5">
          <div>
            <div
              className="mb-2 flex flex-wrap items-center gap-2 text-xs"
              style={{ color: "var(--text-muted)" }}
            >
              <span className="font-semibold" style={{ color: "var(--text-secondary)" }}>
                {entry.source_title ?? "Feed"}
              </span>
              <span>·</span>
              <time dateTime={entry.published_at}>{publishedDate}</time>
              {entry.author && (
                <>
                  <span>·</span>
                  <span>{entry.author}</span>
                </>
              )}
            </div>

            <h1 className="text-xl font-bold leading-tight sm:text-2xl">{entry.title}</h1>
          </div>

          {/* Rating (1-5) & Multi-Topic Graph Tag Picker (FR-201, FR-203) */}
          <div
            className="space-y-2.5 rounded-lg border p-3 text-xs"
            style={{
              backgroundColor: "var(--bg-primary)",
              borderColor: "var(--border-subtle)",
            }}
          >
            {/* Rating Picker */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-medium" style={{ color: "var(--text-secondary)" }}>
                Rating (keys 1–5, 0 clear):
              </span>
              <div className="flex items-center gap-1">
                {[1, 2, 3, 4, 5].map((star) => {
                  const filled = (entry.rating ?? 0) >= star;
                  return (
                    <button
                      key={star}
                      type="button"
                      onClick={() => onSetRating(entry, entry.rating === star ? null : star)}
                      aria-label={`Rate ${star} stars`}
                      className="rounded px-1.5 py-0.5 text-sm transition-transform hover:scale-110"
                      style={{
                        color: filled ? "var(--star-color)" : "var(--text-muted)",
                      }}
                    >
                      {filled ? "★" : "☆"}
                    </button>
                  );
                })}
                {entry.rating && (
                  <button
                    type="button"
                    onClick={() => onSetRating(entry, null)}
                    className="ml-1 text-[11px] underline"
                    style={{ color: "var(--text-muted)" }}
                  >
                    clear
                  </button>
                )}
              </div>
            </div>

            {/* Graph Tags Picker */}
            <div className="space-y-1.5">
              <div className="font-medium" style={{ color: "var(--text-secondary)" }}>
                Graph Topics &amp; Tags (preserved across Star / Read Later):
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {nodes.map((node) => {
                  const attached = entryNodeIds.includes(node.id);
                  return (
                    <button
                      key={node.id}
                      type="button"
                      onClick={() => void onToggleEntryNode(entry, node.id, attached)}
                      className="rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition-colors"
                      style={
                        attached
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
                      {attached ? "✓ " : "+ "}#{node.name}
                    </button>
                  );
                })}

                <form onSubmit={handleQuickTag} className="inline-flex items-center gap-1">
                  <input
                    type="text"
                    placeholder="New tag…"
                    value={newTagName}
                    onChange={(e) => setNewTagName(e.target.value)}
                    className="w-24 rounded-full border px-2 py-0.5 text-[11px] outline-none"
                    style={{
                      backgroundColor: "var(--bg-surface)",
                      borderColor: "var(--border-subtle)",
                      color: "var(--text-primary)",
                    }}
                  />
                  <button
                    type="submit"
                    disabled={!newTagName.trim()}
                    className="rounded-full px-2 py-0.5 text-[11px] font-medium disabled:opacity-40"
                    style={{
                      backgroundColor: "var(--bg-elevated)",
                      color: "var(--text-primary)",
                    }}
                  >
                    +
                  </button>
                </form>
              </div>
            </div>
          </div>

          {entry.enclosure_url && entry.enclosure_mime?.startsWith("audio/") && (
            <div
              className="rounded-lg border p-3"
              style={{
                backgroundColor: "var(--bg-elevated)",
                borderColor: "var(--border-subtle)",
              }}
            >
              <p className="mb-1.5 text-xs font-medium" style={{ color: "var(--text-secondary)" }}>
                Podcast Audio Enclosure
              </p>
              {/* biome-ignore lint/a11y/useMediaCaption: external podcast enclosure audio stream */}
              <audio controls preload="none" src={entry.enclosure_url} className="w-full" />
            </div>
          )}

          {/* Sanitized Article Content */}
          <div>
            {loadingBody ? (
              <p className="text-sm" style={{ color: "var(--text-muted)" }}>
                Loading sanitized article preview…
              </p>
            ) : htmlContent ? (
              <div
                className="reader-prose text-sm sm:text-base"
                // biome-ignore lint/security/noDangerouslySetInnerHtml: server-sanitized HTML via SEC-02 html-sanitizer
                dangerouslySetInnerHTML={{ __html: htmlContent }}
              />
            ) : (
              <div className="reader-prose text-sm sm:text-base">
                <p>{body?.content_text ?? entry.summary ?? "No inline preview available."}</p>
              </div>
            )}
          </div>

          {/* Private Annotations & Notes (FR-203) */}
          <section
            className="space-y-3 border-t pt-5"
            style={{ borderColor: "var(--border-subtle)" }}
          >
            <h2 className="text-sm font-semibold">
              Private Notes &amp; Highlights ({annotations.length})
            </h2>

            {annotations.length > 0 && (
              <ul className="space-y-2.5">
                {annotations.map((ann) => {
                  const isEditing = editingNoteId === ann.id;
                  return (
                    <li
                      key={ann.id}
                      className="rounded-lg border p-3 text-xs space-y-2"
                      style={{
                        backgroundColor: "var(--bg-primary)",
                        borderColor: "var(--border-subtle)",
                      }}
                    >
                      {ann.quote_text && (
                        <blockquote
                          className="border-l-2 pl-2.5 italic"
                          style={{
                            borderColor: "var(--accent)",
                            color: "var(--text-secondary)",
                          }}
                        >
                          “{ann.quote_text}”
                        </blockquote>
                      )}

                      {isEditing ? (
                        <div className="space-y-2">
                          <textarea
                            rows={3}
                            value={editingNoteDraft}
                            onChange={(e) => setEditingNoteDraft(e.target.value)}
                            className="w-full rounded-md border p-2 text-xs"
                            style={{
                              backgroundColor: "var(--bg-surface)",
                              borderColor: "var(--border-subtle)",
                              color: "var(--text-primary)",
                            }}
                          />
                          <div className="flex justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={() => setEditingNoteId(null)}
                              className="rounded px-2 py-1 text-xs"
                              style={{ color: "var(--text-secondary)" }}
                            >
                              Cancel
                            </button>
                            <button
                              type="button"
                              onClick={async () => {
                                if (!editingNoteDraft.trim()) return;
                                await onUpdateAnnotation(ann.id, {
                                  note_markdown: editingNoteDraft.trim(),
                                  base_version: ann.version,
                                });
                                setEditingNoteId(null);
                              }}
                              className="rounded px-2.5 py-1 text-xs font-semibold"
                              style={{
                                backgroundColor: "var(--accent)",
                                color: "var(--accent-contrast)",
                              }}
                            >
                              Save
                            </button>
                          </div>
                        </div>
                      ) : (
                        <p className="whitespace-pre-wrap leading-relaxed">{ann.note_markdown}</p>
                      )}

                      <div
                        className="flex items-center justify-between text-[11px]"
                        style={{ color: "var(--text-muted)" }}
                      >
                        <span>
                          v{ann.version} · {new Date(ann.updated_at).toLocaleString()}
                        </span>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              setEditingNoteId(ann.id);
                              setEditingNoteDraft(ann.note_markdown);
                            }}
                            className="underline"
                          >
                            Edit
                          </button>
                          <button
                            type="button"
                            onClick={() => void onDeleteAnnotation(ann.id, entry.id)}
                            className="underline"
                            style={{ color: "var(--danger)" }}
                          >
                            Delete
                          </button>
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}

            <form onSubmit={handleAddNote} className="space-y-2 text-xs">
              <input
                type="text"
                placeholder="Optional highlight quote from article…"
                value={quoteText}
                onChange={(e) => setQuoteText(e.target.value)}
                className="w-full rounded-md border px-2.5 py-1.5"
                style={{
                  backgroundColor: "var(--bg-primary)",
                  borderColor: "var(--border-subtle)",
                  color: "var(--text-primary)",
                }}
              />
              <textarea
                ref={noteInputRef}
                rows={3}
                placeholder="Write a private markdown note (searchable across your archive)… (N)"
                value={noteMarkdown}
                onChange={(e) => setNoteMarkdown(e.target.value)}
                className="w-full rounded-md border px-2.5 py-1.5"
                style={{
                  backgroundColor: "var(--bg-primary)",
                  borderColor: "var(--border-subtle)",
                  color: "var(--text-primary)",
                }}
              />
              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={savingNote || !noteMarkdown.trim()}
                  className="rounded-md px-3 py-1.5 font-semibold disabled:opacity-50"
                  style={{ backgroundColor: "var(--accent)", color: "var(--accent-contrast)" }}
                >
                  {savingNote ? "Saving…" : "Add Note"}
                </button>
              </div>
            </form>
          </section>
        </div>
      </div>
    </article>
  );
}
