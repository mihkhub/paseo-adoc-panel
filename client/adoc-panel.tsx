import { useEffect, useMemo, useRef, useState, type ComponentRef } from "react";
import { Pressable, Text, View } from "react-native";
import { useActionHandler, useActionScope, useSettings, type PluginFilePanelProps } from "@getpaseo/plugin/client";
import { copyText, HtmlFrame, Icon, Loading, Markdown, ScrollView, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { z } from "zod";
import {
  PLUGIN_VERSION, PLUGIN_VERSION_LABEL, asciidocSettings, AsciiDocSettingsSchema, LayoutModeSchema,
  type LayoutMode, type OutlineNode,
} from "../shared/contracts.ts";
import { AuthorMenu, Diagnostics, SegmentControl, ToolbarButton } from "./adoc-modals.tsx";
import { useAdocDocument } from "./use-adoc-document";
import {
  buildGutterNumbers, errorMessage, formatVersionDiagnostic, getCursorLineCol, normalizeEditorInput, pane,
  previewImageOrigins, row, smartEnterChange, stylesFor, wrap, type Selection, type Theme,
} from "./ui-helpers.ts";

const fallbackSettings = AsciiDocSettingsSchema.parse({ safeMode: "secure" });
const tabSchema = z.object({
  layoutMode: LayoutModeSchema.optional(), showOutline: z.boolean().optional(), showDiagnostics: z.boolean().optional(),
  zoomPercent: z.number().min(50).max(200).optional(),
});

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

function SourceEditor({ theme, source, selection, setSelection, onChange, softWrap, focusRequest }: {
  theme: Theme; source: string; selection: Selection; setSelection(value: Selection): void;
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
  const lines = useMemo(() => source.split("\n"), [source]);
  const gutter = Math.ceil(String(lines.length).length * charWidth) + 20;
  const metrics = useMemo(() => {
    if (!softWrap) return { labels: buildGutterNumbers(lines.length), max: lines.reduce((max, line) => Math.max(max, line.length), 0) };
    const columns = Math.max(1, Math.floor((width - gutter - 16) / charWidth));
    let count = 0;
    const offsets: number[] = [];
    const labels = lines.map((line, i) => {
      offsets.push(count);
      const rows = width > gutter + 16 ? Math.max(1, Math.ceil(line.length / columns)) : 1;
      count += rows;
      return String(i + 1) + "\n".repeat(rows - 1);
    });
    return { labels: labels.join("\n"), offsets, max: 0 };
  }, [lines, width, gutter, charWidth, softWrap]);
  useEffect(() => {
    if (!focusRequest) return;
    const index = getCursorLineCol(source, selection.start).line - 1;
    const timer = setTimeout(() => {
      input.current?.focus();
      scroll.current?.scrollTo({ y: Math.max(0, ((metrics.offsets?.[index] ?? index) - 2) * lineHeight), animated: false });
    }, 0);
    return () => clearTimeout(timer);
  }, [focusRequest]);
  const body = <View style={{ flexDirection: "row", flexGrow: 1, minWidth: softWrap ? 0 : Math.max(width, gutter + 32 + metrics.max * charWidth) }}>
    <Text accessible={false} style={{ ...styles.code, lineHeight, width: gutter, paddingTop: 8, paddingRight: 8, textAlign: "right",
      color: theme.colors.foregroundMuted, borderRightWidth: 1, borderColor: theme.colors.border }}>{metrics.labels}</Text>
    <TextInput ref={input} accessibilityLabel="AsciiDoc source" multiline autoCapitalize="none" autoCorrect={false}
      spellCheck={false} scrollEnabled={false} value={source} selection={selection}
      onKeyPress={({ nativeEvent }) => { enter.current = nativeEvent.key === "Enter" ? selection : null; }}
      onChangeText={raw => {
        const cursor = enter.current;
        enter.current = null;
        nativeCaret.current = null;
        // A paste replaces the selection. Native offsets still include the CRs.
        const caret = raw.length - (source.length - selection.end);
        const normalized = normalizeEditorInput(raw, { start: caret, end: caret });
        const edit = cursor && smartEnterChange(source, normalized.text, cursor);
        const next = edit || normalized;
        onChange(next.text);
        if (edit || raw !== normalized.text) {
          nativeCaret.current = caret;
          setSelection({ start: next.selectionStart, end: next.selectionEnd });
        }
      }}
      onSelectionChange={({ nativeEvent: { selection: next } }) => {
        // Native input may report the original paste/newline caret after the edit.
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

export function AdocPanel(props: PluginFilePanelProps & { onOpenSettings?: () => void }) {
  return <FilePanel key={props.file.path} {...props} />;
}

function FilePanel(props: PluginFilePanelProps & { onOpenSettings?: () => void }) {
  const { tab, theme, layout, onOpenSettings } = props;
  const toast = useToast();
  const styles = stylesFor(theme);
  const config = useSettings(asciidocSettings);
  // The SDK reparses settings on every render. Keep derived work stable until the stored revision changes.
  const revisionKey = config.status === "ready" ? config.revision : null;
  const settings = useMemo(() => config.status === "ready" ? config.values : fallbackSettings, [revisionKey]);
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
  const [frameFailed, setFrameFailed] = useState(false);
  // Current Paseo exports a React forwardRef object; some clients expose a function instead.
  const useFrame = settings.previewRenderer === "html" && !frameFailed && (typeof HtmlFrame === "function" ||
    (typeof HtmlFrame === "object" && HtmlFrame !== null && "render" in HtmlFrame));
  const editor = useAdocDocument(props, settings, zoomPercent, layoutMode, setLayout, useFrame);
  const { buffer, ready, line, col, crumbs, jump, menu, setMenu, inline, title, format, copy } = editor;
  const { source, dirty, conflict, saving, deleted } = buffer;
  const { content, remote, outline, diagnostics, issues, warnings, error } = editor.preview;
  const csp = useMemo(() => ({ resourceDomains: useFrame && content ? previewImageOrigins(content, settings.safeMode) : [] }),
    [useFrame, content, settings.safeMode]);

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
  useActionHandler("asciidoc.toggle-outline", toggleOutline, { scope });
  useActionHandler("asciidoc.toggle-diagnostics", toggleDiagnostics, { scope });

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
  const antora = remote?.antoraContext;
  return <View style={{ ...pane, backgroundColor: theme.colors.surface0 }}>
    <ScrollView horizontal style={{ flexGrow: 0, flexShrink: 0 }} contentContainerStyle={styles.bar} keyboardShouldPersistTaps="always">
      <SegmentControl<LayoutMode> theme={theme} options={["editor", "split", "preview"]} value={layoutMode} onChange={setLayout} />
      {button(saving ? "Saving…" : "Save", () => buffer.save(), dirty, !dirty || saving || conflict || deleted, "Save")}
      {dirty && button("Discard", buffer.reload, false, saving || deleted || conflict, "RotateCcw")}
      {layoutMode !== "preview" && !layout.compact && <>
        {button("Bold", () => inline("bold"), false, false, "Bold")}
        {button("Italic", () => inline("italic"), false, false, "Italic")}
        {button("Mono", () => inline("mono"), false, false, "Code")}
        {button("Title", title, false, false, "Heading")}
        {button("Link", () => setMenu("link"), false, false, "Link")}
      </>}
      {layoutMode !== "preview" && button("Format", () => setMenu("format"), false, false, "Type")}
      {layoutMode !== "preview" && button("Table", () => setMenu("table"), false, false, "Table")}
      {layoutMode !== "preview" && button("Insert", () => setMenu("insert"), false, false, "Plus")}
      {layoutMode !== "preview" && button("Tools", () => setMenu("refactor"), false, false, "WandSparkles")}
      {button("Outline", toggleOutline, showOutline, false, "ListTree")}
      {button(`Diagnostics · ${issues}`, toggleDiagnostics, showDiagnostics, false, "TriangleAlert")}
      {button("Export", () => setMenu("export"), false, false, "Download")}
      {layoutMode !== "editor" && useFrame && <>
        {button("−", () => zoom(zoomPercent - 10), false, zoomPercent <= 50, "ZoomOut")}
        {button(`${zoomPercent}%`, () => zoom(100), false, false, "RotateCcw")}
        {button("+", () => zoom(zoomPercent + 10), false, zoomPercent >= 200, "ZoomIn")}
      </>}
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
          <SourceEditor theme={theme} source={source} selection={editor.selection} setSelection={editor.setSelection}
            onChange={buffer.edit} softWrap={settings.softWrap} focusRequest={editor.focusRequest} />
        </View>}
        {layoutMode !== "editor" && <View style={{ ...pane, backgroundColor: theme.colors.surface0 }}>
          {content === undefined ? <Loading /> : useFrame ?
            <HtmlFrame fill ref={editor.frameRef} html={content} csp={csp} onMessage={editor.onMessage} onError={event => {
              if (event.type === "load" || event.type === "script" || event.type === "navigation") setFrameFailed(true);
              toast.error(event.message);
            }} /> : <ScrollView style={pane} contentContainerStyle={{ padding: layout.compact ? 10 : 18 }}>
              <Markdown>{content}</Markdown>
            </ScrollView>}
        </View>}
      </View>
    </View>
    {showDiagnostics && <Diagnostics theme={theme} issues={diagnostics} warnings={warnings} jump={jump} fix={editor.fix} source={source} />}
    {(!!error || config.status === "error" || config.status === "invalid") &&
      <View style={{ ...wrap, paddingHorizontal: 8, paddingVertical: 6, backgroundColor: theme.colors.surface1,
        borderTopWidth: 1, borderColor: theme.colors.border }}>
        {!!error && warning(`Local preview · ${error}`)}
        {(config.status === "error" || config.status === "invalid") && warning(`Settings unavailable · ${config.error}`)}
      </View>}
    <View style={styles.bar}>
      <ScrollView horizontal style={{ flex: 1, minWidth: 0 }} contentContainerStyle={row} keyboardShouldPersistTaps="handled">
        <Text style={styles.muted}>{line}:{col}</Text>
        {crumbs.map(crumb => <Pressable key={crumb.id} accessibilityRole="button" onPress={() => jump(crumb.line)} hitSlop={6}>
          <Text numberOfLines={1} style={styles.muted}>› {crumb.title}</Text>
        </Pressable>)}
        {antora?.isAntora && <Text style={{ ...styles.muted, color: theme.colors.accent }}>
          Antora · {[antora.componentName, antora.moduleName].filter(Boolean).join(" / ")}
        </Text>}
        {(remote?.configFiles.length ?? 0) > 0 && <Text style={styles.muted}>.asciidoctorconfig · {remote?.configFiles.length}</Text>}
      </ScrollView>
      <Pressable accessibilityRole="button" accessibilityLabel={`Paseo AsciiDoc version ${PLUGIN_VERSION}`}
        style={[styles.versionBadge, { alignSelf: "center" }]} onPress={() => {
          void copyText(formatVersionDiagnostic(props.host.label, layout.platform)).then(
            () => toast.show("Copied plugin version info"),
            reason => toast.error(errorMessage(reason)),
          );
        }}>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: theme.fontSize?.sm ?? 12 }}>{PLUGIN_VERSION_LABEL}</Text>
      </Pressable>
      {onOpenSettings && <Pressable accessibilityRole="button" accessibilityLabel="Open AsciiDoc settings" onPress={onOpenSettings}
        style={({ pressed }) => ({ ...row, paddingHorizontal: 8, minHeight: 32, borderRadius: 6,
          backgroundColor: pressed ? theme.colors.surface2 : theme.colors.surface1 })}>
        <Icon name="Settings" size={theme.fontSize?.base ?? 14} color={theme.colors.foreground} />
      </Pressable>}
    </View>
    {menu && <AuthorMenu key={menu} theme={theme} menu={menu} editor={editor} />}
  </View>;
}
