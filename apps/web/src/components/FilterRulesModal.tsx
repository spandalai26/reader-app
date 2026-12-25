import type { FilterMatchField, FilterRule, FilterRuleType, SourceItem } from "@reader/core";
import type React from "react";
import { useState } from "react";

interface FilterRulesModalProps {
  isOpen: boolean;
  rules: FilterRule[];
  sources: SourceItem[];
  onClose: () => void;
  onCreateRule: (input: {
    source_id: string | null;
    rule_type: FilterRuleType;
    match_field: FilterMatchField;
    pattern: string;
    is_regex: boolean;
  }) => Promise<void>;
  onDeleteRule: (ruleId: string) => Promise<void>;
}

export function FilterRulesModal({
  isOpen,
  rules,
  sources,
  onClose,
  onCreateRule,
  onDeleteRule,
}: FilterRulesModalProps) {
  const [ruleType, setRuleType] = useState<FilterRuleType>("block");
  const [matchField, setMatchField] = useState<FilterMatchField>("title_and_summary");
  const [sourceId, setSourceId] = useState<string>("");
  const [pattern, setPattern] = useState("");
  const [isRegex, setIsRegex] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!isOpen) {
    return null;
  }

  const sourceTitleById = new Map(sources.map((s) => [s.id, s.title]));

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pattern.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await onCreateRule({
        source_id: sourceId || null,
        rule_type: ruleType,
        match_field: matchField,
        pattern: pattern.trim(),
        is_regex: isRegex,
      });
      setPattern("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create filter rule");
    } finally {
      setBusy(false);
    }
  };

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
          <h2 className="text-base font-semibold">Keyword &amp; URL Filter Rules</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close filter rules"
            className="rounded px-2 py-1 text-sm"
            style={{ color: "var(--text-secondary)" }}
          >
            ✕
          </button>
        </div>

        <div className="space-y-4 overflow-y-auto p-4 text-xs">
          <p style={{ color: "var(--text-secondary)" }}>
            <strong>Block</strong> rules mute matching items during feed ingestion.{" "}
            <strong>Allow</strong> rules exempt matching items from blocklists and highlight them in
            your stream.
          </p>

          {error && (
            <div
              className="rounded-lg p-2 font-medium"
              style={{ backgroundColor: "var(--bg-elevated)", color: "var(--danger)" }}
            >
              {error}
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-2.5">
            <div className="grid grid-cols-2 gap-2">
              <select
                value={ruleType}
                onChange={(e) => setRuleType(e.target.value as FilterRuleType)}
                className="rounded-md border px-2 py-1.5"
                style={{
                  backgroundColor: "var(--bg-primary)",
                  borderColor: "var(--border-subtle)",
                  color: "var(--text-primary)",
                }}
              >
                <option value="block">Block (Mute)</option>
                <option value="allow">Allow (Highlight / Exempt)</option>
              </select>

              <select
                value={matchField}
                onChange={(e) => setMatchField(e.target.value as FilterMatchField)}
                className="rounded-md border px-2 py-1.5"
                style={{
                  backgroundColor: "var(--bg-primary)",
                  borderColor: "var(--border-subtle)",
                  color: "var(--text-primary)",
                }}
              >
                <option value="title_and_summary">Title &amp; Summary</option>
                <option value="title">Title only</option>
                <option value="summary">Summary only</option>
                <option value="content">Full Text</option>
                <option value="url">URL</option>
                <option value="author">Author</option>
                <option value="any">Any Field</option>
              </select>
            </div>

            <select
              value={sourceId}
              onChange={(e) => setSourceId(e.target.value)}
              className="w-full rounded-md border px-2 py-1.5"
              style={{
                backgroundColor: "var(--bg-primary)",
                borderColor: "var(--border-subtle)",
                color: "var(--text-primary)",
              }}
            >
              <option value="">All Feeds (Global Rule)</option>
              {sources.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.title}
                </option>
              ))}
            </select>

            <div className="flex gap-2">
              <input
                type="text"
                required
                placeholder={isRegex ? "e.g. \\bsponsored\\b" : "Keyword or URL substring"}
                value={pattern}
                onChange={(e) => setPattern(e.target.value)}
                className="min-w-0 flex-1 rounded-md border px-2.5 py-1.5"
                style={{
                  backgroundColor: "var(--bg-primary)",
                  borderColor: "var(--border-subtle)",
                  color: "var(--text-primary)",
                }}
              />
              <button
                type="submit"
                disabled={busy}
                className="shrink-0 rounded-md px-3 py-1.5 font-semibold disabled:opacity-50"
                style={{ backgroundColor: "var(--accent)", color: "var(--accent-contrast)" }}
              >
                Add Rule
              </button>
            </div>

            <label
              className="inline-flex items-center gap-1.5"
              style={{ color: "var(--text-secondary)" }}
            >
              <input
                type="checkbox"
                checked={isRegex}
                onChange={(e) => setIsRegex(e.target.checked)}
              />
              <span>Treat pattern as regular expression (case-insensitive)</span>
            </label>
          </form>

          <div
            className="space-y-1.5 border-t pt-3"
            style={{ borderColor: "var(--border-subtle)" }}
          >
            <div className="font-semibold">Active Rules ({rules.length})</div>
            {rules.length === 0 ? (
              <p style={{ color: "var(--text-muted)" }}>No filter rules configured yet.</p>
            ) : (
              <ul className="space-y-1.5">
                {rules.map((rule) => (
                  <li
                    key={rule.id}
                    className="flex items-center justify-between gap-2 rounded-lg border px-2.5 py-2"
                    style={{
                      backgroundColor: "var(--bg-elevated)",
                      borderColor: "var(--border-subtle)",
                    }}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className="rounded px-1.5 py-0.5 text-[10px] font-bold uppercase"
                          style={
                            rule.rule_type === "allow"
                              ? {
                                  backgroundColor: "var(--highlight-bg)",
                                  color: "var(--text-primary)",
                                }
                              : { backgroundColor: "var(--bg-surface)", color: "var(--danger)" }
                          }
                        >
                          {rule.rule_type}
                        </span>
                        <code className="truncate font-semibold">{rule.pattern}</code>
                        {rule.is_regex && (
                          <span style={{ color: "var(--text-muted)" }}>(regex)</span>
                        )}
                      </div>
                      <div className="mt-0.5 text-[11px]" style={{ color: "var(--text-muted)" }}>
                        Field: {rule.match_field} · Scope:{" "}
                        {rule.source_id
                          ? (sourceTitleById.get(rule.source_id) ?? "Feed")
                          : "Global"}
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void onDeleteRule(rule.id)}
                      className="rounded px-2 py-1 font-medium"
                      style={{ color: "var(--danger)" }}
                    >
                      Delete
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
