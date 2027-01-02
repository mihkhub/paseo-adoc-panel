import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentRef } from "react";
import { Platform, Pressable, Text, View, type LayoutChangeEvent, type TextStyle } from "react-native";
import { useActionHandler, useActionScope, useSettings, type PluginFilePanelProps } from "@getpaseo/plugin/client";
import { copyText, HtmlFrame, Icon, Loading, Markdown, ScrollView, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { z } from "zod";
import {
  PLUGIN_VERSION, PLUGIN_VERSION_LABEL, asciidocSettings, AsciiDocSettingsSchema, LayoutModeSchema,
  type LayoutMode, type OutlineNode,
} from "../shared/contracts.ts";
import { AuthorMenu, Diagnostics, SegmentControl, ToolbarButton } from "./adoc-modals.tsx";
import { useAdocDocument } from "./use-adoc-document";
import { createWebTextareaMeasurer, observeWebTextarea, resolveTextareaElement, type WebDomElement } from "./web.ts";
import {
  applyMeasuredRowUpdates, buildGutterNumbers, buildMeasuredGutter, errorMessage, formatVersionDiagnostic, getCursorLineCol,
  measuredRowCount, normalizeEditorInput, pane, previewImageOrigins, replaceMeasuredRows, row, smartEnterChange, stylesFor, wrap,
  type Selection, type Theme,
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

const MirrorLine = memo(function MirrorLine({ index, line, style, onMeasure }: {
  index: number; line: string; style: TextStyle; onMeasure(index: number, event: LayoutChangeEvent): void;
}) {
  return <Text style={style} onLayout={event => onMeasure(index, event)}>{line.length > 0 ? line : " "}</Text>;
});

function SourceEditor({ theme, platform, source, selection, setSelection, onChange, softWrap, focusRequest }: {
  theme: Theme; platform: string; source: string; selection: Selection; setSelection(value: Selection): void;
  onChange(value: string): void; softWrap: boolean; focusRequest: number;
}) {
  const isWeb = Platform.OS === "web";
  const input = useRef<ComponentRef<typeof TextInput>>(null);
  const fieldRef = useRef<ComponentRef<typeof View>>(null);
  const enter = useRef<Selection | null>(null);
  const nativeCaret = useRef<number | null>(null);
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const styles = useMemo(() => stylesFor(theme, platform), [theme, platform]);
  const [width, setWidth] = useState(0);
  const [height, setHeight] = useState(0);
  const [measuredRows, setMeasuredRows] = useState<readonly number[]>([]);
  const lineHeight = Math.ceil(styles.code.fontSize * 1.55);
  const lines = useMemo(() => source.split("\n"), [source]);
  const gutter = Math.ceil(String(lines.length).length * (styles.code.fontSize * 0.65)) + 20;
  const [unitLineHeight, setUnitLineHeight] = useState(0);
  const effectiveLineHeight = unitLineHeight > 0 ? unitLineHeight : lineHeight;
  const [webActive, setWebActive] = useState(false);
  const [webPadding, setWebPadding] = useState<{ top: number; bottom: number } | null>(null);
  const webMeasured = webPadding !== null;
  const measurerRef = useRef<ReturnType<typeof createWebTextareaMeasurer> | null>(null);
  const observedRef = useRef<{ textarea: WebDomElement; disconnect: () => void } | null>(null);
  const observedContentWidthRef = useRef<number | undefined>(undefined);
  const [refTick, setRefTick] = useState(0);
  const getTextarea = useCallback(() => resolveTextareaElement(input.current) ?? resolveTextareaElement(fieldRef.current), []);
  const checkAttachment = useCallback(() => {
    if (isWeb && getTextarea() !== (observedRef.current?.textarea ?? null)) setRefTick(tick => tick + 1);
  }, [isWeb, getTextarea]);
  const setInputRef = useCallback((node: ComponentRef<typeof TextInput> | null) => {
    input.current = node;
    checkAttachment();
  }, [checkAttachment]);
  const setFieldRef = useCallback((node: ComponentRef<typeof View> | null) => {
    fieldRef.current = node;
    checkAttachment();
  }, [checkAttachment]);
  const linesRef = useRef(lines);
  const softWrapRef = useRef(softWrap);
  const lineHeightRef = useRef(lineHeight);
  useLayoutEffect(() => {
    if (!isWeb) return;
    const measurer = createWebTextareaMeasurer();
    measurerRef.current = measurer;
    return () => {
      observedRef.current?.disconnect();
      observedRef.current = null;
      observedContentWidthRef.current = undefined;
      measurer.dispose();
      measurerRef.current = null;
    };
  }, [isWeb]);
  useLayoutEffect(() => {
    if (!isWeb) return;
    linesRef.current = lines;
    softWrapRef.current = softWrap;
    lineHeightRef.current = lineHeight;
    const textarea = getTextarea();
    if (observedRef.current?.textarea !== textarea) {
      observedRef.current?.disconnect();
      observedRef.current = null;
      observedContentWidthRef.current = undefined;
    }
    setWebActive(!!textarea);
    if (!textarea) {
      setWebPadding(null);
      return;
    }
    // The observer outlives edits; measure only the latest committed input.
    const remeasure = (contentWidth?: number | null) => {
      if (contentWidth !== undefined) observedContentWidthRef.current = contentWidth ?? undefined;
      const result = measurerRef.current?.measure(textarea, linesRef.current, softWrapRef.current, lineHeightRef.current,
        observedContentWidthRef.current);
      if (!result) {
        setWebPadding(null);
        return;
      }
      setUnitLineHeight(prev => Math.abs(prev - result.lineHeight) > 0.01 ? result.lineHeight : prev);
      setWebPadding(prev => prev?.top === result.paddingTop && prev.bottom === result.paddingBottom
        ? prev : { top: result.paddingTop, bottom: result.paddingBottom });
      if (softWrapRef.current) setMeasuredRows(prev => replaceMeasuredRows(prev, result.rows));
      else setMeasuredRows(prev => prev.length ? [] : prev);
    };
    observedRef.current ??= { textarea, disconnect: observeWebTextarea(textarea, remeasure) };
    remeasure();
  }, [isWeb, getTextarea, refTick, source, softWrap, lineHeight, styles.code.fontFamily, width, height]);

  const effectiveLineHeightRef = useRef(effectiveLineHeight);
  const linesLengthRef = useRef(lines.length);
  const rawHeightsRef = useRef<number[]>([]);
  const pendingIndicesRef = useRef(new Set<number>());
  const flushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useLayoutEffect(() => {
    if (observedRef.current) return;
    setUnitLineHeight(0);
    setMeasuredRows(prev => prev.length ? [] : prev);
    return () => {
      if (flushTimerRef.current !== null) clearTimeout(flushTimerRef.current);
      flushTimerRef.current = null;
      rawHeightsRef.current = [];
      pendingIndicesRef.current.clear();
    };
  }, [webActive, lineHeight, styles.code.fontFamily, softWrap]);
  useLayoutEffect(() => {
    if (!observedRef.current && lines.length < linesLengthRef.current) {
      rawHeightsRef.current.length = Math.min(rawHeightsRef.current.length, lines.length);
      setMeasuredRows(prev => applyMeasuredRowUpdates(prev, lines.length, []));
    }
    linesLengthRef.current = lines.length;
  }, [lines.length]);
  const flushMeasurements = useCallback(() => {
    flushTimerRef.current = null;
    const lineCount = linesLengthRef.current;
    const batch = new Map<number, number>();
    for (const index of pendingIndicesRef.current) {
      const rawHeight = rawHeightsRef.current[index];
      if (rawHeight !== undefined) batch.set(index, measuredRowCount(rawHeight, effectiveLineHeightRef.current));
    }
    pendingIndicesRef.current.clear();
    if (batch.size) setMeasuredRows(prev => applyMeasuredRowUpdates(prev, lineCount, batch));
  }, []);
  const onMeasure = useCallback((index: number, event: LayoutChangeEvent) => {
    if (observedRef.current || index >= linesLengthRef.current) return;
    rawHeightsRef.current[index] = event.nativeEvent.layout.height;
    pendingIndicesRef.current.add(index);
    if (flushTimerRef.current === null) flushTimerRef.current = setTimeout(flushMeasurements, 0);
  }, [flushMeasurements]);
  const onMeasureUnit = useCallback((event: LayoutChangeEvent) => {
    if (observedRef.current) return;
    const unit = event.nativeEvent.layout.height;
    if (Number.isFinite(unit) && unit > 0) setUnitLineHeight(unit);
  }, []);
  useLayoutEffect(() => {
    effectiveLineHeightRef.current = effectiveLineHeight;
    if (observedRef.current) return;
    // The probe can arrive after some or all of the per-line layout events.
    if (flushTimerRef.current !== null) clearTimeout(flushTimerRef.current);
    rawHeightsRef.current.forEach((_, index) => pendingIndicesRef.current.add(index));
    flushMeasurements();
  }, [effectiveLineHeight, flushMeasurements]);
  const mirrorLineStyle = useMemo(() => ({ ...styles.code, lineHeight }), [styles.code, lineHeight]);
  const mirror = useMemo(() => webActive ? null : (
    <View key={`${lineHeight}:${styles.code.fontFamily}:${softWrap}`} pointerEvents="none" accessible={false}
      accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
      style={{ position: "absolute", top: 0, left: 0, right: 0, padding: 8, opacity: 0 }}>
      <Text numberOfLines={1} style={[mirrorLineStyle, { position: "absolute", top: 0, left: 0 }]} onLayout={onMeasureUnit}>{" "}</Text>
      {softWrap && lines.map((line, i) => <MirrorLine key={i} index={i} line={line} style={mirrorLineStyle} onMeasure={onMeasure} />)}
    </View>
  ), [webActive, softWrap, lineHeight, styles.code.fontFamily, lines, mirrorLineStyle, onMeasureUnit, onMeasure]);
  const metrics = useMemo(() => softWrap
    ? buildMeasuredGutter(lines.length, measuredRows)
    : { labels: buildGutterNumbers(lines.length), offsets: undefined, totalRows: lines.length },
    [softWrap, lines.length, measuredRows]);
  // On web the reported content height can include the previous minHeight after a deletion.
  const minHeight = webActive && webPadding !== null
    ? metrics.totalRows * effectiveLineHeight + webPadding.top + webPadding.bottom
    : Math.max(height, metrics.totalRows * effectiveLineHeight + 16);
  const maxLength = useMemo(() => softWrap ? 0 : lines.reduce((max, line) => Math.max(max, line.length), 0), [softWrap, lines]);
  // A jump can mount the editor before any mirror measurements are available.
  const offsetsRef = useRef(metrics.offsets);
  const pendingJumpRef = useRef<number | null>(null);
  const programmaticScrollYRef = useRef<number | null>(null);
  const focusTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const settleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useLayoutEffect(() => { offsetsRef.current = metrics.offsets; }, [metrics.offsets]);
  function scrollToLine(index: number) {
    const offset = offsetsRef.current?.[index] ?? index;
    const y = Math.max(0, (offset - 2) * effectiveLineHeightRef.current);
    programmaticScrollYRef.current = y;
    scroll.current?.scrollTo({ y, animated: false });
  }
  function clearSettleTimer() {
    if (settleTimerRef.current !== null) clearTimeout(settleTimerRef.current);
    settleTimerRef.current = null;
  }
  function cancelPendingJump() {
    clearSettleTimer();
    pendingJumpRef.current = null;
    programmaticScrollYRef.current = null;
    if (focusTimerRef.current !== null) clearTimeout(focusTimerRef.current);
    focusTimerRef.current = null;
  }
  useEffect(() => {
    if (!focusRequest) return;
    const index = getCursorLineCol(source, selection.start).line - 1;
    pendingJumpRef.current = index;
    focusTimerRef.current = setTimeout(() => {
      focusTimerRef.current = null;
      input.current?.focus();
      if (pendingJumpRef.current === index) scrollToLine(index);
    }, 0);
    return cancelPendingJump;
  }, [focusRequest]);
  useEffect(() => {
    if (pendingJumpRef.current !== null && focusTimerRef.current === null) scrollToLine(pendingJumpRef.current);
  }, [measuredRows, effectiveLineHeight, softWrap, webMeasured]);
  useEffect(() => {
    // Attachment runs in a layout effect, one render ahead of webActive on mount.
    if (pendingJumpRef.current === null || webActive !== !!observedRef.current) return;
    if (webActive && !webMeasured) return;
    settleTimerRef.current = setTimeout(cancelPendingJump, 350);
    return clearSettleTimer;
  }, [focusRequest, webActive, webMeasured]);
  const field = <View ref={setFieldRef} style={{ flex: 1, minWidth: 0, position: "relative" }}>
    {mirror}
    <TextInput ref={setInputRef} accessibilityLabel="AsciiDoc source" multiline autoCapitalize="none" autoCorrect={false}
      spellCheck={false} scrollEnabled={false} value={source} selection={selection}
      onKeyPress={({ nativeEvent }) => { enter.current = nativeEvent.key === "Enter" ? selection : null; }}
      onChangeText={raw => {
        cancelPendingJump();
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
        if (!stale && (next.start !== selection.start || next.end !== selection.end)) {
          cancelPendingJump();
          setSelection(next);
        }
      }}
      onContentSizeChange={event => setHeight(event.nativeEvent.contentSize.height)}
      style={{ ...mirrorLineStyle, flex: 1, minWidth: 0, minHeight,
        textAlignVertical: "top", padding: 8, backgroundColor: theme.colors.surface0, borderWidth: 0 }} />
  </View>;
  const body = <View style={{ flexDirection: "row", flexGrow: 1,
    minWidth: softWrap ? 0 : Math.max(width, gutter + 32 + maxLength * styles.code.fontSize * 0.65) }}>
    <Text accessible={false} style={{ ...styles.code, fontVariant: ["tabular-nums"], lineHeight: webActive ? effectiveLineHeight : lineHeight, width: gutter,
      paddingTop: webActive && webPadding !== null ? webPadding.top : 8, paddingRight: 8, textAlign: "right", color: theme.colors.foregroundMuted,
      borderRightWidth: 1, borderColor: theme.colors.border }}>{metrics.labels}</Text>
    {field}
  </View>;
  return <ScrollView ref={scroll} style={pane} contentContainerStyle={{ flexGrow: 1 }} onLayout={event => setWidth(event.nativeEvent.layout.width)}
    scrollEventThrottle={16} onScrollBeginDrag={cancelPendingJump} onScroll={event => {
      if (pendingJumpRef.current === null) return;
      const expected = programmaticScrollYRef.current;
      const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
      const maxY = Math.max(0, contentSize.height - layoutMeasurement.height);
      if (expected === null || Math.abs(contentOffset.y - Math.min(expected, maxY)) > 2) cancelPendingJump();
    }} keyboardShouldPersistTaps="handled">
    {softWrap ? body : <ScrollView horizontal contentContainerStyle={{ flexGrow: 1 }} keyboardShouldPersistTaps="handled">{body}</ScrollView>}
  </ScrollView>;
}

export function AdocPanel(props: PluginFilePanelProps & { onOpenSettings?: () => void }) {
  return <FilePanel key={props.file.path} {...props} />;
}

function FilePanel(props: PluginFilePanelProps & { onOpenSettings?: () => void }) {
  const { tab, theme, layout, onOpenSettings } = props;
  const toast = useToast();
  const styles = stylesFor(theme, layout.platform);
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
          <SourceEditor theme={theme} platform={layout.platform} source={source} selection={editor.selection} setSelection={editor.setSelection}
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
