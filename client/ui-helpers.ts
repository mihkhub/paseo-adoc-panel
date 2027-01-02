import type { PluginHostProps, PluginWorkspaceLayout } from "@getpaseo/plugin/client";
import type { z } from "zod";
import { buildOutline, getBreadcrumbsFromOutline, parseAsciiDoc, type AsciiDocDocument } from "../shared/asciidoc-ast.ts";
import { applySmartEnter, type CompletionItem, type TextEditResult } from "../shared/asciidoc-editing.ts";
import { INSPECTION_CATALOG, INSPECTION_CATEGORIES, runInspections, type InspectionCategory } from "../shared/asciidoc-inspections.ts";
import { renderAsciiDocHtml, renderAsciiDocToMarkdown, type HtmlRenderOptions } from "../shared/asciidoc-renderer.ts";
import {
  PLUGIN_DISPLAY_NAME, PLUGIN_ID, PLUGIN_VERSION_LABEL,
  type asciidocIndexWorkspaceRpc, type asciidocRenderPreviewRpc, type AsciiDocSettings, type SafeMode,
} from "../shared/contracts.ts";

export type Theme = PluginHostProps["theme"];
export type Selection = { start: number; end: number };
export type WorkspaceIndex = z.output<typeof asciidocIndexWorkspaceRpc.output>;
export type Preview = z.output<typeof asciidocRenderPreviewRpc.output>;
export const row = { flexDirection: "row", alignItems: "center", gap: 6 } as const;
export const wrap = { ...row, flexWrap: "wrap" } as const;
export const pane = { flex: 1, minWidth: 0, minHeight: 0 } as const;

export function formatVersionDiagnostic(hostLabel?: string, platform?: string): string {
  const parts = [`${PLUGIN_DISPLAY_NAME} ${PLUGIN_VERSION_LABEL} (${PLUGIN_ID})`];
  for (const part of [hostLabel, platform]) {
    const trimmed = part?.trim();
    if (trimmed) parts.push(trimmed);
  }
  return parts.join(" · ");
}

type InspectionRule = typeof INSPECTION_CATALOG[number];
export type InspectionSummaryGroup = {
  id: InspectionCategory;
  label: string;
  total: number;
  enabledCount: number;
  rules: readonly InspectionRule[];
};

export function summarizeInspections(disabledInspections: readonly string[]) {
  const disabled = new Set(disabledInspections);
  let total = 0;
  let enabledCount = 0;
  const groups = INSPECTION_CATEGORIES.map(({ id, label }) => {
    const rules = INSPECTION_CATALOG.filter(rule => rule.category === id);
    const groupEnabled = rules.filter(rule => !disabled.has(rule.id)).length;
    total += rules.length;
    enabledCount += groupEnabled;
    return { id, label, total: rules.length, enabledCount: groupEnabled, rules };
  });
  return { total, enabledCount, groups };
}

export type InspectionPreset = "all" | "errors" | "none";

export function applyInspectionPreset(preset: InspectionPreset): string[] {
  if (preset === "all") return [];
  if (preset === "errors") return INSPECTION_CATALOG.filter(rule => rule.defaultSeverity !== "error").map(rule => rule.id);
  return INSPECTION_CATALOG.map(rule => rule.id);
}

export function parseCustomAttributeInput(raw: string): { key: string; value: string } | null {
  const match = /^:([\p{L}\p{N}_][\p{L}\p{N}_.-]*):[ \t]*(.*)$/u.exec(raw.trim());
  if (!match) return null;
  const [, key, value] = match;
  if (key === "__proto__" || key === "constructor" || key === "prototype") return null;
  return { key, value };
}

export function formatTabCountLabel(label: string, count: number): string {
  return count > 0 ? `${label} (${count})` : label;
}

