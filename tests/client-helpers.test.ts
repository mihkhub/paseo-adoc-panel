import assert from "node:assert/strict";
import test from "node:test";
import { parseAsciiDoc } from "../shared/asciidoc-ast.ts";
import { getCompletions } from "../shared/asciidoc-editing.ts";
import { renderAsciiDocHtml } from "../shared/asciidoc-renderer.ts";
import {
  buildGutterNumbers, conversionTarget, createRequestGate, getCursorLineCol, getOffsetForLine, getWorkspaceIndex,
  indexWarning, insertText, invalidateWorkspaceIndex, mapPreviewLineToSource, mapSourceLineToPreview, normalizeEditorInput,
  previewAnalysis, previewContent, previewImageOrigins, restoreFileEol, schedulePreview, smartEnterChange, standaloneHtml,
  stripPreviewBridge, watchWorkspaceIndex, workspaceIndexKey, type Preview, type PreviewFrame, type WorkspaceIndex,
} from "../client/ui-helpers.ts";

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
