import { useCallback, useEffect, useMemo, useRef, useState, type ComponentRef } from "react";
import { Pressable, Text, View } from "react-native";
import {
  openExternalUrl, PluginFileConflictError, PluginFileDeletedError, useActionHandler, useActionScope,
  useRpc, useSettings, useWorkspace, useWorkspaceLayout, type PluginFilePanelProps,
} from "@getpaseo/plugin/client";
import {
  copyText, HtmlFrame, Loading, Markdown, Modal, ScrollView, TextInput, useToast, type HtmlFrameHandle,
} from "@getpaseo/plugin/client/ui";
import { z } from "zod";
import {
  asciidocExportRpc, asciidocIndexWorkspaceRpc, asciidocRefactorIncludeRpc, asciidocRenderPreviewRpc, asciidocResolveTargetRpc,
  asciidocRunSnippetRpc, asciidocSettings, AsciiDocSettingsSchema, LayoutModeSchema,
  type AsciiDocSettings, type Diagnostic, type ExportFormat, type LayoutMode, type OutlineNode, type QuickFix,
} from "../shared/contracts.ts";
import { buildOutline, getBreadcrumbsAtLine, parseAsciiDoc, type AsciiDocDocument } from "../shared/asciidoc-ast.ts";
import { renderAsciiDocHtml, renderAsciiDocToMarkdown } from "../shared/asciidoc-renderer.ts";
import {
  applyQuickFix, createSuppressFileQuickFix, createSuppressLineQuickFix, INSPECTION_CATALOG, runInspections,
} from "../shared/asciidoc-inspections.ts";
import {
  addBlockIdToSection, admonitionToBlock, applySmartEnter, convertMacroAttributes, createAsciiDocTable, createLink, editAsciiDocTable,
  formatAsciiDocDocument, getCompletions, LIVE_TEMPLATES, parseClipboardTable, toggleInlineFormat, toggleTitle,
  type CompletionItem, type TableEditOp, type TextEditResult,
} from "../shared/asciidoc-editing.ts";
import {
  errorMessage, extractThemeColors, getCursorLineCol, getOffsetForLine, openFile, pane, previewImageOrigins, row, SegmentControl,
  SeverityBadge, smartEnterChange, stripPreviewBridge, stylesFor, toggleActions, ToolbarButton, wrap, type Theme,
} from "./ui-helpers.ts";

const fallbackSettings = AsciiDocSettingsSchema.parse({ safeMode: "secure" });
const tabSchema = z.object({
  layoutMode: LayoutModeSchema.optional(), showOutline: z.boolean().optional(), showDiagnostics: z.boolean().optional(),
  zoomPercent: z.number().min(50).max(200).optional(),
});
const formats = [
  ["bold", "Bold"], ["italic", "Italic"], ["mono", "Mono"], ["highlight", "Highlight"], ["strikethrough", "Strike"],
] as const;
const tableOps: Record<TableEditOp, string> = {
  insertRowAbove: "Insert row above", insertRowBelow: "Insert row below", deleteRow: "Delete row",
  moveRowUp: "Move row up", moveRowDown: "Move row down", insertColumnLeft: "Insert column left",
  insertColumnRight: "Insert column right", deleteColumn: "Delete column", moveColumnLeft: "Move column left",
  moveColumnRight: "Move column right",
};
const frameMessage = z.discriminatedUnion("type", [
  z.object({ type: z.literal("ready") }), z.object({ type: z.literal("lineClick"), line: z.int().positive() }),
  z.object({ type: z.literal("copyCode"), code: z.string() }),
  z.object({ type: z.literal("runCode"), language: z.string(), code: z.string() }),
  z.object({ type: z.literal("navigateLink"), href: z.string().min(1), kind: z.string().optional() }),
]);
const menus = { link: "Insert link", table: "Table", refactor: "Refactor & Format", insert: "Insert / Completions",
  export: "Export", run: "Run code on host", output: "Snippet output" };
type Menu = keyof typeof menus;
type Selection = { start: number; end: number };
type Preview = z.output<typeof asciidocRenderPreviewRpc.output>;
type BufferState = {
  base?: string; source: string; eol: string; conflict: boolean; deleted: boolean; error?: string; saving: boolean;
};