export function defaultConvertOutputPath(filePath: string, pasted: boolean): string {
  if (pasted) return "pasted.adoc";
  const path = filePath.trim();
  if (!path) return "";
  return /\.(?:md|markdown)$/i.test(path) ? path.replace(/\.(?:md|markdown)$/i, ".adoc") : `${path}.adoc`;
}

export function codeFontFamily(platform?: string): string {
  if (platform === "ios") return "Menlo";
  if (platform === "android") return "monospace";
  return 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace';
}

export function stylesFor(theme: Theme, platform?: string) {
  const c = theme.colors;
  const text = { color: c.foreground, fontSize: theme.fontSize?.base ?? 14 };
  return {
    text,
    muted: { color: c.foregroundMuted, fontSize: theme.fontSize?.sm ?? 12 },
    versionBadge: { color: c.foregroundMuted, backgroundColor: c.surface2, borderColor: c.border, borderWidth: 1,
      borderRadius: 999, paddingHorizontal: 6, paddingVertical: 2, fontSize: theme.fontSize?.sm ?? 12, alignSelf: "flex-start" },
    title: { ...text, fontWeight: "600" },
    code: { color: c.foreground, fontFamily: codeFontFamily(platform), fontSize: theme.fontSize?.code ?? 13 },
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

export function smartEnterChange(source: string, next: string, { start, end }: Selection) {
  if (start !== end || next.length !== source.length + 1 || next[start] !== "\n" ||
    (start !== source.length && source[start] !== "\n") ||
    !next.startsWith(source.slice(0, start)) || !next.endsWith(source.slice(start))) return null;
  const line = source.slice(source.lastIndexOf("\n", start - 1) + 1, start);
  if (/^\[source.*\]\s*$|^\s*(?:\*+|-|\.+|\d+\.)$/.test(line)) return null;
  return applySmartEnter(source, start);
}

// TextInput selection offsets count UTF-16 units. Collapse both ends independently.
export function normalizeEditorInput(raw: string, { start, end }: Selection): TextEditResult {
  let selectionStart = Math.min(raw.length, Math.max(0, start));
  let selectionEnd = Math.min(raw.length, Math.max(0, end));
  if (!raw.includes("\r")) return { text: raw, selectionStart, selectionEnd };
  const text = raw.replace(/\r\n?/g, (newline, i) => {
    if (newline.length === 2) {
      if (i + 1 < start) selectionStart--;
      if (i + 1 < end) selectionEnd--;
    }
    return "\n";
  });
  return { text, selectionStart, selectionEnd };
}

export function restoreFileEol(text: string, eol: "\r\n" | "\n") {
  return text.replace(/\r\n?|\n/g, eol);
}

export function insertText(source: string, selection: Selection, value: string, item?: CompletionItem): TextEditResult {
  const { start, end } = selection;
  const from = item && start === end ? item.replaceStart : start;
  const to = item && start === end ? item.replaceEnd : end;
  const offset = from + value.length;
  return { text: source.slice(0, from) + value + source.slice(to), selectionStart: offset, selectionEnd: offset };
}

// Retain one gutter, not one potentially large string for every intermediate line count.
let gutter = { count: 0, labels: "" };
export function buildGutterNumbers(lineCount: number) {
  if (lineCount !== gutter.count) {
    gutter = { count: lineCount, labels: Array.from({ length: lineCount }, (_, i) => i + 1).join("\n") };
  }
  return gutter.labels;
}

export function measuredRowCount(measuredHeight: number, lineHeight: number): number {
  if (!Number.isFinite(measuredHeight) || !Number.isFinite(lineHeight) || lineHeight <= 0) return 1;
  return Math.max(1, Math.round(measuredHeight / lineHeight));
}

export function replaceMeasuredRows(prev: readonly number[], next: readonly number[]): readonly number[] {
  if (prev.length === next.length && prev.every((rows, i) => rows === next[i])) return prev;
  return next.map(rows => Number.isFinite(rows) ? Math.max(1, Math.trunc(rows)) : 1);
}

export function applyMeasuredRowUpdates(
  prev: readonly number[], lineCount: number, updates: ReadonlyMap<number, number> | Iterable<readonly [number, number]>,
): readonly number[] {
  if (lineCount <= 0) return prev.length ? [] : prev;
  // Copy only on shrink or the first change, even for a single-use iterator.
  let next = prev.length > lineCount ? prev.slice(0, lineCount) : undefined;
  for (const [index, rows] of updates) {
    if (!Number.isInteger(index) || index < 0 || index >= lineCount) continue;
    const nextRows = Math.max(1, Math.trunc(rows) || 1);
    if (!next) {
      if ((prev[index] ?? 1) === nextRows) continue;
      next = prev.slice();
      while (next.length < lineCount) next.push(1);
    }
    next[index] = nextRows;
  }
  return next ?? prev;
}

export function reconcileMeasuredRows(prev: readonly number[], lineCount: number, index: number, rows: number): readonly number[] {
  return applyMeasuredRowUpdates(prev, lineCount, [[index, rows]]);
}

export function buildMeasuredGutter(lineCount: number, measuredRows?: readonly number[]) {
  const labels: string[] = [];
  const offsets: number[] = [];
  let totalRows = 0;
  for (let i = 0; i < lineCount; i++) {
    const measured = measuredRows?.[i] ?? 1;
    const rows = Number.isFinite(measured) && measured >= 1 ? Math.trunc(measured) : 1;
    offsets.push(totalRows);
    totalRows += rows;
    labels.push(String(i + 1) + "\n".repeat(rows - 1));
  }
  return { labels: labels.join("\n"), offsets, totalRows };
}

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

type LineMapping = Pick<Preview, "lineMap" | "hasExpandedIncludes">;
export function mapPreviewLineToSource(renderedLine: number, filePath: string, remote?: LineMapping) {
  const map = remote?.lineMap;
  const entry = map?.[renderedLine - 1];
  if (entry?.renderedLine === renderedLine) return entry;
  if (map?.length || remote?.hasExpandedIncludes) return map?.find(item => item.renderedLine === renderedLine);
  return { renderedLine, sourceFile: filePath, sourceLine: renderedLine };
}

// Conditionals can shift lines even with no expanded includes. Never scroll to a
// different file's line just because its source line number happens to match.
export function mapSourceLineToPreview(line: number, filePath: string, remote?: LineMapping) {
  if (!remote?.lineMap?.length) return remote?.hasExpandedIncludes ? undefined : line;
  return remote.lineMap.find(item => item.sourceFile === filePath && item.sourceLine === line)?.renderedLine;
}

export type ConversionOverride = { revision: number; requested?: string; path?: string };

export function conversionTarget(requested: string | undefined, revision: number, override?: ConversionOverride) {
  return override?.revision === revision && override.requested === requested ? override.path : requested;
}

export function createRequestGate() {
  let revision = 0;
  return {
    begin() {
      const request = ++revision;
      return () => request === revision;
    },
    invalidate() { ++revision; },
  };
}

export type PreviewFrame = { doc: AsciiDocDocument; remote?: Preview; error?: string };

// A pending local analysis is useful for diagnostics, but should never replace the
// displayed (preprocessed) frame. Only a completed request publishes a new frame.
export function schedulePreview(source: string, attributes: Record<string, string>, analyze: (doc: AsciiDocDocument) => void,
  render: () => Promise<Preview>, publish: (frame: PreviewFrame) => void) {
  let active = true;
  let remoteTimer: ReturnType<typeof setTimeout> | undefined;
  const localTimer = setTimeout(() => {
    const doc = parseAsciiDoc(source, attributes);
    analyze(doc);
    remoteTimer = setTimeout(async () => {
      let frame: PreviewFrame;
      try { frame = { doc, remote: await render() }; }
      catch (reason) { frame = { doc, error: errorMessage(reason) }; }
      if (active) publish(frame);
    }, 130);
  }, 150);
  return () => {
    active = false;
    clearTimeout(localTimer);
    if (remoteTimer !== undefined) clearTimeout(remoteTimer);
  };
}

// Capture the outline and issue count once per analysis, independently of cursor movement.
export function previewAnalysis(doc: AsciiDocDocument, remote: Preview | undefined, filePath: string,
  settings: Pick<AsciiDocSettings, "enableInspections" | "customAttributes" | "disabledInspections">) {
  const outline = remote?.outline ?? buildOutline(doc);
  const diagnostics = !settings.enableInspections ? [] : remote?.diagnostics ?? runInspections(doc, doc.source, {
    filePath, customAttributes: settings.customAttributes, disabledInspections: settings.disabledInspections,
    enabledInspections: INSPECTION_CATALOG.map(rule => rule.id),
  });
  const warnings = remote?.preprocessorWarnings;
  let issues = warnings?.length ?? 0;
  for (const issue of diagnostics) if (issue.severity !== "info") issues++;
  return { outline, diagnostics, warnings, issues, breadcrumbs: (line: number) => getBreadcrumbsFromOutline(outline, line) };
}

export function previewContent(remote: Pick<Preview, "html" | "markdown"> | undefined, doc: AsciiDocDocument,
  html: boolean, options: HtmlRenderOptions) {
  return html ? remote?.html ?? renderAsciiDocHtml(doc, options) : remote?.markdown ?? renderAsciiDocToMarkdown(doc);
}

type Snapshot = { source: string; filePath: string; workspacePath?: string };
export async function standaloneHtml(snapshot: Snapshot, attributes: Record<string, string>,
  exportRpc: (input: Snapshot & { format: "html"; previewOnly: true }) => Promise<{ ok: boolean; htmlPreview?: string; message?: string }>) {
  let result: { ok: boolean; htmlPreview?: string; message?: string } | undefined;
  try {
    result = await exportRpc({ ...snapshot, format: "html", previewOnly: true });
  } catch {
    result = undefined;
  }
  if (result) {
    if (!result.ok || result.htmlPreview === undefined) {
      throw new Error(result.message || "HTML export failed.");
    }
    return result.htmlPreview;
  }
  return renderAsciiDocHtml(parseAsciiDoc(snapshot.source, attributes), { standalone: true });
}

// Identical absolute paths on different Paseo hosts must never share results.
export function workspaceIndexKey(hostId: string, directory?: string) {
  return directory ? JSON.stringify([hostId, directory]) : undefined;
}

// Both panels request the same complete index, including while a scan is in flight.
const indexes = new Map<string, { expires: number; result: Promise<WorkspaceIndex> }>();
const listeners = new Set<(key: string) => void>();
export function getWorkspaceIndex(key: string, load: () => Promise<WorkspaceIndex>) {
  const cached = indexes.get(key);
  if (cached && cached.expires > Date.now()) return cached.result;
  const result = load();
  indexes.delete(key);
  if (indexes.size >= 4) indexes.delete(indexes.keys().next().value!);
  indexes.set(key, { expires: Date.now() + 60_000, result });
  result.catch(() => { if (indexes.get(key)?.result === result) indexes.delete(key); });
  return result;
}

export function indexWarning(index?: WorkspaceIndex) {
  return index?.partialWarnings?.length ? `Partial index · ${index.partialWarnings.join(" · ")}` : undefined;
}

export function invalidateWorkspaceIndex(key?: string) {
  if (!key) return;
  indexes.delete(key);
  for (const notify of listeners) notify(key);
}

export function watchWorkspaceIndex(notify: (key: string) => void) {
  listeners.add(notify);
  return () => { listeners.delete(notify); };
}

export function openFile(layout: PluginWorkspaceLayout, path: string, lineStart?: number) {
  layout.open({ panelId: "paseo/file", params: lineStart ? { path, lineStart } : { path } });
}

export function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}
