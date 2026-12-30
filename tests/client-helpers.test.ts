import assert from "node:assert/strict";
import test from "node:test";
import { parseAsciiDoc } from "../shared/asciidoc-ast.ts";
import { getCompletions } from "../shared/asciidoc-editing.ts";
import { INSPECTION_CATALOG, INSPECTION_CATEGORIES } from "../shared/asciidoc-inspections.ts";
import { renderAsciiDocHtml } from "../shared/asciidoc-renderer.ts";
import { PLUGIN_DISPLAY_NAME, PLUGIN_ID, PLUGIN_VERSION_LABEL } from "../shared/contracts.ts";
import {
  applyInspectionPreset, buildGutterNumbers, conversionTarget, createRequestGate, defaultConvertOutputPath,
  formatTabCountLabel, formatVersionDiagnostic, getCursorLineCol, getOffsetForLine, getWorkspaceIndex,
  indexWarning, insertText, invalidateWorkspaceIndex, mapPreviewLineToSource, mapSourceLineToPreview, normalizeEditorInput,
  parseCustomAttributeInput, previewAnalysis, previewContent, previewImageOrigins, restoreFileEol, schedulePreview,
  smartEnterChange, standaloneHtml, stripPreviewBridge, summarizeInspections, watchWorkspaceIndex, workspaceIndexKey,
  type Preview, type PreviewFrame, type WorkspaceIndex,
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

test("formatVersionDiagnostic joins plugin identity with optional host and platform metadata", () => {
  const base = `${PLUGIN_DISPLAY_NAME} ${PLUGIN_VERSION_LABEL} (${PLUGIN_ID})`;
  assert.equal(base, "Paseo AsciiDoc v0.3.0 (adoc-panel)");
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
