import type { OpmlSubscription } from "@reader/core";
import type React from "react";
import { useState } from "react";

interface OpmlModalProps {
  isOpen: boolean;
  subscriptions: OpmlSubscription[];
  opmlExportUrl: string;
  jsonExportUrl: string;
  zipExportUrl: string;
  onClose: () => void;
  onImportOpmlXml: (xml: string) => Promise<string>;
  onAddLiveOpml: (url: string) => Promise<void>;
  onSyncLiveOpml: (subscriptionId: string) => Promise<void>;
  onDeleteLiveOpml: (subscriptionId: string) => Promise<void>;
}

export function OpmlModal({
  isOpen,
  subscriptions,
  opmlExportUrl,
  jsonExportUrl,
  zipExportUrl,
  onClose,
  onImportOpmlXml,
  onAddLiveOpml,
  onSyncLiveOpml,
  onDeleteLiveOpml,
}: OpmlModalProps) {
  const [liveUrl, setLiveUrl] = useState("");
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (!isOpen) {
    return null;
  }

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) {
      return;
    }
    setBusy(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const xml = await file.text();
      const summary = await onImportOpmlXml(xml);
      setStatusMessage(summary);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "OPML import failed");
    } finally {
      setBusy(false);
      e.target.value = "";
    }
  };

  const handleAddLive = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!liveUrl.trim()) {
      return;
    }
    setBusy(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      await onAddLiveOpml(liveUrl.trim());
      setLiveUrl("");
      setStatusMessage("Live OPML subscription added and reconciled.");
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Failed to subscribe to live OPML URL");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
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
          <h2 className="text-base font-semibold">OPML, Live Sync &amp; Portable Exports</h2>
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

        <div className="space-y-5 overflow-y-auto p-4 text-sm">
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

          {/* 1. Bulk OPML File Import */}
          <section className="space-y-2">
            <h3 className="font-semibold">Import OPML File</h3>
            <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
              Bulk import feeds and category outlines without duplicates.
            </p>
            <input
              type="file"
              accept=".opml,.xml,text/xml,application/xml"
              disabled={busy}
              onChange={handleFileChange}
              className="block w-full text-xs"
            />
          </section>

          {/* 2. Live OPML URL Subscriptions */}
          <section
            className="space-y-2 border-t pt-4"
            style={{ borderColor: "var(--border-subtle)" }}
          >
            <h3 className="font-semibold">Live OPML URL Auto-Sync</h3>
            <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
              Subscribe to a remote OPML URL to keep feeds automatically synchronized.
            </p>
            <form onSubmit={handleAddLive} className="flex gap-2">
              <input
                type="url"
                required
                placeholder="https://example.com/feeds.opml"
                value={liveUrl}
                onChange={(e) => setLiveUrl(e.target.value)}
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
                Subscribe
              </button>
            </form>

            {subscriptions.length > 0 && (
              <ul className="mt-2 space-y-1.5">
                {subscriptions.map((sub) => (
                  <li
                    key={sub.id}
                    className="flex items-center justify-between gap-2 rounded-lg border px-2.5 py-2 text-xs"
                    style={{
                      backgroundColor: "var(--bg-elevated)",
                      borderColor: "var(--border-subtle)",
                    }}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-medium">{sub.title ?? sub.opml_url}</div>
                      <div className="truncate text-[11px]" style={{ color: "var(--text-muted)" }}>
                        {sub.opml_url}
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void onSyncLiveOpml(sub.id)}
                      className="rounded border px-2 py-1 font-medium"
                      style={{ borderColor: "var(--border-subtle)" }}
                    >
                      Sync
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void onDeleteLiveOpml(sub.id)}
                      className="rounded px-2 py-1 font-medium"
                      style={{ color: "var(--danger)" }}
                    >
                      Remove
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {/* 3. Zero-Lock-In Exports */}
          <section
            className="space-y-2 border-t pt-4"
            style={{ borderColor: "var(--border-subtle)" }}
          >
            <h3 className="font-semibold">Portable Data Exports</h3>
            <div className="flex flex-wrap gap-2">
              <a
                href={opmlExportUrl}
                download="reader-subscriptions.opml"
                className="rounded-md border px-3 py-1.5 text-xs font-medium"
                style={{
                  backgroundColor: "var(--bg-elevated)",
                  borderColor: "var(--border-subtle)",
                }}
              >
                Download OPML 2.0
              </a>
              <a
                href={jsonExportUrl}
                download="reader-account-export.json"
                className="rounded-md border px-3 py-1.5 text-xs font-medium"
                style={{
                  backgroundColor: "var(--bg-elevated)",
                  borderColor: "var(--border-subtle)",
                }}
              >
                Download JSON Export
              </a>
              <a
                href={zipExportUrl}
                download="reader-archive.zip"
                className="rounded-md px-3 py-1.5 text-xs font-semibold"
                style={{ backgroundColor: "var(--accent)", color: "var(--accent-contrast)" }}
              >
                Download Full ZIP Archive
              </a>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
