import type { EntryHydratedBody, EntryMetadata } from "@reader/core";

interface PreviewPaneProps {
  entry: EntryMetadata | null;
  body: EntryHydratedBody | null;
  loadingBody: boolean;
  onCloseMobile: () => void;
  onExternalHandoff: (entry: EntryMetadata) => void;
  onToggleRead: (entry: EntryMetadata) => void;
  onToggleFavorite: (entry: EntryMetadata) => void;
}

export function PreviewPane({
  entry,
  body,
  loadingBody,
  onCloseMobile,
  onExternalHandoff,
  onToggleRead,
  onToggleFavorite,
}: PreviewPaneProps) {
  if (!entry) {
    return (
      <section
        className="hidden h-full flex-1 flex-col items-center justify-center p-8 text-center lg:flex"
        style={{ backgroundColor: "var(--bg-surface)", color: "var(--text-muted)" }}
      >
        <p className="text-base font-medium">Select an article to preview</p>
        <p className="mt-1 text-xs">
          Use <kbd className="rounded border px-1">J</kbd> /{" "}
          <kbd className="rounded border px-1">K</kbd> to move through the stream or click{" "}
          <strong>Open ↗</strong> to read in your browser.
        </p>
      </section>
    );
  }

  const publishedDate = new Date(entry.published_at).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });

  const htmlContent = body?.extracted_html ?? body?.content_html ?? null;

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

        <div className="flex flex-wrap items-center gap-2 ml-auto">
          <button
            type="button"
            onClick={() => onToggleRead(entry)}
            className="rounded-md border px-2.5 py-1 text-xs font-medium"
            style={{
              backgroundColor: "var(--bg-elevated)",
              borderColor: "var(--border-subtle)",
              color: "var(--text-primary)",
            }}
          >
            {entry.unread ? "Mark Read (M)" : "Mark Unread (M)"}
          </button>

          <button
            type="button"
            onClick={() => onToggleFavorite(entry)}
            className="rounded-md border px-2.5 py-1 text-xs font-medium"
            style={{
              backgroundColor: entry.favorite ? "var(--accent)" : "var(--bg-elevated)",
              borderColor: "var(--border-subtle)",
              color: entry.favorite ? "var(--accent-contrast)" : "var(--text-primary)",
            }}
          >
            {entry.favorite ? "★ Starred (S)" : "☆ Star (S)"}
          </button>

          {entry.canonical_url && (
            <button
              type="button"
              onClick={() => onExternalHandoff(entry)}
              className="rounded-md px-3 py-1 text-xs font-semibold"
              style={{ backgroundColor: "var(--accent)", color: "var(--accent-contrast)" }}
            >
              Open Original ↗
            </button>
          )}
        </div>
      </header>

      {/* Article Body */}
      <div className="flex-1 overflow-y-auto px-4 py-6 sm:px-8">
        <div className="mx-auto max-w-2xl">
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

          {entry.enclosure_url && entry.enclosure_mime?.startsWith("audio/") && (
            <div
              className="mt-4 rounded-lg border p-3"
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

          <div className="mt-5">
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
        </div>
      </div>
    </article>
  );
}
