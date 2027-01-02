import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { parseAsciiDoc } from "../shared/asciidoc-ast.ts";
import { getCompletions } from "../shared/asciidoc-editing.ts";
import { INSPECTION_CATALOG, INSPECTION_CATEGORIES } from "../shared/asciidoc-inspections.ts";
import { renderAsciiDocHtml } from "../shared/asciidoc-renderer.ts";
import { PLUGIN_DISPLAY_NAME, PLUGIN_ID, PLUGIN_VERSION_LABEL } from "../shared/contracts.ts";
import {
  applyInspectionPreset, applyMeasuredRowUpdates, buildGutterNumbers, buildMeasuredGutter, codeFontFamily, conversionTarget, createRequestGate,
  defaultConvertOutputPath, formatTabCountLabel, formatVersionDiagnostic, getCursorLineCol, getOffsetForLine, getWorkspaceIndex,
  indexWarning, insertText, invalidateWorkspaceIndex, mapPreviewLineToSource, mapSourceLineToPreview, measuredRowCount,
  normalizeEditorInput, parseCustomAttributeInput, previewAnalysis, previewContent, previewImageOrigins, reconcileMeasuredRows,
  replaceMeasuredRows, restoreFileEol, schedulePreview, smartEnterChange, standaloneHtml, stripPreviewBridge, stylesFor, summarizeInspections,
  watchWorkspaceIndex, workspaceIndexKey, type Preview, type PreviewFrame, type Theme, type WorkspaceIndex,
} from "../client/ui-helpers.ts";
import {
  createWebTextareaMeasurer, getDefaultWebDomEnv, observeWebTextarea, resolveTextareaElement, type WebDomElement, type WebDomEnv,
  type WebResizeObserverEntry,
} from "../client/web.ts";

test("stripPreviewBridge preserves content and reveals hidden panels without interactive controls", () => {
  const preview = renderAsciiDocHtml(parseAsciiDoc("[source,javascript]\n----\nconst x = 1;\n----"), { enableCodeExecution: true });
  assert.match(preview, /data-action="run"/);
  const stripped = stripPreviewBridge(preview + '<section role="tabpanel" hidden>included</section>');
  assert.doesNotMatch(stripped, /<script|data-action="(?:copy|run)"|tabpanel" hidden/);
  assert.match(stripped.replace(/<[^>]+>/g, ""), /const x = 1;/);
  assert.match(stripped, /included/);
});

test("previewImageOrigins restricts remote access to literal HTTPS image origins in unsafe mode", () => {
  const html = ["https://Example.org:443/path", "https://example.org", "https://host:8443/a", "https://bad:65536/",
    "https://bad:0/", "https://*.wild/", "https://name@example.org/", "data:image/png,abc", "http://insecure/"]
    .map(url => `<img src="${url}">`).join("") + '<a href="https://ignored/">Link</a>';
  for (const mode of ["safe", "secure", "server"] as const) assert.deepEqual(previewImageOrigins(html, mode), []);
  assert.deepEqual(previewImageOrigins(html, "unsafe"), ["https://example.org", "https://host:8443"]);
});

test("smartEnterChange only expands a real single newline at the end of a non-verbatim line", () => {
  function enter(text: string) { return smartEnterChange(text, text + "\n", { start: text.length, end: text.length }); }
  assert.deepEqual(enter("* abc"), { text: "* abc\n* ", selectionStart: 8, selectionEnd: 8 });
  assert.equal(enter("[source,js]"), null);
  assert.equal(enter("----\n* abc"), null);
  assert.equal(enter("*"), null);
  assert.equal(smartEnterChange("* abc", "* abc\n\n", { start: 5, end: 5 }), null);
  assert.equal(smartEnterChange("* abc", "* ab\nc", { start: 4, end: 4 }), null);
});

test("LF editor ingress adjusts pasted ranges, keeps UTF-16 offsets and restores CRLF exactly once", () => {
  const raw = "🙂\r\na\r\nb\rc";
  const edit = normalizeEditorInput(raw, { start: 4, end: 8 });
  assert.deepEqual(edit, { text: "🙂\na\nb\nc", selectionStart: 3, selectionEnd: 6 });
  assert.equal(edit.text.slice(edit.selectionStart, edit.selectionEnd), "a\nb");
  const paste = insertText("leftRIGHT", { start: 4, end: 4 }, "a\r\nb\r\n");
  const normalized = normalizeEditorInput(paste.text, { start: paste.selectionStart, end: paste.selectionEnd });
  assert.deepEqual(normalized, { text: "lefta\nb\nRIGHT", selectionStart: 8, selectionEnd: 8 });
  assert.equal(restoreFileEol(normalized.text, "\r\n"), paste.text);
  assert.equal(restoreFileEol(paste.text, "\r\n"), paste.text);
  assert.equal(restoreFileEol(raw, "\n"), edit.text);
  assert.deepEqual(getCursorLineCol(normalized.text, 8), { line: 3, col: 1 });
  assert.equal(getOffsetForLine(normalized.text, 3), 8);
});

test("completion insertion follows the shared range after a nested xref target, not a guessed prefix", () => {
  const source = "xref:other.adoc#sec[]";
  const start = source.indexOf("[");
  const item = getCompletions(parseAsciiDoc(source), source, start, { workspaceAnchors: ["section"] })[0];
  assert.equal(insertText(source, { start, end: start }, item.insertText, item).text, "xref:other.adoc#section[]");
  const exact = { ...item, replaceStart: 1, replaceEnd: 4 };
  assert.equal(insertText("ABCDE", { start: 2, end: 2 }, "!", exact).text, "A!E");
  assert.equal(insertText("ABCDE", { start: 2, end: 3 }, "!", exact).text, "AB!DE");
});

test("unwrapped gutter is built once per line count, even when line contents change", t => {
  assert.equal(buildGutterNumbers(3), "1\n2\n3");
  const from = t.mock.method(Array, "from");
  const labels = buildGutterNumbers(3);
  const hits = from.mock.callCount();
  from.mock.restore();
  assert.equal(hits, 0);
  assert.equal(labels, "1\n2\n3");
  assert.equal(buildGutterNumbers(2), "1\n2");
});

test("codeFontFamily and stylesFor select native monospace fonts and default to the web stack", () => {
  const theme = { colors: { foreground: "#111111" }, fontSize: { code: 15 } } as Theme;
  const web = 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace';
  for (const [platform, expected] of [
    ["ios", "Menlo"], ["android", "monospace"], ["web", web], [undefined, web], ["unknown", web],
  ] as const) {
    assert.equal(codeFontFamily(platform), expected, platform);
    assert.equal(stylesFor(theme, platform).code.fontFamily, expected, platform);
  }
  assert.deepEqual(stylesFor(theme).code, { color: "#111111", fontSize: 15, fontFamily: web });
});

test("measuredRowCount rounds subpixel jitter and defaults invalid dimensions to one row", () => {
  for (const [height, rows] of [[19, 1], [38, 2], [57, 3], [18.5, 1], [19.4, 1], [37.6, 2], [38.4, 2]]) {
    assert.equal(measuredRowCount(height, 19), rows, `height ${height}`);
  }
  for (const invalid of [0, -19, NaN, Infinity]) {
    assert.equal(measuredRowCount(invalid, 19), 1, `height ${invalid}`);
    assert.equal(measuredRowCount(38, invalid), 1, `line height ${invalid}`);
  }
});

test("measuredRowCount uses the scaled single-row probe rather than the nominal style height", () => {
  assert.equal(measuredRowCount(54.6, 27.3), 2);
  assert.equal(measuredRowCount(54.6, 21), 3);
});

test("cli.adoc: long lines 3 and 7 measured as one row leave no phantom gutter gaps", () => {
  const rows = [19, 19, 19.4, 19, 19, 19, 19.4, 19, 19, 19].map(height => measuredRowCount(height, 19));
  assert.deepEqual(buildMeasuredGutter(10, rows), {
    labels: "1\n2\n3\n4\n5\n6\n7\n8\n9\n10", offsets: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], totalRows: 10,
  });
});