function useFileBuffer({ file, tab: { setModified } }: PluginFilePanelProps) {
  const toast = useToast();
  const [state, setState] = useState<BufferState>({ source: "", eol: "\n", conflict: false, deleted: false, saving: false });
  // Watch notifications and async completions can arrive between an edit and React's next render.
  const current = useRef(state);
  const generation = useRef(0);
  const patch = useCallback((next: Partial<BufferState>) => {
    current.current = { ...current.current, ...next };
    setState(current.current);
  }, []);
  const dirty = state.base !== undefined && (state.source !== state.base || state.conflict);
  useEffect(() => { setModified(dirty || state.saving); }, [dirty, state.saving, setModified]);
  useEffect(() => () => setModified(false), [setModified]);

  const reload = useCallback(async () => {
    const request = ++generation.current;
    const before = current.current.source;
    try {
      const raw = await file.readText();
      if (generation.current !== request) return;
      const base = raw.replace(/\r\n?/g, "\n");
      const source = current.current.source === before ? base : current.current.source;
      patch({ base, source, conflict: source !== base, eol: raw.match(/\r\n?|\n/)?.[0] ?? "\n", deleted: false, error: undefined });
    } catch (error) {
      if (generation.current !== request) return;
      if (error instanceof PluginFileDeletedError) patch({ deleted: true });
      else patch({ error: errorMessage(error) });
    }
  }, [file, patch]);
  useEffect(() => {
    const stop = file.watch(event => {
      const snapshot = current.current;
      ++generation.current;
      if (event.type === "deleted") patch({ deleted: true });
      else if (snapshot.saving || (snapshot.base !== undefined && snapshot.source !== snapshot.base)) {
        // Reading would acknowledge the new disk version and defeat writeText's conflict check.
        patch({ deleted: false, conflict: true });
      } else void reload();
    });
    void reload();
    return () => { ++generation.current; stop(); };
  }, [file, patch, reload]);
  async function save(force = false) {
    const { source, base, eol, conflict, deleted, saving } = current.current;
    if (saving || deleted || base === undefined || (conflict && !force) || (!conflict && source === base)) return;
    const request = ++generation.current;
    patch({ saving: true });
    try {
      await file.writeText(source.replaceAll("\n", eol), force ? { force: true } : undefined);
      if (request === generation.current) patch({ base: source, conflict: false, error: undefined });
      else if (!current.current.deleted && current.current.source === source) void reload();
      toast.show("Saved", { variant: "success" });
    } catch (error) {
      if (error instanceof PluginFileConflictError) patch({ conflict: true });
      else if (error instanceof PluginFileDeletedError) patch({ deleted: true });
      else toast.error(errorMessage(error));
    } finally { patch({ saving: false }); }
  }
  return { ...state, dirty, save, reload, edit: (source: string) => patch({ source }), latestSource: () => current.current.source };
}

function usePreview(source: string, filePath: string, workspacePath: string | undefined, theme: Theme,
  settings: AsciiDocSettings, zoomPercent: number, ready: boolean) {
  const render = useRpc(asciidocRenderPreviewRpc);
  const [reply, setReply] = useState<{ request: object; value?: Preview; error?: string }>();
  const { surface0, surface1, surface2, foreground, foregroundMuted, accent, border } = theme.colors;
  const request = useMemo(() => {
    const { themeMode, themeColors } = extractThemeColors(theme);
    return { filePath, workspacePath, source, themeMode, themeColors: settings.previewTheme === "auto" ? themeColors : undefined,
      settingsOverride: { zoomPercent } };
  }, [filePath, workspacePath, source, settings, zoomPercent, surface0, surface1, surface2, foreground, foregroundMuted, accent, border]);
  useEffect(() => {
    if (!ready) return;
    let active = true;
    const timer = setTimeout(() => {
      render(request).then(value => { if (active) setReply({ request, value }); },
        error => { if (active) setReply({ request, error: errorMessage(error) }); });
    }, 280);
    return () => { active = false; clearTimeout(timer); };
  }, [render, request, ready]);
  const remote = reply?.request === request ? reply.value : undefined;
  const doc = useMemo(() => parseAsciiDoc(source, settings.customAttributes), [source, settings]);
  const options = useMemo(() => ({ themeMode: request.themeMode, themeColors: request.themeColors,
    previewTheme: settings.previewTheme, zoomPercent, enableCodeExecution: settings.enableCodeExecution }), [request, settings, zoomPercent]);
  const outline = useMemo(() => remote?.outline ?? buildOutline(doc), [doc, remote]);
  const diagnostics = useMemo(() => !settings.enableInspections ? [] : remote?.diagnostics ?? runInspections(doc, source, {
    filePath, customAttributes: settings.customAttributes, disabledInspections: settings.disabledInspections,
    enabledInspections: INSPECTION_CATALOG.map(rule => rule.id),
  }), [doc, remote, settings, source, filePath]);
  return { doc, remote, metadata: reply?.value, options, outline, diagnostics, error: reply?.request === request ? reply.error : undefined };
}

function Outline({ nodes, theme, line, jump }: { nodes: OutlineNode[]; theme: Theme; line: number; jump(line: number): void }) {
  const styles = stylesFor(theme);
  return <ScrollView style={pane} keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 8 }}>
    <Text style={styles.title}>Outline</Text>
    {!nodes.length && <Text style={styles.muted}>No sections or blocks</Text>}
    {nodes.map(function entry(node): React.JSX.Element {
      const active = node.line <= line && line <= node.endLine;
      return <View key={node.id}>
        <Pressable accessibilityRole="button" onPress={() => jump(node.line)} style={{ ...row, paddingVertical: 7 }}>
          <Text numberOfLines={2} style={[styles.muted, { flex: 1 }, active && { color: theme.colors.foreground, fontWeight: "600" }]}>
            {node.kind === "section" ? "" : `${node.kind} · `}{node.title}
          </Text>
          <Text style={styles.muted}>{node.line}</Text>
        </Pressable>
        {!!node.children.length && <View style={{ paddingLeft: 12 }}>{node.children.map(entry)}</View>}
      </View>;
    })}
  </ScrollView>;
}

