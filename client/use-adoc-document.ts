import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  openExternalUrl, PluginFileConflictError, PluginFileDeletedError, useRpc, useWorkspace, useWorkspaceLayout,
  type PluginFilePanelProps,
} from "@getpaseo/plugin/client";
import { copyText, useToast, type HtmlFrameHandle } from "@getpaseo/plugin/client/ui";
import { z } from "zod";
import {
  asciidocExportRpc, asciidocIndexWorkspaceRpc, asciidocRefactorIncludeRpc, asciidocRenderPreviewRpc, asciidocResolveTargetRpc,
  asciidocRunSnippetRpc, type AsciiDocSettings, type ExportFormat, type LayoutMode, type QuickFix,
} from "../shared/contracts.ts";
import { parseAsciiDoc } from "../shared/asciidoc-ast.ts";
import { applyQuickFix } from "../shared/asciidoc-inspections.ts";
import {
  addBlockIdToSection, admonitionToBlock, convertMacroAttributes, editAsciiDocTable, formatAsciiDocDocument,
  toggleInlineFormat, toggleTitle, type TableEditOp, type TextEditResult,
} from "../shared/asciidoc-editing.ts";
import {
  createRequestGate, errorMessage, extractThemeColors, getCursorLineCol, getOffsetForLine, getWorkspaceIndex,
  invalidateWorkspaceIndex, mapPreviewLineToSource, mapSourceLineToPreview, normalizeEditorInput, openFile,
  previewAnalysis, previewContent, restoreFileEol, schedulePreview, standaloneHtml, watchWorkspaceIndex, workspaceIndexKey,
  type PreviewFrame, type Selection, type Theme, type WorkspaceIndex,
} from "./ui-helpers.ts";

export type Menu = "format" | "link" | "table" | "refactor" | "insert" | "export" | "run" | "output";
type Intent = "admonition" | "section" | "positionalToNamed" | "namedToPositional";
type BufferState = {
  base?: string; source: string; eol: "\n" | "\r\n"; conflict: boolean; deleted: boolean; error?: string; saving: boolean;
};
const frameMessage = z.discriminatedUnion("type", [
  z.object({ type: z.literal("ready") }), z.object({ type: z.literal("lineClick"), line: z.int().positive(), file: z.string().optional() }),
  z.object({ type: z.literal("copyCode"), code: z.string() }),
  z.object({ type: z.literal("runCode"), language: z.string(), code: z.string() }),
  z.object({ type: z.literal("navigateLink"), href: z.string().min(1), kind: z.string().optional() }),
]);

export function useWorkspaceIndex(key: string | undefined, directory?: string, revision?: number) {
  const load = useRpc(asciidocIndexWorkspaceRpc);
  const [state, setState] = useState<{ key: string; index?: WorkspaceIndex; error?: string; loading: boolean }>();
  useEffect(() => {
    if (!key || !directory) return;
    const requests = createRequestGate();
    const refresh = (changed: string) => {
      if (changed !== key) return;
      const current = requests.begin();
      setState(old => ({ key, index: old?.key === key ? old.index : undefined, loading: true }));
      getWorkspaceIndex(key, () => load({ workspacePath: directory, includeDiagnostics: true })).then(
        index => { if (current()) setState({ key, index, loading: false }); },
        reason => { if (current()) setState({ key, error: errorMessage(reason), loading: false }); },
      );
    };
    refresh(key);
    const stop = watchWorkspaceIndex(refresh);
    return () => { requests.invalidate(); stop(); };
  }, [key, directory, load, revision]);
  return state && state.key === key ? state : { index: undefined, error: undefined, loading: !!directory };
}