test("buildMeasuredGutter reserves blank continuation rows and shifts offsets for real wraps", () => {
  assert.deepEqual(buildMeasuredGutter(8, [1, 1, 2, 1, 1, 1, 3, 1]), {
    labels: "1\n2\n3\n\n4\n5\n6\n7\n\n\n8", offsets: [0, 1, 2, 4, 5, 6, 7, 10], totalRows: 11,
  });
});

test("buildMeasuredGutter defaults missing rows, ignores stale rows and normalizes invalid counts", () => {
  assert.deepEqual(buildMeasuredGutter(0, [3]), { labels: "", offsets: [], totalRows: 0 });
  assert.deepEqual(buildMeasuredGutter(2), { labels: "1\n2", offsets: [0, 1], totalRows: 2 });
  assert.deepEqual(buildMeasuredGutter(3, [2]), { labels: "1\n\n2\n3", offsets: [0, 2, 3], totalRows: 4 });
  assert.deepEqual(buildMeasuredGutter(2, [1, 2, 3]), { labels: "1\n2\n", offsets: [0, 1], totalRows: 3 });
  assert.deepEqual(buildMeasuredGutter(6, [0, -2, NaN, Infinity, 0.5, 2.9]), {
    labels: "1\n2\n3\n4\n5\n6\n", offsets: [0, 1, 2, 3, 4, 5], totalRows: 7,
  });
});

test("applyMeasuredRowUpdates consumes a single-pass batch and applies the last update per line", () => {
  const prev = Object.freeze([2, 1, 3]);
  function* updates(): Iterable<readonly [number, number]> {
    yield [0, 2];
    yield [1, 4];
    yield [4, 2];
    yield [0, 1];
    yield [1, 3];
  }
  assert.deepEqual(applyMeasuredRowUpdates(prev, 5, updates()), [1, 3, 3, 1, 2]);
});

test("applyMeasuredRowUpdates preserves identity for empty or unchanged batches, including implicit rows", () => {
  const prev = [2, 1];
  assert.equal(applyMeasuredRowUpdates(prev, 2, []), prev);
  assert.equal(applyMeasuredRowUpdates(prev, 5, new Map([[0, 2], [1, 1], [4, 1]])), prev);
  assert.equal(applyMeasuredRowUpdates(prev, 2, [[-1, 4], [2, 5], [NaN, 2]]), prev);
});

test("applyMeasuredRowUpdates trims deleted lines and normalizes only in-bounds updates", () => {
  const prev = [3, 3, 3, 3, 3];
  assert.deepEqual(applyMeasuredRowUpdates(prev, 2, []), [3, 3]);
  assert.deepEqual(applyMeasuredRowUpdates(prev, 4, new Map([
    [-1, 5], [0, NaN], [1, -3], [2, 0], [3, 2.9], [4, 4],
  ])), [1, 1, 1, 2]);
  const empty: number[] = [];
  assert.equal(applyMeasuredRowUpdates(empty, 0, [[0, 2]]), empty);
  assert.deepEqual(applyMeasuredRowUpdates(prev, 0, [[0, 2]]), []);
  assert.deepEqual(applyMeasuredRowUpdates(prev, -1, []), []);
});