function Diagnostics({ theme, issues, warnings, jump, fix }: {
  theme: Theme; issues: Diagnostic[]; warnings?: string[]; jump(line: number): void; fix(value: QuickFix): void;
}) {
  const styles = stylesFor(theme);
  return <ScrollView style={{ maxHeight: "35%", borderTopWidth: 1, borderColor: theme.colors.border }}
    keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 8 }}>
    <Text style={styles.title}>Diagnostics · {issues.length}</Text>
    {!issues.length && !warnings?.length && <Text style={styles.muted}>No issues</Text>}
    {warnings?.map((warning, i) => <Text key={i} style={[styles.text, { color: theme.colors.statusWarning }]}>{warning}</Text>)}
    {issues.map((issue, i) => <View key={`${issue.ruleId}:${issue.line}:${i}`} style={styles.item}>
      <Pressable accessibilityRole="button" onPress={() => jump(issue.line)}>
        <View style={wrap}>
          <SeverityBadge theme={theme} severity={issue.severity} />
          <Text style={styles.muted}>L{issue.line} · {issue.ruleId}</Text>
        </View>
        <Text style={styles.text}>{issue.message}</Text>
      </Pressable>
      <View style={wrap}>
        {issue.quickFixes.map((value, index) => <ToolbarButton key={index} theme={theme} active
          label={`Apply Quick Fix: ${value.title}`} onPress={() => fix(value)} />)}
        <ToolbarButton theme={theme} label="Suppress line" onPress={() => fix(createSuppressLineQuickFix(issue.ruleId, issue.line))} />
        <ToolbarButton theme={theme} label="Suppress file" onPress={() => fix(createSuppressFileQuickFix(issue.ruleId))} />
      </View>
    </View>)}
  </ScrollView>;
}

function SourceEditor({ theme, doc, source, selection, setSelection, onChange, softWrap, focusRequest }: {
  theme: Theme; doc: AsciiDocDocument; source: string; selection: Selection; setSelection(value: Selection): void;
  onChange(value: string): void; softWrap: boolean; focusRequest: number;
}) {
  const input = useRef<ComponentRef<typeof TextInput>>(null);
  const enter = useRef<Selection | null>(null);
  const nativeCaret = useRef<number | null>(null);
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const styles = stylesFor(theme);
  const [width, setWidth] = useState(0);
  const [height, setHeight] = useState(0);
  const lineHeight = Math.ceil(styles.code.fontSize * 1.55);
  const charWidth = styles.code.fontSize * 0.61;
  const gutter = Math.ceil(String(doc.lines.length).length * charWidth) + 20;
  const metrics = useMemo(() => {
    const columns = Math.max(1, Math.floor((width - gutter - 16) / charWidth));
    let max = 0, count = 0;
    const offsets: number[] = [];
    const labels = doc.lines.map((line, i) => {
      max = Math.max(max, line.length);
      offsets.push(count);
      const rows = softWrap && width > gutter + 16 ? Math.max(1, Math.ceil(line.length / columns)) : 1;
      count += rows;
      return String(i + 1) + "\n".repeat(rows - 1);
    });
    return { labels: labels.join("\n"), offsets, max };
  }, [doc, width, gutter, charWidth, softWrap]);
  useEffect(() => {
    if (!focusRequest) return;
    const line = getCursorLineCol(source, selection.start).line;
    const timer = setTimeout(() => {
      input.current?.focus();
      scroll.current?.scrollTo({ y: Math.max(0, ((metrics.offsets[line - 1] ?? 0) - 2) * lineHeight), animated: false });
    }, 0);
    return () => clearTimeout(timer);
  }, [focusRequest]);
  const body = <View style={{ flexDirection: "row", flexGrow: 1, minWidth: softWrap ? 0 : Math.max(width, gutter + 32 + metrics.max * charWidth) }}>
    <Text accessible={false} style={{ ...styles.code, lineHeight, width: gutter, paddingTop: 8, paddingRight: 8, textAlign: "right",
      color: theme.colors.foregroundMuted, borderRightWidth: 1, borderColor: theme.colors.border }}>{metrics.labels}</Text>
    <TextInput ref={input} accessibilityLabel="AsciiDoc source" multiline autoCapitalize="none" autoCorrect={false}
      spellCheck={false} scrollEnabled={false} value={source} selection={selection}
      onKeyPress={({ nativeEvent }) => { enter.current = nativeEvent.key === "Enter" ? selection : null; }}
      onChangeText={next => {
        // Pasting or undoing a single newline looks identical without the key event.
        const cursor = enter.current;
        enter.current = null;
        nativeCaret.current = null;
        const edit = cursor && smartEnterChange(source, next, cursor);
        if (!edit) return onChange(next);
        const { line } = getCursorLineCol(source, cursor.start);
        if (doc.blocks.some(b => b.line <= line && line <= b.endLine &&
          ["source", "listing", "literal", "comment", "passthrough"].includes(b.kind))) return onChange(next);
        nativeCaret.current = cursor.start + 1;
        onChange(edit.text);
        setSelection({ start: edit.selectionStart, end: edit.selectionEnd });
      }}
      onSelectionChange={({ nativeEvent: { selection: next } }) => {
        // Native input may report the original newline's caret after we completed the edit.
        const stale = next.start === nativeCaret.current && next.start === next.end;
        nativeCaret.current = null;
        if (!stale && (next.start !== selection.start || next.end !== selection.end)) setSelection(next);
      }}
      onContentSizeChange={event => setHeight(event.nativeEvent.contentSize.height)}
      style={{ ...styles.code, flex: 1, minWidth: 0, minHeight: height, lineHeight, textAlignVertical: "top", padding: 8,
        backgroundColor: theme.colors.surface0, borderWidth: 0 }} />
  </View>;
  return <ScrollView ref={scroll} style={pane} contentContainerStyle={{ flexGrow: 1 }} onLayout={event => setWidth(event.nativeEvent.layout.width)}
    keyboardShouldPersistTaps="handled">
    {softWrap ? body : <ScrollView horizontal contentContainerStyle={{ flexGrow: 1 }} keyboardShouldPersistTaps="handled">{body}</ScrollView>}
  </ScrollView>;
}

