import type { LayoutMode, ThemeMode } from "@reader/core";
import { useEffect, useState } from "react";

interface ThemeModalProps {
  isOpen: boolean;
  theme: ThemeMode;
  layoutMode: LayoutMode;
  customCss: string;
  onClose: () => void;
  onSavePreferences: (patch: {
    theme_mode?: ThemeMode;
    layout_mode?: LayoutMode;
    custom_css?: string;
  }) => Promise<void>;
}

const CSS_PRESETS: Array<{ label: string; css: string }> = [
  { label: "Default", css: "" },
  {
    label: "Sepia Paper",
    css: `:root {\n  --bg-primary: #f6f1e7;\n  --bg-surface: #fbf8f1;\n  --bg-elevated: #ede4d3;\n  --bg-selected: #e6d7bd;\n  --text-primary: #2d261e;\n  --text-secondary: #5c5040;\n  --accent: #9a5b13;\n  --reader-font-family: Georgia, "Times New Roman", serif;\n}`,
  },
  {
    label: "Emerald Forest",
    css: ":root {\n  --accent: #059669;\n  --accent-hover: #047857;\n  --unseen-dot: #10b981;\n}",
  },
  {
    label: "Large Serif",
    css: ":root {\n  --reader-font-family: Georgia, Cambria, serif;\n  --reader-font-size: 18px;\n}",
  },
];

export function ThemeModal({
  isOpen,
  theme,
  layoutMode,
  customCss,
  onClose,
  onSavePreferences,
}: ThemeModalProps) {
  const [draftCss, setDraftCss] = useState(customCss);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setDraftCss(customCss);
  }, [customCss]);

  if (!isOpen) {
    return null;
  }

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
          <h2 className="text-base font-semibold">Themes, Layout &amp; Custom CSS</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close theme customizer"
            className="rounded px-2 py-1 text-sm"
            style={{ color: "var(--text-secondary)" }}
          >
            ✕
          </button>
        </div>

        <div className="space-y-4 overflow-y-auto p-4 text-xs">
          {/* Theme Mode */}
          <div className="space-y-1.5">
            <div className="font-semibold">Color Scheme</div>
            <div className="flex gap-2">
              {(["system", "light", "dark"] as const).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  onClick={() => void onSavePreferences({ theme_mode: mode })}
                  className="flex-1 rounded-md border px-3 py-1.5 font-medium capitalize"
                  style={
                    theme === mode
                      ? {
                          backgroundColor: "var(--accent)",
                          borderColor: "var(--accent)",
                          color: "var(--accent-contrast)",
                        }
                      : {
                          backgroundColor: "var(--bg-elevated)",
                          borderColor: "var(--border-subtle)",
                          color: "var(--text-primary)",
                        }
                  }
                >
                  {mode}
                </button>
              ))}
            </div>
          </div>

          {/* Layout Mode */}
          <div className="space-y-1.5">
            <div className="font-semibold">Feed Stream Layout</div>
            <div className="flex gap-2">
              {(["list", "card", "magazine"] as const).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  onClick={() => void onSavePreferences({ layout_mode: mode })}
                  className="flex-1 rounded-md border px-3 py-1.5 font-medium capitalize"
                  style={
                    layoutMode === mode
                      ? {
                          backgroundColor: "var(--accent)",
                          borderColor: "var(--accent)",
                          color: "var(--accent-contrast)",
                        }
                      : {
                          backgroundColor: "var(--bg-elevated)",
                          borderColor: "var(--border-subtle)",
                          color: "var(--text-primary)",
                        }
                  }
                >
                  {mode}
                </button>
              ))}
            </div>
          </div>

          {/* Presets */}
          <div className="space-y-1.5">
            <div className="font-semibold">Quick CSS Variable Presets</div>
            <div className="flex flex-wrap gap-1.5">
              {CSS_PRESETS.map((preset) => (
                <button
                  key={preset.label}
                  type="button"
                  onClick={() => {
                    setDraftCss(preset.css);
                    void onSavePreferences({ custom_css: preset.css });
                  }}
                  className="rounded-md border px-2.5 py-1 font-medium"
                  style={{
                    backgroundColor: "var(--bg-elevated)",
                    borderColor: "var(--border-subtle)",
                  }}
                >
                  {preset.label}
                </button>
              ))}
            </div>
          </div>

          {/* Custom CSS Editor */}
          <div className="space-y-1.5">
            <label htmlFor="custom-css-editor" className="block font-semibold">
              Custom CSS Overrides
            </label>
            <p style={{ color: "var(--text-muted)" }}>
              Exposed variables: <code>--bg-primary</code>, <code>--bg-surface</code>,{" "}
              <code>--bg-elevated</code>, <code>--text-primary</code>, <code>--accent</code>,{" "}
              <code>--reader-font-family</code>, <code>--reader-font-size</code>.
            </p>
            <textarea
              id="custom-css-editor"
              rows={7}
              value={draftCss}
              onChange={(e) => setDraftCss(e.target.value)}
              placeholder=":root { --accent: #6366f1; }"
              className="w-full rounded-md border p-2 font-mono text-[11px]"
              style={{
                backgroundColor: "var(--bg-primary)",
                borderColor: "var(--border-subtle)",
                color: "var(--text-primary)",
              }}
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setDraftCss("");
                  void onSavePreferences({ custom_css: "" });
                }}
                className="rounded-md border px-3 py-1.5 font-medium"
                style={{
                  backgroundColor: "var(--bg-elevated)",
                  borderColor: "var(--border-subtle)",
                }}
              >
                Reset CSS
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  try {
                    await onSavePreferences({ custom_css: draftCss });
                  } finally {
                    setBusy(false);
                  }
                }}
                className="rounded-md px-3 py-1.5 font-semibold disabled:opacity-50"
                style={{ backgroundColor: "var(--accent)", color: "var(--accent-contrast)" }}
              >
                Apply &amp; Save CSS
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