test("reconcileMeasuredRows updates one line immutably and reuses state for no-ops", () => {
  const prev = [2, 1, 3];
  assert.deepEqual(reconcileMeasuredRows(prev, 3, 1, 4), [2, 4, 3]);
  assert.deepEqual(prev, [2, 1, 3]);
  assert.equal(reconcileMeasuredRows(prev, 3, 2, 3), prev);
  assert.equal(reconcileMeasuredRows(prev, 5, 4, 1), prev);
  assert.deepEqual(reconcileMeasuredRows(prev, 5, 4, 2), [2, 1, 3, 1, 2]);
});

test("reconcileMeasuredRows trims deleted lines and ignores out-of-bounds measurements", () => {
  const prev = [2, 1, 3];
  assert.equal(reconcileMeasuredRows(prev, 3, -1, 4), prev);
  assert.equal(reconcileMeasuredRows(prev, 3, 3, 4), prev);
  assert.deepEqual(reconcileMeasuredRows(prev, 2, 0, 2), [2, 1]);
  assert.deepEqual(reconcileMeasuredRows(prev, 2, 2, 4), [2, 1]);
  assert.deepEqual(reconcileMeasuredRows(prev, 0, 0, 4), []);
  assert.deepEqual(reconcileMeasuredRows(prev, -1, 0, 4), []);
  assert.deepEqual(prev, [2, 1, 3]);
});

test("replaceMeasuredRows reuses unchanged state and copies and normalizes replacements", () => {
  const prev = Object.freeze([2, 1, 3]);
  assert.equal(replaceMeasuredRows(prev, [2, 1, 3]), prev);
  const next = Object.freeze([2, 4, 3]);
  const changed = replaceMeasuredRows(prev, next);
  assert.notEqual(changed, next);
  assert.deepEqual(changed, [2, 4, 3]);
  assert.deepEqual(replaceMeasuredRows(prev, [0, -1, NaN, Infinity, 2.9]), [1, 1, 1, 1, 2]);
  const empty: number[] = [];
  assert.equal(replaceMeasuredRows(empty, []), empty);
  assert.deepEqual(replaceMeasuredRows(prev, empty), []);
  assert.deepEqual(replaceMeasuredRows(empty, [1]), [1]);
});

test("resolveTextareaElement follows direct, queried and nested native refs", () => {
  const textarea = { tagName: "TEXTAREA" };
  assert.equal(resolveTextareaElement(textarea), textarea);
  const wrapper = { querySelector(selector: string) {
    assert.equal(selector, "textarea");
    return textarea;
  } };
  assert.equal(resolveTextareaElement(wrapper), textarea);
  const nested = { _node: { getNode: () => ({ getScrollableNode: () => textarea }) } };
  assert.equal(resolveTextareaElement(nested), textarea);
  assert.equal(resolveTextareaElement({ _node: nested }), textarea);
  assert.equal(resolveTextareaElement({ _node: { _node: nested } }), null);
});

test("resolveTextareaElement rejects cycles, unrelated elements and missing refs", () => {
  const cycle = { getNode() { return this; } };
  for (const candidate of [cycle, { tagName: "INPUT" }, { querySelector: () => null }, null, undefined]) {
    assert.equal(resolveTextareaElement(candidate), null);
  }
});

function fakeWebDom(scale = 1, glyphWidth?: number) {
  class Element implements WebDomElement {
    tagName = "DIV";
    clientWidth = 0;
    style: Record<string, string> = {};
    textContent: string | null = null;
    parentNode: Element | null = null;
    children: Element[] = [];
    appendChild(child: Element) {
      this.children.push(child);
      child.parentNode = this;
    }
    removeChild(child: Element) {
      const index = this.children.indexOf(child);
      assert.notEqual(index, -1);
      this.children.splice(index, 1);
      child.parentNode = null;
    }
    getBoundingClientRect() {
      // Both the probe and the line divs inherit the actual mirror layout, not the textarea fixture.
      let host: Element = this;
      while (host.parentNode && !host.style.width) host = host.parentNode;
      const { width, paddingLeft, paddingRight, fontFamily, lineHeight } = host.style;
      const usable = parseFloat(width) - parseFloat(paddingLeft) - parseFloat(paddingRight);
      const columns = Math.floor(usable / (glyphWidth ?? (fontFamily === "sans-serif" ? 5.35 : 8)));
      const rows = Math.ceil((this.textContent?.length ?? 0) / columns);
      return { height: rows * parseFloat(lineHeight) * scale };
    }
  }
  const body = new Element();
  const textarea = new Element();
  textarea.tagName = "TEXTAREA";
  textarea.clientWidth = 596;
  const computed = {
    fontFamily: "sans-serif", lineHeight: "19px", paddingLeft: "8px", paddingRight: "8px", paddingTop: "8px", paddingBottom: "",
  };
  const env: WebDomEnv = {
    document: { body, createElement: () => new Element() },
    getComputedStyle(element) {
      assert.equal(element, textarea);
      return computed;
    },
  };
  return { env, body, textarea, computed };
}

test("index.adoc: web wraps follow the textarea's computed proportional font, not the monospace editor style", () => {
  const { env, body, textarea, computed } = fakeWebDom();
  const measurer = createWebTextareaMeasurer(env);
  const lines = [384, 226, 153].map(n => "x".repeat(n)).concat([84, 87, 91, 95].map(n => "* ".padEnd(n, "x")));
  assert.deepEqual(measurer.measure(textarea, lines, true, 21), {
    rows: [4, 3, 2, 1, 1, 1, 1], lineHeight: 19, paddingTop: 8, paddingBottom: 8,
  });
  const { style } = body.children[0];
  assert.equal(style.fontFamily, computed.fontFamily);
  assert.equal(style.width, "596px");
  assert.equal(style.paddingLeft, "8px");
  assert.equal(style.paddingRight, "8px");
  computed.fontFamily = "monospace";
  assert.deepEqual(measurer.measure(textarea, lines, true, 21)?.rows, [6, 4, 3, 2, 2, 2, 2]);
});