function useFileBuffer({ file, tab: { setModified } }: PluginFilePanelProps, indexKey: string | undefined,
  invalidateNavigation: () => void) {
  const toast = useToast();
  const [state, setState] = useState<BufferState>({ source: "", eol: "\n", conflict: false, deleted: false, saving: false });
  // Watch notifications and async completions can arrive before React's next render.
  const current = useRef(state);
  const generation = useRef(0);
  const patch = useCallback((next: Partial<BufferState>) => {
    if (next.source !== undefined && next.source !== current.current.source) invalidateNavigation();
    current.current = { ...current.current, ...next };
    setState(current.current);
  }, [invalidateNavigation]);
  const dirty = state.base !== undefined && (state.source !== state.base || state.conflict);
  useEffect(() => { setModified(dirty || state.saving); }, [dirty, state.saving, setModified]);
  useEffect(() => () => setModified(false), [setModified]);

  const reload = useCallback(async () => {
    const request = ++generation.current;
    const before = current.current.source;
    try {
      const raw = await file.readText();
      if (generation.current !== request) return;
      const base = restoreFileEol(raw, "\n");
      const source = current.current.source === before ? base : current.current.source;
      const eol = raw.match(/\r\n?|\n/)?.[0] === "\r\n" ? "\r\n" : "\n";
      patch({ base, source, conflict: source !== base, eol, deleted: false, error: undefined });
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
        // Reading would acknowledge the new disk version and defeat the write conflict check.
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
      await file.writeText(restoreFileEol(source, eol), force ? { force: true } : undefined);
      invalidateWorkspaceIndex(indexKey);
      if (request !== generation.current) return;
      patch({ base: source, conflict: false, error: undefined });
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
  settings: AsciiDocSettings, zoomPercent: number, ready: boolean, renderer: "html" | "markdown" | undefined) {
  const render = useRpc(asciidocRenderPreviewRpc);
  const [doc, setDoc] = useState(() => parseAsciiDoc(""));
  // A frame and its line map are one committed snapshot. Never replace a successful
  // frame with unexpanded local HTML while the next RPC is in flight.
  const [frame, setFrame] = useState<PreviewFrame>();
  const { surface0, surface1, surface2, foreground, foregroundMuted, accent, border } = theme.colors;
  const options = useMemo(() => {
    const { themeMode, themeColors } = extractThemeColors(theme);
    return { themeMode, themeColors: settings.previewTheme === "auto" ? themeColors : undefined,
      previewTheme: settings.previewTheme, zoomPercent, enableCodeExecution: settings.enableCodeExecution };
  }, [settings, zoomPercent, surface0, surface1, surface2, foreground, foregroundMuted, accent, border]);
  useLayoutEffect(() => {
    if (!ready) return;
    return schedulePreview(source, settings.customAttributes, setDoc, () => render({
      filePath, workspacePath, source, themeMode: options.themeMode, themeColors: options.themeColors, settingsOverride: { zoomPercent },
    }), setFrame);
  }, [filePath, workspacePath, source, settings, options, zoomPercent, ready, render]);
  const content = useMemo(() => frame && renderer && previewContent(frame.remote, frame.doc, renderer === "html", options),
    [frame, renderer, options]);
  const remote = frame?.doc === doc ? frame.remote : undefined;
  const analysis = useMemo(() => previewAnalysis(doc, remote, filePath, settings), [doc, remote, settings, filePath]);
  return { doc, ...analysis, content, remote: frame?.remote, error: frame?.error };
}

export function useAdocDocument(props: PluginFilePanelProps, settings: AsciiDocSettings, zoomPercent: number,
  layoutMode: LayoutMode, setLayout: (mode: LayoutMode) => void, useFrame: boolean) {
  const { file, theme, workspaceId, params, revision } = props;
  const workspacePath = useWorkspace(workspaceId, w => w.directory) ?? undefined;
  const workspaceLayout = useWorkspaceLayout(workspaceId);
  const context = { filePath: file.path, workspacePath };
  const [navigation] = useState(createRequestGate);
  useLayoutEffect(() => navigation.invalidate, [navigation, revision]);
  const indexKey = workspaceIndexKey(props.host.id, workspacePath);
  const buffer = useFileBuffer(props, indexKey, navigation.invalidate);
  const { source } = buffer;
  const ready = buffer.base !== undefined;
  const preview = usePreview(source, file.path, workspacePath, theme, settings, zoomPercent, ready,
    layoutMode === "editor" ? undefined : useFrame ? "html" : "markdown");
  const { doc, remote, breadcrumbs } = preview;
  const [selection, setSelection] = useState<Selection>({ start: 0, end: 0 });
  const [focusRequest, setFocusRequest] = useState(0);
  const [menu, setMenu] = useState<Menu>();
  const [snippet, setSnippet] = useState<{ code: string; language: string }>();
  const [output, setOutput] = useState("");
  const frameRef = useRef<HtmlFrameHandle>(null);
  const toast = useToast();
  const refactorInclude = useRpc(asciidocRefactorIncludeRpc);
  const exportRpc = useRpc(asciidocExportRpc);
  const runSnippet = useRpc(asciidocRunSnippetRpc);
  const resolveTarget = useRpc(asciidocResolveTargetRpc);
  const { start, end } = selection;
  const { line, col } = useMemo(() => getCursorLineCol(source, start), [source, start]);
  const crumbs = useMemo(() => breadcrumbs(line), [breadcrumbs, line]);
  function scrollTo(target: number) {
    if (mapSourceLineToPreview(target, file.path, remote) !== undefined) {
      frameRef.current?.postMessage({ type: "scrollToLine", line: target, file: file.path });
    }
  }
  function syncLine() { if (settings.syncScroll) scrollTo(line); }
  useEffect(syncLine, [line, remote, settings.syncScroll]);
  function jump(target: number, reveal = true) {
    navigation.invalidate();
    const offset = getOffsetForLine(source, target);
    setSelection({ start: offset, end: offset });
    if (reveal && layoutMode === "preview") setLayout("split");
    if (reveal || layoutMode !== "preview") setFocusRequest(n => n + 1);
    scrollTo(target);
  }
  useEffect(() => {
    if (ready && params.lineStart) jump(params.lineStart);
  }, [params.lineStart, ready, revision]);
  useEffect(() => {
    if (start > source.length || end > source.length) setSelection({ start: Math.min(start, source.length), end: Math.min(end, source.length) });
  }, [source, start, end]);

  function apply(edit: TextEditResult) {
    if (buffer.latestSource() !== source) return toast.error("The draft changed. Retry the edit on the latest text.");
    const next = normalizeEditorInput(edit.text, { start: edit.selectionStart, end: edit.selectionEnd });
    buffer.edit(next.text);
    setSelection({ start: next.selectionStart, end: next.selectionEnd });
    setMenu(undefined);
    if (layoutMode === "preview") setLayout("editor");
    setFocusRequest(n => n + 1);
  }
  function replace(text: string, offset = Math.min(start, text.length)) {
    apply({ text, selectionStart: offset, selectionEnd: offset });
  }
  function inline(kind: Parameters<typeof toggleInlineFormat>[3]) { apply(toggleInlineFormat(source, start, end, kind)); }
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
    if (mode === "extract") invalidateWorkspaceIndex(indexKey);
    toast.show(result.message);
    replace(result.updatedSource, getOffsetForLine(result.updatedSource, line));
  }
  function fix(value: QuickFix) {
    if (doc.source !== source) return toast.error("Wait for diagnostics to refresh.");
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
    const snapshot = { ...context, source: buffer.latestSource() };
    if (format === "copy") {
      try {
        await copy(await standaloneHtml(snapshot, settings.customAttributes, exportRpc));
      } catch (reason) {
        return toast.error(errorMessage(reason));
      }
    } else {
      const result = await exportRpc({ ...snapshot, format });
      if (!result.ok) return toast.error(result.message);
      invalidateWorkspaceIndex(indexKey);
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
    if (event.type === "ready") return syncLine();
    const current = navigation.begin();
    try {
      if (event.type === "lineClick") {
        if (event.file) {
          if (event.file !== file.path) return openFile(workspaceLayout, event.file, event.line);
          return jump(event.line);
        }
        const entry = mapPreviewLineToSource(event.line, file.path, remote);
        if (!entry) return;
        if (entry.sourceFile !== file.path) return openFile(workspaceLayout, entry.sourceFile, entry.sourceLine);
        return jump(entry.sourceLine);
      }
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
        const latest = doc.source === source ? doc : parseAsciiDoc(source, settings.customAttributes);
        const anchor = latest.anchors.find(item => item.id === href.slice(1));
        if (anchor) return jump(anchor.line, false);
      }
      const xref = kind === "xref" || href.startsWith("xref:") || href.startsWith("#");
      const result = await resolveTarget({ ...context, target: href.replace(/^xref:/, ""),
        kind: xref ? "xref" : kind === "include" || kind === "image" ? kind : "link" });
      if (!current()) return;
      if (result.externalUrl && external.test(result.externalUrl)) return await openExternalUrl(result.externalUrl);
      if (!result.resolved || !result.targetPath) return toast.error(result.reason ?? "Could not resolve link");
      if (result.targetPath === file.path) jump(result.line ?? 1, false);
      else openFile(workspaceLayout, result.targetPath, result.line);
    } catch (reason) { if (current()) toast.error(errorMessage(reason)); }
  }
  return { buffer, ready, preview, workspacePath, indexKey, filePath: file.path, settings, line, col, crumbs,
    selection, setSelection, focusRequest, jump, frameRef, onMessage, copy, menu, setMenu, apply, inline, title,
    format, tableEdit, refactor, include, exportFile, fix, snippet, output, execute };
}

export type AdocDocument = ReturnType<typeof useAdocDocument>;
