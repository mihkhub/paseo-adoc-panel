import { createElement as h } from "react";
import { Pressable, Text, View } from "react-native";
import { Icon } from "@getpaseo/plugin/client/ui";
import type { PluginHostProps, PluginWorkspaceLayout } from "@getpaseo/plugin/client";
import { applySmartEnter } from "../shared/asciidoc-editing.ts";
import type { Diagnostic, SafeMode } from "../shared/contracts.ts";

export type Theme = PluginHostProps["theme"];
export const row = { flexDirection: "row", alignItems: "center", gap: 6 } as const;
export const wrap = { ...row, flexWrap: "wrap" } as const;
export const pane = { flex: 1, minWidth: 0, minHeight: 0 } as const;

export function stylesFor(theme: Theme) {
  const c = theme.colors;
  const text = { color: c.foreground, fontSize: theme.fontSize?.base ?? 14 };
  return {
    text,
    muted: { color: c.foregroundMuted, fontSize: theme.fontSize?.sm ?? 12 },
    title: { ...text, fontWeight: "600" },
    code: { color: c.foreground, fontFamily: "monospace", fontSize: theme.fontSize?.code ?? 13 },
    input: { ...text, backgroundColor: c.surface1, borderColor: c.border, borderWidth: 1, borderRadius: 6, padding: 9 },
    bar: { ...row, padding: 6, backgroundColor: c.surface1, borderBottomColor: c.border, borderBottomWidth: 1 },
    item: { padding: 10, gap: 4, borderColor: c.border, borderBottomWidth: 1 },
  } as const;
}

export function extractThemeColors({ colors: c }: Theme) {
  const hex = /^#([\da-f]{3,8})$/i.exec(c.surface0)?.[1];
  const rgb = hex
    ? [0, 1, 2].map(i => parseInt(hex.length <= 4 ? hex[i].repeat(2) : hex.slice(2 * i, 2 * i + 2), 16))
    : c.surface0.match(/^rgba?\(\s*(\d+)[, ]+\s*(\d+)[, ]+\s*(\d+)/i)?.slice(1).map(Number);
  const dark = rgb ? (299 * rgb[0] + 587 * rgb[1] + 114 * rgb[2]) < 128000 : c.surface0 === "black";
  return {
    themeMode: dark ? "dark" as const : "light" as const,
    themeColors: { background: c.surface0, foreground: c.foreground, mutedForeground: c.foregroundMuted,
      raised: c.surface1, control: c.surface2, border: c.border, accent: c.accent },
  };
}

export function ToolbarButton({ theme, label, icon, active = false, disabled = false, onPress }: {
  theme: Theme; label: string; icon?: string; active?: boolean; disabled?: boolean; onPress(): void;
}) {
  const c = theme.colors;
  const color = active ? c.accentForeground : c.foreground;
  return h(Pressable, {
    accessibilityRole: "button", accessibilityLabel: label, accessibilityState: { selected: active, disabled },
    onPress, disabled,
    style: ({ pressed }) => ({ ...row, borderRadius: 6, paddingHorizontal: 10, paddingVertical: 8,
      backgroundColor: active ? c.accent : pressed ? c.surface1 : c.surface2, opacity: disabled ? 0.48 : 1 }),
  }, icon ? h(Icon, { name: icon, size: theme.fontSize?.base ?? 14, color }) : null,
  h(Text, { style: { color, fontSize: theme.fontSize?.sm ?? 12, fontWeight: "600", flexShrink: 1 } }, label));
}

export function SegmentControl<T extends string>({ theme, options, value, onChange }: {
  theme: Theme; options: readonly T[]; value: T; onChange(value: T): void;
}) {
  return h(View, { style: row }, options.map(option => h(ToolbarButton, {
    key: option, theme, active: option === value, label: option[0].toUpperCase() + option.slice(1), onPress: () => onChange(option),
  })));
}

export function SeverityBadge({ theme, severity }: { theme: Theme; severity: Diagnostic["severity"] }) {
  const error = severity === "error", info = severity === "info";
  const c = theme.colors;
  const color = error ? c.statusDanger : info ? c.accent : c.statusWarning;
  const size = theme.fontSize?.sm ?? 12;
  return h(View, { style: row }, h(Icon, { name: error ? "CircleAlert" : info ? "Info" : "TriangleAlert", size, color }),
    h(Text, { style: { color, fontSize: size, fontWeight: "600" } }, severity.replace("_", " ")));
}

// Only process markup produced by our renderer. Keep expanded includes and embedded images.
export function stripPreviewBridge(html: string) {
  return html.replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, "")
    .replace(/<button\b[^>]* data-action="(?:copy|run)"[^>]*>[^<]*<\/button>/g, "")
    .replace(/(role="tabpanel"[^>]*) hidden>/g, "$1>");
}

export function previewImageOrigins(html: string, safeMode: SafeMode) {
  if (safeMode !== "unsafe") return [];
  const origins = new Set<string>();
  // Restrict the CSP to literal HTTPS origins, never a wildcard, credentials or a path.
  for (const m of html.matchAll(/<img\b[^<>]*?\ssrc=["']https:\/\/([a-z0-9.-]+)(?::(\d{1,5}))?(?=[/?#"'])/gi)) {
    const port = Number(m[2] ?? 443);
    if (port > 0 && port <= 65535) origins.add(`https://${m[1].toLowerCase()}${port === 443 ? "" : `:${port}`}`);
  }
  return [...origins];
}

export function smartEnterChange(source: string, next: string, { start, end }: { start: number; end: number }) {
  if (start !== end || next.length !== source.length + 1 || next[start] !== "\n" ||
    (start !== source.length && source[start] !== "\n") ||
    !next.startsWith(source.slice(0, start)) || !next.endsWith(source.slice(start))) return null;
  // A complete source header or a bare delimiter should still accept an ordinary newline.
  const line = source.slice(source.lastIndexOf("\n", start - 1) + 1, start);
  if (/^\[source.*\]\s*$|^\s*(?:\*+|-|\.+|\d+\.)$/.test(line)) return null;
  return applySmartEnter(source, start);
}

// TextInput selection offsets count UTF-16 units; AST lines and table columns start at one.
export function getCursorLineCol(text: string, offset: number) {
  const end = Math.max(0, Math.min(text.length, Math.trunc(offset) || 0));
  let line = 1, start = 0;
  const breaks = /\r\n?|\n/g;
  while (breaks.exec(text) && breaks.lastIndex <= end) {
    start = breaks.lastIndex;
    line++;
  }
  return { line, col: end - start + 1 };
}

export function getOffsetForLine(text: string, line: number) {
  const breaks = /\r\n?|\n/g;
  for (let i = 1; i < line; i++) if (!breaks.exec(text)) return text.length;
  return breaks.lastIndex;
}

export function openFile(layout: PluginWorkspaceLayout, path: string, lineStart?: number) {
  layout.open({ panelId: "paseo/file", params: lineStart ? { path, lineStart } : { path } });
}

export function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

// Paseo validates both registrations and handler lookups as lowercase dotted IDs.
export const toggleActions = {
  "asciidoc.toggleOutline": "asciidoc.toggle-outline",
  "asciidoc.toggleDiagnostics": "asciidoc.toggle-diagnostics",
} as const;