function completionStart(source: string, start: number, item: CompletionItem) {
  const before = source.slice(0, start);
  let prefix: string;
  switch (item.kind) {
    case "attribute": prefix = /\{([^{}\s]*)$/.exec(before)?.[1] ?? ""; break;
    case "anchor": prefix = /(?:<<|xref:|#)([^<>#\s]*)$/.exec(before)?.[1] ?? ""; break;
    case "file": prefix = /(?:include::|image::?|xref:)([^\s\[\]]*)$/.exec(before)?.[1] ?? ""; break;
    case "language": prefix = /[\w+#.-]+$/.exec(before)?.[0] ?? ""; break;
    default: prefix = /[\w-]+$/.exec(before)?.[0] ?? "";
  }
  return item.label.toLowerCase().startsWith(prefix.toLowerCase()) ? start - prefix.length : start;
}

type WorkspaceCompletions = {
  workspaceFiles: string[]; workspaceAnchors: string[]; workspaceAttributes: string[];
};

function useWorkspaceCompletions(open: boolean, workspacePath: string | undefined, filePath: string) {
  const load = useRpc(asciidocIndexWorkspaceRpc);
  const [cache, setCache] = useState<{ path: string; time: number; items: WorkspaceCompletions }>();
  const [error, setError] = useState("");
  const current = cache?.path === workspacePath ? cache : undefined;
  useEffect(() => {
    if (!open || !workspacePath || (current && Date.now() - current.time < 60_000)) return;
    let active = true;
    setError("");
    load({ workspacePath, includeDiagnostics: false }).then(({ files, symbols }) => {
      if (!active) return;
      // The index is workspace-relative; includes and xrefs resolve beside the edited file.
      const here = files.find(file => file.filePath === filePath)?.relativePath.split(/[\\/]/).slice(0, -1) ?? [];
      const workspaceFiles = files.map(file => {
        const parts = file.relativePath.split(/[\\/]/);
        let common = 0;
        while (common < here.length && here[common] === parts[common]) common++;
        return "../".repeat(here.length - common) + parts.slice(common).join("/");
      });
      setCache({ path: workspacePath, time: Date.now(), items: {
        workspaceFiles,
        workspaceAnchors: symbols.filter(s => s.kind === "anchor").map(s => s.name),
        workspaceAttributes: symbols.filter(s => s.kind === "attribute").map(s => s.name),
      } });
    }, reason => { if (active) setError(errorMessage(reason)); });
    return () => { active = false; };
  }, [open, workspacePath, filePath, load, current]);
  return { items: current?.items, error, loading: !!workspacePath && !current && !error };
}

type Intent = "admonition" | "section" | "positionalToNamed" | "namedToPositional";
function AuthorMenu({ menu, theme, doc, source, selection, attributes, workspace, close, apply, tableEdit, format, refactor,
  include, exportFile, snippet, execute, output }: {
  menu: Menu; theme: Theme; doc: AsciiDocDocument; source: string; selection: Selection; attributes?: Record<string, string>;
  workspace: ReturnType<typeof useWorkspaceCompletions>;
  close(): void; apply(edit: TextEditResult): void; tableEdit(op: TableEditOp): void; format(): void; refactor(intent: Intent): void;
  include(mode: "inline" | "extract", target: string): Promise<void>; exportFile(format: ExportFormat | "copy"): Promise<void>;
  snippet?: { language: string; code: string }; execute(): Promise<void>; output: string;
}) {
  const styles = stylesFor(theme);
  const toast = useToast();
  const { start, end } = selection;
  const [url, setUrl] = useState("");
  const [label, setLabel] = useState(source.slice(start, end));
  const [rows, setRows] = useState("3");
  const [cols, setCols] = useState("2");
  const [header, setHeader] = useState(true);
  const [pasted, setPasted] = useState("");
  const [target, setTarget] = useState("");
  const [busy, setBusy] = useState(false);
  const [completionLimit, setCompletionLimit] = useState(100);
  const completions = useMemo(() => menu === "insert" ? getCompletions(doc, source, start, {
    ...workspace.items, workspaceAttributes: [...Object.keys(attributes ?? {}), ...(workspace.items?.workspaceAttributes ?? [])],
  }).filter(item => item.kind !== "template") : [], [menu, source, doc, start, attributes, workspace.items]);
  const field = (name: string, value: string, change: (value: string) => void, multiline = false) =>
    <TextInput accessibilityLabel={name} placeholder={name} placeholderTextColor={theme.colors.foregroundMuted} value={value}
      autoCorrect={false} autoCapitalize="none" onChangeText={change} editable={!busy} multiline={multiline}
      style={[styles.input, multiline && { minHeight: 90, maxHeight: 200, textAlignVertical: "top" }]} />;
  const button = (name: string, handler: () => void | Promise<void>, active = false, disabled = false) =>
    <ToolbarButton theme={theme} key={name} label={name} active={active} disabled={busy || disabled} onPress={async () => {
      setBusy(true);
      try { await handler(); } catch (error) { toast.error(errorMessage(error)); }
      finally { setBusy(false); }
    }} />;
  function insert(value: string, from = start) {
    const offset = from + value.length;
    apply({ text: source.slice(0, from) + value + source.slice(end), selectionStart: offset, selectionEnd: offset });
  }
  const completion = (item: CompletionItem) => button(`${item.label} · ${item.detail}`, () =>
    insert(item.insertText, start === end ? completionStart(source, start, item) : start));
  return <Modal title={menus[menu]} open onOpenChange={open => { if (!open && !busy) close(); }}>
    <Modal.Content>
      {menu === "link" && <>
        {field("URL or target", url, setUrl)}{field("Link label", label, setLabel)}
        {button("Insert link", () => apply(createLink(source, start, end, url, label)), true, !url.trim())}
      </>}
      {menu === "table" && <>
        <Text style={styles.title}>Create table</Text>
        <Text style={styles.muted}>Rows</Text>{field("Rows", rows, setRows)}
        <Text style={styles.muted}>Columns</Text>{field("Columns", cols, setCols)}
        <View style={wrap}>
          {button(header ? "Header: on" : "Header: off", () => setHeader(!header), header)}
          {button("Create table", () => insert(createAsciiDocTable(Number(rows), Number(cols), { hasHeader: header })), true)}
        </View>
        <Text style={styles.title}>Paste CSV, TSV or Markdown table</Text>
        {field("Paste table data", pasted, setPasted, true)}
        {button("Insert pasted table", () => {
          const table = parseClipboardTable(pasted);
          if (!table) throw new Error("Check column counts and delimiters in the pasted data.");
          insert(table);
        }, false, !pasted.trim())}
        <Text style={styles.title}>Edit at cursor</Text>
        <View style={wrap}>{(Object.keys(tableOps) as TableEditOp[]).map(op => button(tableOps[op], () => tableEdit(op)))}</View>
      </>}
      {(menu === "refactor" || menu === "insert") && button("Smart Enter", () => {
        const edit = applySmartEnter(source, start);
        if (edit) apply(edit);
        else toast.show("No statement to complete at the cursor.");
      }, false, start !== end)}
      {menu === "refactor" && <>
        {button("Reformat Document", format, true)}
        {button("Admonition → Block", () => refactor("admonition"))}
        {button("Add Section ID", () => refactor("section"))}
        {button("Macro: Positional → Named", () => refactor("positionalToNamed"))}
        {button("Macro: Named → Positional", () => refactor("namedToPositional"))}
        <Text style={styles.title}>Includes</Text>
        <Text style={styles.muted}>Extract creates a new file from the selected lines. Inline keeps the original file.</Text>
        {field("Relative path, e.g. parts/intro.adoc", target, setTarget)}
        <View style={wrap}>
          {button("Extract Include", () => include("extract", target.trim()), false, !target.trim())}
          {button("Inline Include", () => include("inline", ""))}
        </View>
      </>}
      {menu === "insert" && <>
        <Text style={styles.title}>Completions</Text>
        {workspace.loading && <Text style={styles.muted}>Loading workspace completions…</Text>}
        {!!workspace.error && <Text style={styles.muted}>Workspace completions unavailable: {workspace.error}</Text>}
        {!workspace.loading && !completions.length && <Text style={styles.muted}>No matches at the cursor</Text>}
        <View style={wrap}>{completions.slice(0, completionLimit).map(completion)}</View>
        {completions.length > completionLimit && button("Show more completions", () => setCompletionLimit(n => n + 100))}
        <Text style={styles.title}>Live Templates</Text><View style={wrap}>{LIVE_TEMPLATES.map(completion)}</View>
      </>}
      {menu === "export" && <>
        <Text style={styles.muted}>Export the current draft beside the source file.</Text>
        <View style={wrap}>{(["html", "pdf", "docx"] as const).map(format => button(format.toUpperCase(), () => exportFile(format)))}</View>
        {button("Copy HTML", () => exportFile("copy"))}
      </>}
      {menu === "run" && snippet && <>
        <Text style={styles.title}>Review this {snippet.language} snippet before running it.</Text>
        <Text selectable style={styles.code}>{snippet.code}</Text>
        {button(busy ? "Running…" : "Run on host", execute, true)}
      </>}
      {menu === "output" && <Text selectable style={styles.code}>{output}</Text>}
      {button("Close", close)}
    </Modal.Content>
  </Modal>;
}

export function AdocPanel(props: PluginFilePanelProps) {
  return <FilePanel key={props.file.path} {...props} />;
}

function FilePanel(props: PluginFilePanelProps) {
  const { file, tab, theme, layout, workspaceId, params, revision } = props;
  const buffer = useFileBuffer(props);
  const { source, dirty, conflict, saving, deleted } = buffer;
  const ready = buffer.base !== undefined;
  const config = useSettings(asciidocSettings);
  // The SDK reparses settings on every render. Keep derived work stable until the stored revision changes.
  const revisionKey = config.status === "ready" ? config.revision : null;
  const settings = useMemo(() => config.status === "ready" ? config.values : fallbackSettings, [revisionKey]);
  const workspacePath = useWorkspace(workspaceId, w => w.directory) ?? undefined;
  const workspaceLayout = useWorkspaceLayout(workspaceId);
  const context = { filePath: file.path, workspacePath };
  const toast = useToast();
  const styles = stylesFor(theme);
  const saved = tabSchema.safeParse(tab.state).data;
  const prefs = {
    layoutMode: saved?.layoutMode ?? settings.defaultLayout,
    showOutline: saved?.showOutline ?? (settings.showStructureOutline && !layout.compact),
    showDiagnostics: saved?.showDiagnostics ?? false,
    zoomPercent: saved?.zoomPercent ?? settings.zoomPercent,
  };
  const { layoutMode, showOutline, showDiagnostics, zoomPercent } = prefs;
  const update = (patch: Partial<typeof prefs>) => tab.setState({ ...prefs, ...patch });
  const setLayout = (mode: LayoutMode) => update({ layoutMode: mode });
  const toggleOutline = () => update({ showOutline: !showOutline });
  const toggleDiagnostics = () => update({ showDiagnostics: !showDiagnostics });
  const zoom = (percent: number) => update({ zoomPercent: Math.max(50, Math.min(200, percent)) });
  const [selection, setSelection] = useState<Selection>({ start: 0, end: 0 });
  const [focusRequest, setFocusRequest] = useState(0);
  const [menu, setMenu] = useState<Menu>();
  const workspace = useWorkspaceCompletions(menu === "insert", workspacePath, file.path);
  const [snippet, setSnippet] = useState<{ code: string; language: string }>();
  const [output, setOutput] = useState("");
  const [frameFailed, setFrameFailed] = useState(false);
  const frameRef = useRef<HtmlFrameHandle>(null);
  const refactorInclude = useRpc(asciidocRefactorIncludeRpc);
  const exportRpc = useRpc(asciidocExportRpc);
  const runSnippet = useRpc(asciidocRunSnippetRpc);
  const resolveTarget = useRpc(asciidocResolveTargetRpc);
  const { doc, remote, metadata, options, outline, diagnostics, error } = usePreview(
    source, file.path, workspacePath, theme, settings, zoomPercent, ready,
  );
  const { start, end } = selection;
  const { line, col } = useMemo(() => getCursorLineCol(source, start), [source, start]);
  const crumbs = useMemo(() => getBreadcrumbsAtLine(doc, line), [doc, line]);
  const issues = diagnostics.filter(issue => issue.severity !== "info").length + (remote?.preprocessorWarnings.length ?? 0);
  // Current Paseo exports a React forwardRef object; some clients expose a function instead.
  const useFrame = settings.previewRenderer === "html" && !frameFailed && (typeof HtmlFrame === "function" ||
    (typeof HtmlFrame === "object" && HtmlFrame !== null && "render" in HtmlFrame));
  const showPreview = layoutMode !== "editor";
  const html = useMemo(() => showPreview && useFrame ? remote?.html || renderAsciiDocHtml(doc, options) : "",
    [showPreview, useFrame, remote, doc, options]);
  const csp = useMemo(() => ({ resourceDomains: previewImageOrigins(html, settings.safeMode) }), [html, settings.safeMode]);
  const markdown = useMemo(() => showPreview && !useFrame ? remote?.markdown || renderAsciiDocToMarkdown(doc) : "",
    [showPreview, useFrame, remote, doc]);
  function syncLine() {
    if (settings.syncScroll) frameRef.current?.postMessage({ type: "scrollToLine", line });
  }
  useEffect(syncLine, [line, settings.syncScroll]);
  function jump(target: number, reveal = true) {
    const offset = getOffsetForLine(source, target);
    setSelection({ start: offset, end: offset });
    if (reveal && layoutMode === "preview") setLayout("split");
    if (reveal || layoutMode !== "preview") setFocusRequest(n => n + 1);
    frameRef.current?.postMessage({ type: "scrollToLine", line: target });
  }
  useEffect(() => {
    if (ready && params.lineStart) jump(params.lineStart);
  }, [params.lineStart, ready, revision]);
  useEffect(() => {
    if (start > source.length || end > source.length) setSelection({ start: Math.min(start, source.length), end: Math.min(end, source.length) });
  }, [source, start, end]);
  function apply(edit: TextEditResult) {
    if (buffer.latestSource() !== source) {
      toast.error("The draft changed. Retry the edit on the latest text.");
      return;
    }
    buffer.edit(edit.text);
    setSelection({ start: edit.selectionStart, end: edit.selectionEnd });
    setMenu(undefined);
    if (layoutMode === "preview") setLayout("editor");
    setFocusRequest(n => n + 1);
  }
  function replace(text: string, offset = Math.min(start, text.length)) {
    apply({ text, selectionStart: offset, selectionEnd: offset });
  }
  function inline(kind: typeof formats[number][0]) { apply(toggleInlineFormat(source, start, end, kind)); }
  function title() { apply(toggleTitle(source, start)); }
  function format() { replace(formatAsciiDocDocument(source, settings)); }
  function tableEdit(op: TableEditOp) {
    const result = editAsciiDocTable(source, line, col, op);
    if (!result.ok) return toast.error(result.reason);
    replace(result.text);
    toast.show(result.message);
  }
  function refactor(intent: Intent) {
    const result = intent === "section" ? addBlockIdToSection(source, line) : intent === "admonition"
      ? admonitionToBlock(source, line) : convertMacroAttributes(source, line, intent);
    if (!result.ok) return toast.error(result.reason);
    replace(result.text);
  }
  async function include(mode: "inline" | "extract", targetRelativePath: string) {
    const endLine = getCursorLineCol(source, Math.max(start, end - 1)).line;
    const result = await refactorInclude({ ...context, source, mode, startLine: line, endLine, targetRelativePath });
    toast.show(result.message);
    replace(result.updatedSource, getOffsetForLine(result.updatedSource, line));
  }
  function fix(value: QuickFix) {
    try {
      const next = applyQuickFix(source, value);
      replace(next, getOffsetForLine(next, value.startLine));
    } catch (reason) { toast.error(errorMessage(reason)); }
  }
  async function copy(text: string) {
    await copyText(text);
    toast.show("Copied", { variant: "success" });
  }
  async function exportFile(format: ExportFormat | "copy") {
    if (format === "copy") await copy(remote?.html ? stripPreviewBridge(remote.html) : renderAsciiDocHtml(doc, { ...options, standalone: true }));
    else {
      const result = await exportRpc({ ...context, format, source });
      if (!result.ok) return toast.error(result.message);
      toast.show(result.message, { variant: "success" });
    }
    setMenu(undefined);
  }
  async function execute() {
    if (!snippet || !settings.enableCodeExecution) return toast.error("Code execution is disabled.");
    const result = await runSnippet({ ...context, ...snippet });
    setOutput([`${result.ok ? "Completed" : "Failed"} · exit ${result.exitCode ?? "—"} · ${result.durationMs} ms`,
      result.stdout, result.stderr, result.error].filter(Boolean).join("\n"));
    setMenu("output");
  }
  async function onMessage(message: unknown) {
    const parsed = frameMessage.safeParse(message);
    if (!parsed.success) return;
    const event = parsed.data;
    try {
      if (event.type === "ready") return syncLine();
      if (event.type === "lineClick") return jump(event.line);
      if (event.type === "copyCode") return await copy(event.code);
      if (event.type === "runCode") {
        if (!settings.enableCodeExecution) return toast.error("Code execution is disabled.");
        setSnippet({ language: event.language, code: event.code });
        setMenu("run");
        return;
      }
      const { href, kind } = event;
      const external = /^(?:https?:\/\/|mailto:)/i;
      if (external.test(href)) return await openExternalUrl(href);
      if (href.startsWith("#")) {
        const anchor = doc.anchors.find(item => item.id === href.slice(1));
        if (anchor) return jump(anchor.line, false);
      }
      const xref = kind === "xref" || href.startsWith("xref:") || href.startsWith("#");
      const result = await resolveTarget({ ...context, target: href.replace(/^xref:/, ""),
        kind: xref ? "xref" : kind === "include" || kind === "image" ? kind : "link" });
      if (result.externalUrl && external.test(result.externalUrl)) return await openExternalUrl(result.externalUrl);
      if (!result.resolved || !result.targetPath) return toast.error(result.reason ?? "Could not resolve link");
      if (result.targetPath === file.path) jump(result.line ?? 1, false);
      else openFile(workspaceLayout, result.targetPath, result.line);
    } catch (reason) { toast.error(errorMessage(reason)); }
  }

  const scope = useActionScope("asciidoc-editor", { active: ready });
  useActionHandler("asciidoc.bold", () => inline("bold"), { scope });
  useActionHandler("asciidoc.italic", () => inline("italic"), { scope });
  useActionHandler("asciidoc.mono", () => inline("mono"), { scope });
  useActionHandler("asciidoc.highlight", () => inline("highlight"), { scope });
  useActionHandler("asciidoc.strike", () => inline("strikethrough"), { scope });
  useActionHandler("asciidoc.title", title, { scope });
  useActionHandler("asciidoc.link", () => setMenu("link"), { scope });
  useActionHandler("asciidoc.reformat", format, { scope });
  useActionHandler("asciidoc.save", () => buffer.save(), { scope });
  useActionHandler("asciidoc.layout.editor", () => setLayout("editor"), { scope });
  useActionHandler("asciidoc.layout.split", () => setLayout("split"), { scope });
  useActionHandler("asciidoc.layout.preview", () => setLayout("preview"), { scope });
  useActionHandler(toggleActions["asciidoc.toggleOutline"], toggleOutline, { scope });
  useActionHandler(toggleActions["asciidoc.toggleDiagnostics"], toggleDiagnostics, { scope });

  const button = (label: string, onPress: () => void, active = false, disabled = false, icon?: string) =>
    <ToolbarButton key={label} theme={theme} label={label} onPress={onPress} active={active} disabled={disabled} icon={icon} />;
  const warning = (label: string) => <Text style={[styles.muted, { color: theme.colors.statusWarning, flexShrink: 1 }]}>{label}</Text>;
  const banner = deleted || conflict || buffer.error ? <View style={{ ...wrap, padding: 8, backgroundColor: theme.colors.surface1 }}>
    {deleted ? <>
      {warning("File deleted on disk. Copy your draft before closing.")}
      {ready && button("Copy draft", () => { void copy(source).catch(reason => toast.error(errorMessage(reason))); })}
      {button("Retry", buffer.reload, false, saving || dirty)}
    </> : conflict ? <>
      {warning("File changed on disk. Keep your draft or reload the disk version.")}
      {button("Discard & reload", buffer.reload, false, saving)}
      {button("Save anyway", () => buffer.save(true), true, saving)}
    </> : button(dirty ? "Discard & reload" : "Retry", buffer.reload, false, saving)}
    {!!buffer.error && warning(buffer.error)}
  </View> : null;
  if (!ready) return banner ?? <Loading />;
  const stacked = layout.compact || settings.splitDirection === "horizontal";
  const antora = metadata?.antoraContext;
  return <View style={{ ...pane, backgroundColor: theme.colors.surface0 }}>
    <ScrollView horizontal style={{ flexGrow: 0, flexShrink: 0 }} contentContainerStyle={styles.bar} keyboardShouldPersistTaps="always">
      <SegmentControl<LayoutMode> theme={theme} options={["editor", "split", "preview"]} value={layoutMode} onChange={setLayout} />
      {button(saving ? "Saving…" : "Save", () => buffer.save(), dirty, !dirty || saving || conflict || deleted, "Save")}
      {button("Discard", buffer.reload, false, !dirty || saving || deleted || conflict)}
      {formats.map(([kind, label]) => button(label, () => inline(kind)))}
      {button("Title", title)}{button("Link", () => setMenu("link"))}
      {button("Table", () => setMenu("table"), false, false, "Table")}
      {button("Refactor & Format", () => setMenu("refactor"))}
      {button("Insert", () => setMenu("insert"), false, false, "Plus")}
      {button("Outline", toggleOutline, showOutline, false, "ListTree")}
      {button(`Diagnostics · ${issues}`, toggleDiagnostics, showDiagnostics, false, "TriangleAlert")}
      {button("Export", () => setMenu("export"), false, false, "Download")}
      {button("−", () => zoom(zoomPercent - 10), false, !useFrame || zoomPercent <= 50)}
      {button(`${zoomPercent}%`, () => zoom(100), false, !useFrame)}
      {button("+", () => zoom(zoomPercent + 10), false, !useFrame || zoomPercent >= 200)}
    </ScrollView>
    {banner}
    <View style={{ ...pane, flexDirection: layout.compact ? "column" : "row" }}>
      {showOutline && <View style={{ width: layout.compact ? "100%" : "23%", height: layout.compact ? "25%" : "100%",
        backgroundColor: theme.colors.surface1, maxWidth: layout.compact ? undefined : 300 }}>
        <Outline theme={theme} nodes={outline} line={line} jump={jump} />
      </View>}
      <View style={{ ...pane, gap: 1, backgroundColor: theme.colors.border, flexDirection: settings.previewPosition === "left"
        ? stacked ? "column-reverse" : "row-reverse" : stacked ? "column" : "row" }}>
        {layoutMode !== "preview" && <View style={{ ...pane, backgroundColor: theme.colors.surface0 }}>
          <SourceEditor theme={theme} source={source} doc={doc} selection={selection} setSelection={setSelection}
            onChange={buffer.edit} softWrap={settings.softWrap} focusRequest={focusRequest} />
        </View>}
        {showPreview && <View style={{ ...pane, backgroundColor: theme.colors.surface0 }}>
          {useFrame ? <HtmlFrame fill ref={frameRef} html={html} csp={csp} onMessage={onMessage} onError={event => {
            if (event.type === "load" || event.type === "script" || event.type === "navigation") setFrameFailed(true);
            toast.error(event.message);
          }} /> : <ScrollView style={pane} contentContainerStyle={{ padding: layout.compact ? 10 : 18 }}>
            <Markdown>{markdown || "_Empty preview_"}</Markdown>
          </ScrollView>}
        </View>}
      </View>
    </View>
    {showDiagnostics && <Diagnostics theme={theme} issues={diagnostics} warnings={remote?.preprocessorWarnings} jump={jump} fix={fix} />}
    <ScrollView horizontal style={{ flexGrow: 0, flexShrink: 0 }} contentContainerStyle={styles.bar} keyboardShouldPersistTaps="handled">
      <Text style={styles.muted}>{line}:{col}</Text>
      {crumbs.map(crumb => <Pressable key={crumb.id} accessibilityRole="button" onPress={() => jump(crumb.line)}>
        <Text style={styles.muted}>› {crumb.title}</Text>
      </Pressable>)}
      {antora?.isAntora && <Text style={{ ...styles.muted, color: theme.colors.accent }}>
        Antora · {[antora.componentName, antora.moduleName].filter(Boolean).join(" / ")}
      </Text>}
      <Text style={styles.muted}>.asciidoctorconfig · {metadata?.configFiles.length ?? "—"}</Text>
      {!!error && warning(`Local preview · ${error}`)}
      {(config.status === "error" || config.status === "invalid") && warning(`Settings unavailable · ${config.error}`)}
    </ScrollView>
    {menu && <AuthorMenu key={menu} menu={menu} theme={theme} doc={doc} source={source} selection={selection}
      attributes={remote?.attributes} workspace={workspace} close={() => setMenu(undefined)} apply={apply} tableEdit={tableEdit} format={format}
      refactor={refactor} include={include} exportFile={exportFile} snippet={snippet} execute={execute} output={output} />}
  </View>;
}