test("web measurer wraps at the fractional content width and restores the rounded client width fallback", () => {
  const { env, body, textarea } = fakeWebDom(1, 10);
  const measurer = createWebTextareaMeasurer(env);
  textarea.clientWidth = 216;
  const measure = (width?: number) => measurer.measure(textarea, ["x".repeat(20)], true, 19, width);
  assert.deepEqual(measure()?.rows, [1]);
  const { style } = body.children[0];
  assert.deepEqual(measure(199.75)?.rows, [2]);
  assert.equal(style.boxSizing, "content-box");
  assert.equal(style.width, "199.75px");
  assert.equal(style.paddingLeft, "0px");
  assert.equal(style.paddingRight, "0px");
  for (const width of [undefined, 0, -1, NaN, Infinity]) {
    assert.deepEqual(measure(width)?.rows, [1]);
    assert.equal(style.boxSizing, "border-box");
    assert.equal(style.width, "216px");
    assert.equal(style.paddingLeft, "8px");
    assert.equal(style.paddingRight, "8px");
  }
  textarea.clientWidth = 0;
  assert.equal(measure(199.75), null);
});

test("web measurer ignores invalid client widths without creating or mutating the mirror", () => {
  const { env, body, textarea } = fakeWebDom();
  const measurer = createWebTextareaMeasurer(env);
  textarea.clientWidth = 0;
  assert.equal(measurer.measure(textarea, ["hidden"], true, 19), null);
  assert.equal(body.children.length, 0);
  textarea.clientWidth = 596;
  measurer.measure(textarea, ["visible"], true, 19);
  const host = body.children[0];
  for (const width of [0, -1, NaN, Infinity]) {
    textarea.clientWidth = width;
    assert.equal(measurer.measure(textarea, ["hidden"], true, 19), null);
    assert.equal(host.style.width, "596px");
    assert.equal(host.children[1].children[0].textContent, "visible");
  }
});

test("web measurer preserves blank rows, reuses and trims line divs, and clears them without soft wrap", () => {
  const { env, body, textarea } = fakeWebDom();
  const measurer = createWebTextareaMeasurer(env);
  const measure = (lines: string[], wrap = true) => measurer.measure(textarea, lines, wrap, 21);
  assert.deepEqual(measure(["", "second"])?.rows, [1, 1]);
  const container = body.children[0].children[1];
  const first = container.children[0];
  assert.equal(first.textContent, " ");
  assert.deepEqual(measure(["edited"])?.rows, [1]);
  assert.equal(container.children.length, 1);
  assert.equal(container.children[0], first);
  assert.equal(first.textContent, "edited");
  assert.deepEqual(measure(["edited", "", "x".repeat(109)])?.rows, [1, 1, 2]);
  assert.equal(container.children.length, 3);
  assert.equal(container.children[0], first);
  assert.equal(body.children.length, 1);
  assert.deepEqual(measure(["still here"], false), { rows: [], lineHeight: 19, paddingTop: 8, paddingBottom: 8 });
  assert.equal(container.children.length, 0);
});

test("web measurer uses scaled probe height over CSS and fallback heights and parses fractional vertical padding", () => {
  const { env, textarea, computed } = fakeWebDom(1.5);
  computed.paddingTop = "12.5px";
  computed.paddingBottom = "6.25px";
  const measurer = createWebTextareaMeasurer(env);
  assert.deepEqual(measurer.measure(textarea, ["x".repeat(153)], true, 21), {
    rows: [2], lineHeight: 28.5, paddingTop: 12.5, paddingBottom: 6.25,
  });
});

test("web measurer disposal detaches the host and permanently disables measurement", () => {
  const { env, body, textarea } = fakeWebDom();
  const measurer = createWebTextareaMeasurer(env);
  assert.ok(measurer.measure(textarea, ["line"], true, 19));
  assert.equal(body.children.length, 1);
  measurer.dispose();
  assert.equal(body.children.length, 0);
  assert.equal(measurer.measure(textarea, ["line"], true, 19), null);
  assert.equal(body.children.length, 0);
});

test("observeWebTextarea forwards fractional content widths, reports font readiness and disconnects on cleanup", async () => {
  const { env, textarea } = fakeWebDom();
  const ready = Promise.resolve();
  env.document.fonts = { ready };
  let resize!: (entries?: readonly WebResizeObserverEntry[]) => void;
  let observed: WebDomElement | null = null;
  env.ResizeObserver = class {
    constructor(notify: typeof resize) { resize = notify; }
    observe(element: WebDomElement) { observed = element; }
    disconnect() { observed = null; }
  };
  const widths: (number | null | undefined)[] = [];
  const cleanup = observeWebTextarea(textarea, width => widths.push(width), env);
  assert.equal(observed, textarea);
  resize([{ contentBoxSize: [{ inlineSize: 199.75 }], contentRect: { width: 200 } }]);
  resize([{ contentBoxSize: { inlineSize: 180.5 } }]);
  resize([{ contentRect: { width: 185.25 } }]);
  resize([{ contentBoxSize: [{ inlineSize: Infinity }], contentRect: { width: 125.75 } }]);
  resize([{ contentBoxSize: { inlineSize: 0 }, contentRect: { width: -1 } }]);
  assert.deepEqual(widths, [199.75, 180.5, 185.25, 125.75, null]);
  resize();
  assert.equal(widths.length, 6);
  await ready;
  assert.deepEqual(widths.slice(5), [null, undefined]);
  cleanup();
  assert.equal(observed, null);
  resize([{ contentRect: { width: 300.5 } }]);
  assert.equal(widths.length, 7);
});

test("observeWebTextarea tolerates absent ResizeObserver and ignores fonts ready after cleanup", async () => {
  const { env, textarea } = fakeWebDom();
  let calls = 0;
  const notify = () => calls++;
  observeWebTextarea(textarea, notify, env)();
  const ready = Promise.resolve();
  env.document.fonts = { ready };
  const cleanup = observeWebTextarea(textarea, notify, env);
  cleanup();
  await ready;
  assert.equal(calls, 0);
});

test("getDefaultWebDomEnv is unavailable in Node", () => {
  assert.equal(getDefaultWebDomEnv(), null);
});

function readSourceEditor() {
  const panel = readFileSync(new URL("../client/adoc-panel.tsx", import.meta.url), "utf8");
  const editor = panel.match(/^function SourceEditor\b[\s\S]*?^}$/m)?.[0];
  assert.ok(editor, "SourceEditor function not found");
  return { panel, editor };
}

test("SourceEditor uses measured gutter rows instead of estimating wraps from character counts", () => {
  const { panel, editor } = readSourceEditor();
  assert.match(panel, /import \{[^}]*createWebTextareaMeasurer[^}]*observeWebTextarea[^}]*resolveTextareaElement[^}]*\} from "\.\/web\.ts"/);
  assert.match(editor, /const isWeb = Platform\.OS === "web"/);
  const webEffects = [...editor.matchAll(/useLayoutEffect\(\(\) => \{\s*if \(!isWeb\) return;([\s\S]*?)^  \}, \[/gm)]
    .map(match => match[1]).join("\n");
  assert.match(webEffects, /createWebTextareaMeasurer\(\)/);
  assert.match(webEffects, /const textarea = getTextarea\(\)/);
  assert.match(webEffects, /observeWebTextarea\(textarea, remeasure\)/);
  assert.match(webEffects, /replaceMeasuredRows\(prev, result\.rows\)/);
  assert.match(editor, /\[webActive, setWebActive\] = useState\(false\)/);
  assert.match(editor, /const mirror = useMemo\(\(\) => webActive \? null : \([\s\S]*?<MirrorLine\b[^>]*onMeasure=\{onMeasure\}/);
  assert.match(editor, /\{mirror\}\s*<TextInput\b/);
  assert.match(editor, /setTimeout\(flushMeasurements, 0\)/);
  assert.match(editor, /applyMeasuredRowUpdates\(prev, lineCount, batch\)/);
  assert.doesNotMatch(editor, /\breconcileMeasuredRows\s*\(/);
  assert.match(editor, /<Text\b[^>]*numberOfLines=\{1\}[^>]*onLayout=\{onMeasureUnit\}[^>]*>\{" "\}<\/Text>/);
  assert.match(editor, /\bmeasuredRowCount\(rawHeight, effectiveLineHeightRef\.current\)/);
  assert.match(editor, /rawHeightsRef\.current\.forEach\([\s\S]*?flushMeasurements\(\)/);
  assert.match(editor, /\bbuildMeasuredGutter\s*\(/);
  assert.doesNotMatch(editor, /Math\.ceil\s*\(\s*line\.length\s*\/\s*columns\s*\)/);
});

test("SourceEditor reattaches late refs and scopes observed content width to the current textarea", () => {
  const { editor } = readSourceEditor();
  assert.match(editor, /resolveTextareaElement\(input\.current\) \?\? resolveTextareaElement\(fieldRef\.current\)/);
  assert.match(editor, /const setInputRef = useCallback\([^]*?input\.current = node;\s*checkAttachment\(\)/);
  assert.match(editor, /const setFieldRef = useCallback\([^]*?fieldRef\.current = node;\s*checkAttachment\(\)/);
  assert.match(editor, /<View ref=\{setFieldRef\}[^]*?<TextInput ref=\{setInputRef\}/);
  assert.match(editor, /isWeb && getTextarea\(\) !== .*observedRef\.current\?\.textarea.*setRefTick\(tick => tick \+ 1\)/);
  assert.match(editor, /remeasure\(\);\s*\}, \[[^\]]*\brefTick\b/);
  assert.match(editor, /observedRef\.current\?\.textarea !== textarea[^}]*observedContentWidthRef\.current = undefined/);
  assert.match(editor, /if \(contentWidth !== undefined\) observedContentWidthRef\.current = contentWidth/);
  assert.match(editor, /measurerRef\.current\?\.measure\([^)]*observedContentWidthRef\.current\)/);
});

test("SourceEditor lets measured web content shrink below stale content height", () => {
  const { editor } = readSourceEditor();
  assert.match(editor, /const minHeight = webActive && webPadding !== null\s*\? metrics\.totalRows \* effectiveLineHeight \+ webPadding\.top \+ webPadding\.bottom\s*: Math\.max\(height, metrics\.totalRows \* effectiveLineHeight \+ 16\)/);
  assert.match(editor, /style=\{\{ \.\.\.mirrorLineStyle, [^}]*\bminHeight,/);
});

test("SourceEditor keeps jumps pending until web measurement and cancels both timers on interaction", () => {
  const { editor } = readSourceEditor();
  assert.match(editor, /pendingJumpRef\.current = index/);
  assert.match(editor, /input\.current\?\.focus\(\);\s*[^\n]*scrollToLine\(index\);\s*\}, 0\);\s*return cancelPendingJump/);
  assert.match(editor, /const webMeasured = webPadding !== null/);
  assert.match(editor, /scrollToLine\(pendingJumpRef\.current\);\s*\}, \[measuredRows, effectiveLineHeight, softWrap, webMeasured\]/);
  assert.match(editor, /if \(webActive && !webMeasured\) return;\s*settleTimerRef\.current = setTimeout\(cancelPendingJump, 350\);\s*return clearSettleTimer;\s*\}, \[focusRequest, webActive, webMeasured\]/);
  assert.match(editor, /clearTimeout\(settleTimerRef\.current\)/);
  assert.match(editor, /function cancelPendingJump\(\) \{\s*clearSettleTimer\(\);[^}]*clearTimeout\(focusTimerRef\.current\)/);
  assert.match(editor, /onChangeText=\{raw => \{\s*cancelPendingJump\(\)/);
  assert.match(editor, /onSelectionChange=[\s\S]*?cancelPendingJump\(\);\s*setSelection\(next\)/);
  assert.match(editor, /onScrollBeginDrag=\{cancelPendingJump\}/);
  assert.match(editor, /onScroll=\{event => \{[\s\S]*?programmaticScrollYRef\.current[\s\S]*?cancelPendingJump\(\)/);
});

test("line sync round-trips root lines and disambiguates included files and conditionals", () => {
  const lineMap = [
    { renderedLine: 1, sourceFile: "root", sourceLine: 1 },
    { renderedLine: 2, sourceFile: "part", sourceLine: 7 },
    { renderedLine: 3, sourceFile: "root", sourceLine: 7 },
  ];
  const remote = { lineMap, hasExpandedIncludes: true };
  assert.deepEqual(mapPreviewLineToSource(2, "root", remote), lineMap[1]);
  assert.deepEqual(mapPreviewLineToSource(3, "root", remote), lineMap[2]);
  assert.equal(mapSourceLineToPreview(7, "root", remote), 3);
  assert.equal(mapSourceLineToPreview(2, "root", remote), undefined);
  assert.equal(mapPreviewLineToSource(99, "root", remote), undefined);
  assert.equal(mapPreviewLineToSource(2, "root", { hasExpandedIncludes: true }), undefined);
  const filtered = { lineMap: [lineMap[2]], hasExpandedIncludes: false };
  assert.equal(mapSourceLineToPreview(7, "root", filtered), 3);
  assert.equal(mapPreviewLineToSource(3, "root", filtered)?.sourceLine, 7);
  assert.equal(mapSourceLineToPreview(4, "root"), 4);
  assert.equal(mapPreviewLineToSource(4, "root")?.sourceLine, 4);
});

test("a valid empty server response never reintroduces excluded source", () => {
  const doc = parseAsciiDoc("ifdef::missing[]\nexcluded\nendif::[]");
  for (const html of [true, false]) {
    assert.equal(previewContent({ html: "", markdown: "" }, doc, html, {}), "");
    assert.match(previewContent(undefined, doc, html, {}), /excluded/);
  }
});

test("Copy HTML waits for preview-only standalone export of the exact draft, surfaces server errors, and falls back offline", async () => {
  const snapshot = { filePath: "/root/doc.adoc", workspacePath: "/root", source: "current draft" };
  const result = await standaloneHtml(snapshot, {}, async input => {
    assert.deepEqual(input, { ...snapshot, format: "html", previewOnly: true });
    return { ok: true, htmlPreview: "expanded current draft" };
  });
  assert.equal(result, "expanded current draft");
  assert.equal(await standaloneHtml(snapshot, {}, async () => ({ ok: true, htmlPreview: "" })), "");
  const fallback = await standaloneHtml(snapshot, {}, async () => { throw new Error("offline"); });
  assert.match(fallback, /current draft/);
  assert.doesNotMatch(fallback, /<script/);
  await assert.rejects(
    standaloneHtml(snapshot, {}, async () => ({ ok: false, message: "Missing required include" })),
    /Missing required include/,
  );
});

const preview: Preview = {
  html: "expanded", markdown: "expanded", attributes: {}, includedFiles: [], configFiles: [], outline: [],
  diagnostics: [], antoraContext: { isAntora: false, attributes: {} }, preprocessorWarnings: [], renderMs: 0,
};

test("moving the cursor reuses the displayed outline and does not recount diagnostics", () => {
  const doc = parseAsciiDoc("== Local\nText");
  let reads = 0;
  const issue = { ruleId: "test", message: "test", line: 1, column: 0, endColumn: 1, quickFixes: [] };
  const analysis = previewAnalysis(doc, {
    ...preview,
    outline: [{ id: "server", kind: "section", level: 1, line: 1, endLine: 2, title: "Remote", children: [] }],
    diagnostics: [{ ...issue, get severity() { reads++; return "warning" as const; } }, { ...issue, severity: "info" }],
    preprocessorWarnings: ["missing include"],
  }, "doc.adoc", { enableInspections: true, customAttributes: {}, disabledInspections: [] });
  for (const line of [1, 2, 1, 2]) {
    assert.equal(analysis.breadcrumbs(line)[0].title, "Remote");
    assert.equal(analysis.issues, 2);
  }
  assert.equal(reads, 1);
});

test("typing coalesces analysis and RPC; only a settled current frame replaces the previous frame", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const analyzed: string[] = [], renders: string[] = [];
  const published: PreviewFrame[] = [];
  const edit = (source: string) => schedulePreview(source, {}, doc => analyzed.push(doc.source), async () => {
    renders.push(source);
    if (source === "offline") throw new Error("offline");
    return preview;
  }, frame => published.push(frame));
  const first = edit("a");
  t.mock.timers.tick(100);
  first();
  const second = edit("ab");
  assert.deepEqual(analyzed, []);
  t.mock.timers.tick(150);
  assert.deepEqual(analyzed, ["ab"]);
  assert.deepEqual(renders, []);
  assert.equal(published.length, 0);
  t.mock.timers.tick(130);
  await Promise.resolve();
  assert.deepEqual(renders, ["ab"]);
  assert.equal(published[0].remote, preview);
  second();
  const third = edit("abc");
  t.mock.timers.tick(150);
  assert.equal(published.length, 1);
  t.mock.timers.tick(130);
  third(); // RPC dispatched but stale before the promise continuation runs.
  await Promise.resolve();
  assert.equal(published.length, 1);
  edit("offline");
  t.mock.timers.tick(150);
  t.mock.timers.tick(130);
  await Promise.resolve();
  assert.equal(published[1].error, "offline");
  assert.equal(published[1].doc.source, "offline");
});

test("conversion path retargets synchronously, including repeat requests after dismissal", () => {
  const dismissed = { requested: "a.md", revision: 10 };
  assert.equal(conversionTarget("a.md", 10, dismissed), undefined);
  assert.equal(conversionTarget("b.md", 11, dismissed), "b.md");
  assert.equal(conversionTarget("b.md", 10, dismissed), "b.md");
  assert.equal(conversionTarget("a.md", 11, dismissed), "a.md");
  assert.equal(conversionTarget(undefined, 12, { revision: 12, path: "" }), "");
});

test("late conversion and navigation results cannot win after another click, edit or unmount", async () => {
  const gate = createRequestGate();
  const opened: string[] = [];
  async function open(path: string) {
    const current = gate.begin();
    await Promise.resolve();
    if (current()) opened.push(path);
  }
  await Promise.all([open("a.md"), open("b.md")]);
  const stale = open("xref");
  gate.invalidate();
  await stale;
  assert.deepEqual(opened, ["b.md"]);
});

const index: WorkspaceIndex = { files: [], symbols: [], diagnostics: [], antoraComponents: [], playbooks: [], todos: [], indexedAt: "now" };

test("explorer and insert share one workspace scan, carry warnings, and invalidate only the changed workspace", async t => {
  const scans: string[] = [], changes: string[] = [];
  t.after(watchWorkspaceIndex(path => changes.push(path)));
  const aKey = workspaceIndexKey("host-a", "/workspace")!;
  const bKey = workspaceIndexKey("host-b", "/workspace")!;
  const scan = (key: string) => getWorkspaceIndex(key, async () => {
    scans.push(key);
    return { ...index, partialWarnings: ["skipped a", "skipped b"] };
  });
  const a = scan(aKey);
  assert.equal(scan(aKey), a);
  assert.equal(indexWarning(await a), "Partial index · skipped a · skipped b");
  assert.equal(indexWarning(index), undefined);
  const b = scan(bKey);
  assert.notEqual(a, b);
  invalidateWorkspaceIndex(aKey);
  assert.notEqual(scan(aKey), a);
  assert.equal(scan(bKey), b);
  assert.deepEqual(changes, [aKey]);
  assert.deepEqual(scans, [aKey, bKey, aKey]);
});

test("failed or invalidated scans never poison or evict a fresh index", async () => {
  const stale = getWorkspaceIndex("root", async () => { throw new Error("stale"); });
  invalidateWorkspaceIndex("root");
  const fresh = getWorkspaceIndex("root", async () => index);
  await assert.rejects(stale, /stale/);
  assert.equal(getWorkspaceIndex("root", async () => index), fresh);
  await assert.rejects(getWorkspaceIndex("retry", async () => { throw new Error("failed"); }), /failed/);
  assert.equal(await getWorkspaceIndex("retry", async () => index), index);
});

test("formatVersionDiagnostic joins plugin identity with optional host and platform metadata", () => {
  const base = `${PLUGIN_DISPLAY_NAME} ${PLUGIN_VERSION_LABEL} (${PLUGIN_ID})`;
  assert.equal(base, "Paseo AsciiDoc v0.3.2 (adoc-panel)");
  assert.equal(formatVersionDiagnostic(), base);
  assert.equal(formatVersionDiagnostic(undefined, undefined), base);
  assert.equal(formatVersionDiagnostic("   ", "\t"), base);
  assert.equal(formatVersionDiagnostic("Host A"), `${base} · Host A`);
  assert.equal(formatVersionDiagnostic(undefined, "darwin"), `${base} · darwin`);
  assert.equal(formatVersionDiagnostic(" Host A ", " darwin "), `${base} · Host A · darwin`);
  assert.equal(formatVersionDiagnostic("Host A", "   "), `${base} · Host A`);
  assert.equal(formatVersionDiagnostic("", "linux"), `${base} · linux`);
});

test("summarizeInspections maps every catalog rule to one category and tracks enabled counts", () => {
  const ids = INSPECTION_CATALOG.map(rule => rule.id);
  assert.equal(INSPECTION_CATALOG.length, 19);
  assert.equal(new Set(ids).size, ids.length);
  assert.deepEqual(INSPECTION_CATEGORIES.map(category => category.id), ["structure", "attributes", "references", "macros"]);
  assert.equal(new Set(INSPECTION_CATEGORIES.map(category => category.id)).size, INSPECTION_CATEGORIES.length);

  const all = summarizeInspections([]);
  assert.equal(all.total, 19);
  assert.equal(all.enabledCount, 19);
  assert.deepEqual(all.groups.map(group => group.id), INSPECTION_CATEGORIES.map(category => category.id));
  assert.deepEqual(all.groups.map(group => group.label), INSPECTION_CATEGORIES.map(category => category.label));
  assert.equal(all.groups.reduce((sum, group) => sum + group.total, 0), 19);
  const categorizedIds = all.groups.flatMap(group => group.rules.map(rule => rule.id));
  assert.equal(categorizedIds.length, 19);
  assert.deepEqual(new Set(categorizedIds), new Set(ids));
  for (const group of all.groups) {
    assert.ok(group.total > 0);
    assert.equal(group.enabledCount, group.total);
    assert.ok(group.rules.every(rule => rule.category === group.id));
  }

  const disabled = ["AsciiDocHeadingStyle", "AsciiDocDescriptionExists", "AsciiDocLinkResolve", "AsciiDocObsoletePassthrough"];
  const reduced = summarizeInspections(disabled);
  assert.equal(reduced.total, 19);
  assert.equal(reduced.enabledCount, 15);
  for (const group of reduced.groups) {
    const expectedEnabled = group.rules.filter(rule => !disabled.includes(rule.id)).length;
    assert.equal(group.enabledCount, expectedEnabled);
    assert.equal(group.enabledCount, group.total - group.rules.filter(rule => disabled.includes(rule.id)).length);
  }
  const byId = new Map(reduced.groups.map(group => [group.id, group]));
  assert.equal(byId.get("structure")!.enabledCount, 3);
  assert.equal(byId.get("attributes")!.enabledCount, 3);
  assert.equal(byId.get("references")!.enabledCount, 7);
  assert.equal(byId.get("macros")!.enabledCount, 2);

  const withUnknown = summarizeInspections(["UnknownRule", "AsciiDocHeadingStyle", "AsciiDocHeadingStyle"]);
  assert.equal(withUnknown.total, 19);
  assert.equal(withUnknown.enabledCount, 18);
});

test("applyInspectionPreset maps all, errors-only, and none to the disabled rule list", () => {
  const allIds: string[] = INSPECTION_CATALOG.map(rule => rule.id);
  assert.deepEqual(applyInspectionPreset("all"), []);
  assert.deepEqual(applyInspectionPreset("none"), allIds);
  assert.equal(applyInspectionPreset("none").length, 19);

  const errorIds: string[] = INSPECTION_CATALOG.filter(rule => rule.defaultSeverity === "error").map(rule => rule.id);
  assert.deepEqual(new Set(errorIds), new Set(["AsciiDocLinkResolve", "AsciiDocReferencePattern", "AsciiDocUnresolvedAntoraModule"]));
  assert.equal(errorIds.length, 3);
  const errorsDisabled = applyInspectionPreset("errors");
  assert.equal(errorsDisabled.length, 16);
  assert.deepEqual(new Set(errorsDisabled), new Set(allIds.filter(id => !errorIds.includes(id))));
  const enabledAfterErrors = INSPECTION_CATALOG.filter(rule => !errorsDisabled.includes(rule.id));
  assert.deepEqual(new Set(enabledAfterErrors.map(rule => rule.id)), new Set(errorIds));
  assert.ok(enabledAfterErrors.every(rule => rule.defaultSeverity === "error"));

  for (const preset of ["all", "errors", "none"] as const) {
    const disabled = applyInspectionPreset(preset);
    assert.equal(new Set(disabled).size, disabled.length);
    assert.ok(disabled.every(id => allIds.includes(id)));
  }
});

test("parseCustomAttributeInput accepts valid attributes and rejects malformed or unsafe keys", () => {
  assert.deepEqual(parseCustomAttributeInput(":key: value"), { key: "key", value: "value" });
  assert.deepEqual(parseCustomAttributeInput("  :key:   value  "), { key: "key", value: "value" });
  assert.deepEqual(parseCustomAttributeInput(":flag:"), { key: "flag", value: "" });
  assert.deepEqual(parseCustomAttributeInput(":flag:   "), { key: "flag", value: "" });
  assert.deepEqual(parseCustomAttributeInput(":url: https://example.com/a:b"), { key: "url", value: "https://example.com/a:b" });
  assert.deepEqual(parseCustomAttributeInput(":标题: 值"), { key: "标题", value: "值" });
  assert.deepEqual(parseCustomAttributeInput(":über_attr-1.x: ok"), { key: "über_attr-1.x", value: "ok" });
  assert.deepEqual(parseCustomAttributeInput(":1key: n"), { key: "1key", value: "n" });

  for (const invalid of ["", "   ", "key: value", ":key value", "key:value", ":key", ":", "::value", ":bad key: value", ":key!: value"]) {
    assert.equal(parseCustomAttributeInput(invalid), null, `${JSON.stringify(invalid)} must be rejected`);
  }
  for (const key of ["__proto__", "constructor", "prototype"]) {
    assert.equal(parseCustomAttributeInput(`:${key}: value`), null, `:${key}: must be rejected`);
    assert.equal(parseCustomAttributeInput(`:${key}:`), null, `:${key}: must be rejected`);
  }
});

test("formatTabCountLabel hides zero counts and appends positive counts", () => {
  assert.equal(formatTabCountLabel("Files", 0), "Files");
  assert.equal(formatTabCountLabel("Files", -1), "Files");
  assert.equal(formatTabCountLabel("Files", 1), "Files (1)");
  assert.equal(formatTabCountLabel("Diagnostics", 12), "Diagnostics (12)");
  assert.equal(formatTabCountLabel("", 3), " (3)");
});

test("defaultConvertOutputPath derives paste and Markdown targets with .adoc extension", () => {
  assert.equal(defaultConvertOutputPath("", true), "pasted.adoc");
  assert.equal(defaultConvertOutputPath("docs/guide.md", true), "pasted.adoc");
  assert.equal(defaultConvertOutputPath("", false), "");
  assert.equal(defaultConvertOutputPath("   ", false), "");
  assert.equal(defaultConvertOutputPath("docs/guide.md", false), "docs/guide.adoc");
  assert.equal(defaultConvertOutputPath("docs/guide.markdown", false), "docs/guide.adoc");
  assert.equal(defaultConvertOutputPath("docs/guide.MD", false), "docs/guide.adoc");
  assert.equal(defaultConvertOutputPath("docs/guide.Markdown", false), "docs/guide.adoc");
  assert.equal(defaultConvertOutputPath("  docs/guide.md  ", false), "docs/guide.adoc");
  assert.equal(defaultConvertOutputPath("docs/guide", false), "docs/guide.adoc");
  assert.equal(defaultConvertOutputPath("dir.v1/md-notes", false), "dir.v1/md-notes.adoc");
});
