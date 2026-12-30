import assert from "node:assert/strict";
import fs, { mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, symlink, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { type TestContext } from "node:test";
import {
  detectAntoraContext, discoverAntoraComponents, loadAsciidoctorConfigChain, mapBounded, resolveAntoraTarget,
} from "../server/config-antora.ts";
import { exportAsciiDoc, runCodeSnippet } from "../server/exporter.ts";
import {
  handleConvertMarkdown, handleExport, handleIndexWorkspace, handleRefactorInclude,
  handleRenderPreview, handleResolveTarget, handleRunSnippet,
} from "../server/handlers.ts";
import { indexWorkspaceAsciiDoc } from "../server/indexer.ts";
import { evaluatePrefixConditionals, preprocessAsciiDoc } from "../server/preprocessor.ts";
import { runInspections } from "../shared/asciidoc-inspections.ts";
import { AsciiDocSettingsSchema, asciidocIndexWorkspaceRpc, asciidocRenderPreviewRpc } from "../shared/contracts.ts";

// A sibling outside the workspace, still inside the test's own scratch tree,
// lets us exercise containment without depending on any real user files.
async function workspace(t: TestContext) {
  const temp = await mkdtemp(join(tmpdir(), "paseo-samaritan-"));
  t.after(async () => {
    await rm(temp, { recursive: true, force: true });
    await assert.rejects(stat(temp), { code: "ENOENT" });
  });
  const root = await realpath(temp);
  const workspacePath = join(root, "project");
  async function put(relative: string, source: string) {
    const path = join(workspacePath, relative);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, source);
    return path;
  }
  const filePath = await put("docs/start.adoc", "= Draft\n");
  return { root, put, workspacePath, filePath, location: { filePath, workspacePath } };
}

async function antora(t: TestContext) {
  const ws = await workspace(t);
  const playbook = await ws.put("antora-playbook.yml", `site:
  title: Docs
asciidoc:
  attributes:
    product: Global
    edition: Community`);
  await ws.put("guide/antora.yml", `name: guide
title: 'User Guide'
version: 1.0
asciidoc:
  attributes:
    product: Local`);
  await ws.put("ref/antora.yml", 'name: reference\nversion: "2.0"');
  const page = await ws.put("guide/modules/ROOT/pages/index.adoc", `= Welcome
:page-aliases: old.adoc

== Start Here
// TODO: finish
# Incorrect heading`);
  const part = await ws.put("guide/modules/ROOT/partials/message.adoc", "Hello from a partial");
  const target = await ws.put("ref/modules/api/pages/use.adoc", "= Usage\n\n[[method]]\n== Method");
  return { ...ws, playbook, page, part, target };
}

test("config cascade stops at the workspace, rebases each configdir and honors overrides and unsets", async t => {
  const { filePath, workspacePath, put } = await workspace(t);
  await put("../.asciidoctorconfig", ":outside: ignored");
  const parent = await put(".asciidoctorconfig", ":product: Parent\n:remove: value\n:assets: {asciidoctorconfigdir}/assets");
  const child = await put("docs/.asciidoctorconfig.adoc", ":product: Child\n:!remove:\n:examples: {asciidoctorconfigdir}/examples");
  const config = await loadAsciidoctorConfigChain(filePath, workspacePath);
  assert.deepEqual(config.configFiles, [parent, child]);
  assert.deepEqual(config.attributes, {
    product: "Child", assets: join(workspacePath, "assets"), examples: join(dirname(filePath), "examples"),
    asciidoctorconfigdir: dirname(filePath),
  });
  assert.deepEqual(config.prependedSource.split("\n").filter(line => line.startsWith(":asciidoctorconfigdir:")),
    [workspacePath, dirname(filePath)].map(dir => `:asciidoctorconfigdir: ${dir}`));
});

test("Antora combines playbook, component and intrinsic attributes and resolves versioned resources", async t => {
  const { workspacePath, filePath, page, part, target, playbook } = await antora(t);
  const { components, playbooks } = await discoverAntoraComponents(workspacePath);
  assert.deepEqual(playbooks, [playbook]);
  assert.deepEqual(components.map(c => [c.name, c.version, c.modules]), [["guide", "1.0", ["ROOT"]], ["reference", "2.0", ["api"]]]);
  const context = await detectAntoraContext(page, workspacePath);
  assert.equal(context.isAntora, true);
  assert.equal(context.playbookPath, playbook);
  assert.equal(context.family, "pages");
  assert.partialDeepStrictEqual(context.attributes, {
    product: "Local", edition: "Community", "page-module": "ROOT", "page-component-name": "guide",
    "page-component-version": "1.0", "page-component-title": "User Guide", partialsdir: dirname(part),
  });
  assert.equal((await detectAntoraContext(filePath, workspacePath)).isAntora, false);
  assert.deepEqual(await resolveAntoraTarget("2.0@reference:api:page$use.adoc#method", page, workspacePath, components),
    { resolvedPath: target, anchorId: "method" });
  assert.equal((await resolveAntoraTarget("1.0@reference:api:use.adoc", page, workspacePath)).resolvedPath, undefined);
  const included = await preprocessAsciiDoc({ workspacePath, filePath: page, antoraContext: context, safeMode: "safe",
    source: "include::partial$message.adoc[]" });
  assert.deepEqual(included.includedFiles, [part]);
  assert.equal(included.expandedSource, "Hello from a partial");
});

test("includes select ranges and tags, accumulate level offsets, and distinguish optional misses", async t => {
  const { put, location } = await workspace(t);
  const part = await put("docs/part.adoc", "skip\n// tag::intro[]\n== Heading\nbody\n// end::intro[]\nlast\n");
  const nested = await put("docs/sub/nested.adoc", "include::../part.adoc[tag=intro,leveloffset=+1]");
  const result = await preprocessAsciiDoc({ ...location, safeMode: "safe", attributes: { part: "part.adoc" },
    source: ["include::{part}[lines=3..4;6]", "include::sub/nested.adoc[leveloffset=+1]", "include::missing.adoc[opts=optional]"].join("\n") });
  assert.equal(result.expandedSource, "== Heading\nbody\nlast\n==== Heading\nbody");
  assert.deepEqual(result.includedFiles, [part, nested]);
  assert.deepEqual(result.warnings, []);
  const missing = await preprocessAsciiDoc({ ...location, safeMode: "safe", source: "include::missing.adoc[]" });
  assert.deepEqual(result.requiredIncludeErrors, []);
  assert.deepEqual(missing.requiredIncludeErrors, missing.warnings);
  assert.match(missing.warnings[0], /not found/i);
  assert.deepEqual(missing.includedFiles, []);
});

test("include recursion is detected on the active chain, not for sibling reuse", async t => {
  const { put, location } = await workspace(t);
  const a = await put("docs/a.adoc", "A\ninclude::b.adoc[]");
  const b = await put("docs/b.adoc", "B\ninclude::a.adoc[]");
  const result = await preprocessAsciiDoc({ ...location, safeMode: "safe", source: "include::a.adoc[]\nafter" });
  assert.deepEqual(result.includedFiles, [a, b]);
  assert.equal(result.warnings.length, 1);
  assert.deepEqual(result.requiredIncludeErrors, result.warnings);
  assert.match(result.warnings[0], /cycle.*a\.adoc/i);
  assert.equal(result.expandedSource, "A\nB\n// include::a.adoc[]\nafter");
  const limited = await preprocessAsciiDoc({ ...location, safeMode: "safe", source: "include::a.adoc[]", maxDepth: 1 });
  assert.deepEqual(limited.includedFiles, [a]);
  assert.match(limited.warnings[0], /depth/i);
});

test("nested conditionals handle AND, OR, numeric comparisons and disabled branches without side effects", async t => {
  const { location } = await workspace(t);
  const result = await preprocessAsciiDoc({ ...location, safeMode: "safe", source: `:level: 12
ifdef::level+enabled[]
visible
ifeval::[{level} >= 10]
large
endif::[]
endif::[]
ifdef::absent,enabled[either]
ifndef::absent[missing]
ifndef::enabled[]
:leak: wrong
include::absent.adoc[]
endif::[]
ifeval::[{level} < 2][small]
:!enabled:
ifndef::enabled[unset]`, attributes: { enabled: "" } });
  assert.equal(result.expandedSource, ":level: 12\nvisible\nlarge\neither\nmissing\n:!enabled:\nunset");
  assert.deepEqual(result.attributes, { level: "12" });
  assert.deepEqual(result.inactiveLines, [11, 12, 14]);
  assert.deepEqual(result.warnings, []);
  const malformed = await preprocessAsciiDoc({ ...location, safeMode: "safe", source: "endif::[]\nifndef::absent[]" });
  assert.match(malformed.warnings[0], /unmatched/i);
  assert.match(malformed.warnings[1], /unclosed/i);
});

test("safe mode blocks both parent traversal and symlinks to an existing outside file", async t => {
  const { put, filePath, location } = await workspace(t);
  const outside = await put("../outside.adoc", "OUTSIDE_MARKER");
  await symlink(outside, join(dirname(filePath), "alias.adoc"));
  const allowed = await put("docs/local.adoc", "INSIDE_MARKER");
  const result = await preprocessAsciiDoc({ ...location, safeMode: "safe",
    source: "include::../../outside.adoc[]\ninclude::alias.adoc[]\ninclude::local.adoc[]" });
  assert.deepEqual(result.includedFiles, [allowed]);
  assert.doesNotMatch(result.expandedSource, /OUTSIDE_MARKER/);
  assert.match(result.expandedSource, /INSIDE_MARKER/);
  assert.equal(result.warnings.length, 2);
  assert.deepEqual(result.requiredIncludeErrors, result.warnings);
  assert.match(result.warnings[0], /outside workspace/i);
  assert.match(result.warnings[1], /symlink.*outside workspace/i);
});

test("secure mode disables even valid local includes", async t => {
  const { put, location } = await workspace(t);
  await put("docs/local.adoc", "LOCAL_MARKER");
  const result = await preprocessAsciiDoc({ ...location, safeMode: "secure", source: "include::local.adoc[]" });
  assert.deepEqual(result.includedFiles, []);
  assert.doesNotMatch(result.expandedSource, /LOCAL_MARKER/);
  assert.deepEqual(result.requiredIncludeErrors, result.warnings);
  assert.match(result.warnings[0], /disabled in secure mode/i);
});

test("workspace index links files, component metadata, symbols, aliases, TODOs and diagnostics", async t => {
  const { workspacePath, page, playbook, put } = await antora(t);
  await put("node_modules/ignored.adoc", "# ignored");
  await put("notes.txt", "// TODO: ignored");
  const result = await indexWorkspaceAsciiDoc(workspacePath, { includeDiagnostics: true, runDiagnosticsFn: runInspections });
  assert.deepEqual(result.playbooks, [playbook]);
  assert.deepEqual(result.antoraComponents.map(c => c.name), ["guide", "reference"]);
  assert.equal(result.files.some(f => f.relativePath.includes("ignored") || f.relativePath === "notes.txt"), false);
  assert.partialDeepStrictEqual(result.files.find(f => f.filePath === page), {
    title: "Welcome", componentName: "guide", moduleName: "ROOT", sectionCount: 1, diagnosticCount: 1,
  });
  assert.equal(result.pageAliases["old.adoc"], page);
  assert.deepEqual(result.symbols.filter(s => s.filePath === page).map(s => [s.kind, s.name, s.line]), [
    ["section", "Start Here", 4], ["anchor", "_start_here", 4], ["attribute", "page-aliases", 2], ["todo", "TODO: finish", 5],
  ]);
  assert.deepEqual(result.todos.map(s => [s.filePath, s.line]), [[page, 5]]);
  assert.deepEqual(result.diagnostics.map(d => [d.filePath, d.line, d.ruleId]), [[page, 6, "AsciiDocHeadingStyle"]]);
  const filtered = await handleIndexWorkspace({ workspacePath, query: "WELCOME", includeDiagnostics: false });
  assert.deepEqual(filtered.files.map(f => f.filePath), [page]);
  assert.deepEqual(filtered.diagnostics, []);
  assert.ok(asciidocIndexWorkspaceRpc.output.safeParse(filtered).success);
});

test("HTML export produces a standalone file and leaves no staging directory", async t => {
  const { location, workspacePath, put } = await workspace(t);
  const result = await exportAsciiDoc({ ...location, format: "html", source: "= Guide", html: "<h1>Guide</h1>", outputPath: "out/guide.html" });
  assert.equal(result.ok, true);
  const output = join(workspacePath, "out/guide.html");
  assert.equal(result.outputPath, output);
  const text = await readFile(output, "utf8");
  assert.equal(text, result.htmlPreview);
  assert.match(text, /^<!doctype html>[\s\S]*<body><h1>Guide<\/h1><\/body><\/html>$/i);
  assert.deepEqual(await readdir(dirname(output)), ["guide.html"]);
  await put("docs/part.adoc", "Included *{item}*");
  const saved = await handleExport({ ...location, format: "html", source: ":item: text\n\ninclude::part.adoc[]" });
  assert.ok(saved.ok && saved.outputPath);
  const rendered = await readFile(saved.outputPath, "utf8");
  assert.equal(saved.htmlPreview, rendered);
  assert.match(rendered, /^<!doctype html>/i);
  assert.match(rendered, /Included <strong>text<\/strong>/);
  assert.doesNotMatch(rendered, /<script\b/i);
});

test("export rejects traversal, directory symlinks and source overwrite without modifying files", async t => {
  const { location, workspacePath, root, filePath } = await workspace(t);
  await symlink(root, join(workspacePath, "out"), "dir");
  for (const outputPath of ["../escape.html", "out/escape.html", filePath]) {
    const result = await exportAsciiDoc({ ...location, format: "html", source: "", html: "wrong", outputPath });
    assert.equal(result.ok, false);
    assert.match(result.message, /outside|symlink|overwrite/i);
  }
  await assert.rejects(stat(join(root, "escape.html")), { code: "ENOENT" });
  assert.equal(await readFile(filePath, "utf8"), "= Draft\n");
});

test("snippets require opt-in, reject unsupported languages and run a fixed Node calculation when enabled", async t => {
  const { location, root } = await workspace(t);
  const snippet = { ...location, language: "js", code: "console.log(6 * 7)" };
  const defaults = AsciiDocSettingsSchema.parse({});
  assert.equal(defaults.enableCodeExecution, false);
  const disabled = await runCodeSnippet({ ...snippet, enableCodeExecution: defaults.enableCodeExecution });
  assert.equal(disabled.ok, false);
  assert.match(disabled.error ?? "", /disabled/i);
  assert.equal((await handleRunSnippet(snippet)).ok, false);
  const invalid = await runCodeSnippet({ ...snippet, enableCodeExecution: true, language: "unknown" });
  assert.match(invalid.error ?? "", /unsupported/i);
  // Keep the runner's own temporary directory inside this isolated fixture.
  const previous = process.env.TMPDIR;
  try {
    process.env.TMPDIR = root;
    const result = await runCodeSnippet({ ...snippet, enableCodeExecution: true });
    assert.partialDeepStrictEqual(result, { ok: true, exitCode: 0, stdout: "42\n", stderr: "" });
    assert.deepEqual(await readdir(root), ["project"]);
  } finally {
    if (previous === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = previous;
  }
});

test("preview expands draft includes while outline and diagnostics address original source lines", async t => {
  const { put, location } = await workspace(t);
  const config = await put(".asciidoctorconfig", ":product: Paseo");
  const part = await put("docs/part.adoc", "Hello *{product}*\n\nAnother paragraph");
  const source = "= Draft\n\ninclude::part.adoc[]\n\n== Topic\n# Wrong";
  const preview = asciidocRenderPreviewRpc.output.parse(await handleRenderPreview({ ...location, source, themeMode: "dark" }));
  assert.match(preview.html, /Hello <strong>Paseo<\/strong>/);
  assert.match(preview.html, /color-scheme:dark/);
  assert.match(preview.markdown, /Hello \*\*Paseo\*\*/);
  assert.deepEqual(preview.outline.map(n => [n.title, n.line]), [["part.adoc", 3], ["Topic", 5]]);
  assert.deepEqual(preview.diagnostics.map(d => [d.ruleId, d.line]), [["AsciiDocHeadingStyle", 6]]);
  assert.deepEqual(preview.includedFiles, [part]);
  assert.deepEqual(preview.configFiles, [config]);
  assert.deepEqual(preview.preprocessorWarnings, []);
});

test("host denylist controls missing Antora descriptions in both preview and index", async t => {
  const { workspacePath, page } = await antora(t);
  const source = await readFile(page, "utf8");
  const missing = "AsciiDocDescriptionExists";
  for (const enabled of [true, false]) {
    const values = AsciiDocSettingsSchema.parse({ disabledInspections: enabled ? [] : [missing] });
    const handle = { read: async () => ({ status: "ready" as const, revision: "1", values }) };
    const preview = await handleRenderPreview({ workspacePath, filePath: page, source }, handle);
    const index = await handleIndexWorkspace({ workspacePath, includeDiagnostics: true }, handle);
    for (const result of [preview, index]) {
      assert.equal(result.diagnostics.some(d => d.filePath === page && d.ruleId === missing), enabled);
      assert.ok(result.diagnostics.some(d => d.filePath === page && d.ruleId === "AsciiDocHeadingStyle"));
    }
  }
});

test("preview uses continued and included attributes and ignores only inactive root lines", async t => {
  const { put, location } = await workspace(t);
  await put(".asciidoctorconfig", ":config: configured");
  await put("docs/part.adoc", "ifdef::absent[]\n{hidden}\nendif::[]\n:part: {config} {setting}");
  const source = [":x: one \\", "  two", ":y: three \\", "  four +", "  five", "include::part.adoc[]", "",
    "{x} {y} {part}", "ifdef::nope[]", "{missing}", "endif::[]", "ifdef::nope[{also-missing}]", "{visible}"].join("\n");
  const preview = await handleRenderPreview({ ...location, source, settingsOverride: { customAttributes: { setting: "value" } } });
  assert.equal(preview.attributes.x, "one two");
  assert.equal(preview.attributes.y, "three four five");
  assert.match(preview.html, /one two three four five configured value/);
  assert.deepEqual(preview.diagnostics.filter(d => d.ruleId === "AsciiDocAttributeShouldBeDefined").map(d => d.line), [13]);
  const result = await preprocessAsciiDoc({ ...location, source, safeMode: "safe" });
  assert.deepEqual(result.inactiveLines, [10, 12]);
});

test("preview checks cross-file xref fragments against each target once per request", async t => {
  const { put, location } = await workspace(t);
  const other = await put("docs/other.adoc", "= Other\n\n== Intro");
  const source = "xref:other.adoc[] xref:other.adoc#absent[] xref:./other.adoc#_intro[]";
  const reads = t.mock.method(fs, "open");
  syncBuiltinESMExports();
  try {
    const preview = await handleRenderPreview({ ...location, source });
    assert.deepEqual(preview.diagnostics.map(d => d.ruleId), ["AsciiDocLinkResolve"]);
    assert.match(preview.diagnostics[0].message, /#absent/);
    assert.equal(reads.mock.calls.filter(call => call.arguments[0] === other).length, 1);
  } finally {
    reads.mock.restore();
    syncBuiltinESMExports();
  }
  await put("docs/other.adoc", "== Intro\n\n[[absent]]\n== New");
  assert.deepEqual((await handleRenderPreview({ ...location, source })).diagnostics, []);
});

test("Antora preview shares one workspace scan across context, includes, xrefs and aliases", async t => {
  const { workspacePath, page } = await antora(t);
  const source = ["= Draft", "", "include::partial$message.adoc[]", "", "xref:reference:api:use.adoc#method[]",
    "xref:reference:api:use.adoc#absent[]", "xref:old.adoc[]"].join("\n");
  const scans = t.mock.method(fs, "readdir");
  syncBuiltinESMExports();
  try {
    const preview = await handleRenderPreview({ filePath: page, workspacePath, source });
    assert.match(preview.html, /Hello from a partial/);
    assert.equal(preview.attributes.edition, "Community");
    assert.ok(preview.diagnostics.some(d => d.ruleId === "AsciiDocXrefToPageAlias"));
    assert.deepEqual(preview.diagnostics.filter(d => d.ruleId === "AsciiDocLinkResolve").map(d => d.line), [6]);
    assert.equal(scans.mock.calls.filter(call => call.arguments[0] === workspacePath).length, 1);
  } finally {
    scans.mock.restore();
    syncBuiltinESMExports();
  }
});

test("preview embeds only bounded, workspace-local images and never reads them in secure mode", async t => {
  const { location, put, filePath } = await workspace(t);
  await put("docs/media/a&b.png", "local");
  await put("docs/large.jpg", "x".repeat(2 * 1024 * 1024 + 1));
  await put("docs/notes.txt", "not an image");
  const outside = await put("../secret.png", "secret");
  await symlink(outside, join(dirname(filePath), "alias.png"));
  const source = ["image::../../secret.png[]", "image::alias.png[]", "image::large.jpg[]", "image::notes.txt[]",
    "image::https://example.org/image.png[]", ":imagesdir: media", "", "image::a&b.png[Local]", "", "Inline image:a&b.png[]"].join("\n");
  const preview = await handleRenderPreview({ ...location, source });
  assert.deepEqual(preview.html.match(/src="data:[^"]+"/g), Array(2).fill(`src="data:image/png;base64,${Buffer.from("local").toString("base64")}"`));
  assert.match(preview.html, /src="https:\/\/example.org\/image.png"/);
  const reads = t.mock.method(fs, "open");
  syncBuiltinESMExports();
  try {
    const secure = await handleRenderPreview({ ...location, source, settingsOverride: { safeMode: "secure" } });
    assert.doesNotMatch(secure.html, /src="data:/);
    assert.equal(reads.mock.callCount(), 0);
  } finally {
    reads.mock.restore();
    syncBuiltinESMExports();
  }
});

test("preview settings may tighten host permissions but cannot enable execution or outside reads", async t => {
  const { put, location } = await workspace(t);
  await put("../outside.adoc", "OUTSIDE_MARKER");
  const preview = await handleRenderPreview({ ...location, source: "include::../../outside.adoc[]\n\n[source,js]\n----\n1\n----",
    settingsOverride: { safeMode: "unsafe", enableCodeExecution: true } });
  assert.deepEqual(preview.includedFiles, []);
  assert.match(preview.preprocessorWarnings[0], /outside workspace/i);
  assert.doesNotMatch(preview.html, /OUTSIDE_MARKER|data-action="run"/);
  await put("docs/local.adoc", "inside");
  const secure = await handleRenderPreview({ ...location, source: "include::local.adoc[]", settingsOverride: { safeMode: "secure" } });
  assert.match(secure.preprocessorWarnings[0], /secure mode/i);
});

test("extract and inline preserve line endings, avoid clobbering and leave deletion opt-in", async t => {
  const { location, filePath } = await workspace(t);
  const source = "= Draft\r\n\r\nOne\r\nTwo\r\nAfter";
  const input = { ...location, source, mode: "extract" as const, startLine: 3, endLine: 4, targetRelativePath: "parts/one.adoc" };
  const extracted = await handleRefactorInclude(input);
  assert.equal(extracted.updatedSource, "= Draft\r\n\r\ninclude::parts/one.adoc[]\r\nAfter");
  const part = join(dirname(filePath), "parts/one.adoc");
  assert.equal(extracted.targetFilePath, part);
  assert.equal(await readFile(part, "utf8"), "One\r\nTwo\r\n");
  await assert.rejects(handleRefactorInclude(input), { code: "EEXIST" });
  await assert.rejects(handleRefactorInclude({ ...input, targetRelativePath: "../../bad.adoc" }), /outside/i);
  const inline = { ...location, mode: "inline" as const, source: extracted.updatedSource, startLine: 3, endLine: 3 };
  assert.equal((await handleRefactorInclude(inline)).updatedSource, source);
  assert.equal(await readFile(part, "utf8"), "One\r\nTwo\r\n");
  assert.equal((await handleRefactorInclude({ ...inline, deleteIncludedFile: true })).updatedSource, source);
  await assert.rejects(stat(part), { code: "ENOENT" });
  await assert.rejects(handleRefactorInclude({ ...inline, startLine: 1 }), /no include directive/i);
});

test("resolve target handles local anchors, component xrefs, aliases, URLs and absent fragments", async t => {
  const { workspacePath, page, target } = await antora(t);
  const location = { filePath: page, workspacePath, kind: "xref" as const };
  assert.deepEqual(await handleResolveTarget({ ...location, target: "_start_here" }), {
    resolved: true, targetPath: page, anchorId: "_start_here", line: 4,
  });
  assert.deepEqual(await handleResolveTarget({ ...location, target: "xref:reference:api:use.adoc#method[Method]" }), {
    resolved: true, targetPath: target, anchorId: "method", line: 3,
  });
  assert.equal((await handleResolveTarget({ ...location, target: "old.adoc" })).targetPath, page);
  assert.deepEqual(await handleResolveTarget({ ...location, kind: "link", target: "https://example.org" }), {
    resolved: true, externalUrl: "https://example.org",
  });
  const missing = await handleResolveTarget({ ...location, target: "#absent" });
  assert.equal(missing.resolved, false);
  assert.match(missing.reason ?? "", /anchor not found/i);
});

test("Markdown handler converts unsaved text and writes a sibling file only on request", async t => {
  const { put } = await workspace(t);
  const filePath = await put("docs/readme.md", "# Title\n\n**Hello**");
  const original = await handleConvertMarkdown({ filePath });
  assert.deepEqual(original, { asciidoc: "= Title\n\n*Hello*", warnings: [] });
  const output = join(dirname(filePath), "readme.adoc");
  await assert.rejects(stat(output), { code: "ENOENT" });
  const saved = await handleConvertMarkdown({ filePath, source: "## Draft", writeFile: true });
  assert.equal(saved.outputPath, output);
  assert.equal(await readFile(output, "utf8"), "== Draft");
  await assert.rejects(handleConvertMarkdown({ filePath, writeFile: true }), { code: "EEXIST" });
  assert.equal(await readFile(filePath, "utf8"), "# Title\n\n**Hello**");
});

test("BOM on a first-line version preserves its spelling across discovery, context and preview", async t => {
  const { put, workspacePath, page } = await antora(t);
  await put("guide/antora.yml", "\uFEFFversion: 1.0 # release\nname: guide");
  const discovery = await discoverAntoraComponents(workspacePath);
  assert.equal(discovery.components[0].version, "1.0");
  const context = await detectAntoraContext(page, workspacePath);
  const preview = await handleRenderPreview({ filePath: page, workspacePath, source: "{page-component-version}" });
  assert.deepEqual(preview.antoraContext, context);
  assert.equal(context.attributes["page-component-version"], "1.0");
});

test("nested selectors, inactive lines, continuations and failed includes preserve physical source coordinates", async t => {
  const { location, put, filePath } = await workspace(t);
  const part = await put("docs/part.adoc", "skip\ninclude::inner.adoc[tag=body]\nlast");
  const inner = await put("docs/inner.adoc", "skip\n// tag::body[]\ninside\n// end::body[]");
  const source = [":x: one +", " two", "ifdef::missing[]", "skip", "endif::[]", "include::part.adoc[lines=2..3]",
    "include::missing.adoc[]", "include::absent.adoc[opts=optional]", "after"].join("\n");
  const preview = await handleRenderPreview({ ...location, source });
  assert.equal(preview.hasExpandedIncludes, true);
  assert.ok(preview.html.includes(`data-source-line="3" data-source-file="${inner}"`));
  assert.deepEqual(preview.lineMap?.map(m => [m.renderedLine, m.sourceFile, m.sourceLine]), [
    [1, filePath, 1], [2, filePath, 2], [3, inner, 3], [4, part, 3], [5, filePath, 7], [6, filePath, 9],
  ]);
  const plain = await preprocessAsciiDoc({ ...location, source: "plain\n", safeMode: "safe" });
  assert.equal(plain.hasExpandedIncludes, false);
  assert.deepEqual(plain.lineMap.map(m => m.sourceLine), [1, 2]);
});

test("inline honors active ifdef, ifndef and ifeval assignments, rejects inactive directives", async t => {
  const { location, put } = await workspace(t);
  const active = await put("docs/current.adoc", "current");
  await put("docs/legacy.adoc", "legacy");
  const source = [":n: 2", "ifndef::missing[]", "ifeval::[{n} >= 2]", ":path: current", "endif::[]", "endif::[]",
    "ifdef::missing[]", ":path: legacy", "include::legacy.adoc[]", "endif::[]", "include::{path}.adoc[]"].join("\n");
  assert.deepEqual(evaluatePrefixConditionals(source, 8, {}), { active: false, attributes: { n: "2", path: "current" } });
  const input = { ...location, mode: "inline" as const, source, startLine: 11, endLine: 11 };
  const result = await handleRefactorInclude(input);
  assert.equal(result.targetFilePath, active);
  assert.ok(result.updatedSource.endsWith("\ncurrent"));
  await assert.rejects(handleRefactorInclude({ ...input, startLine: 9, endLine: 9 }), /inactive/i);
  await put("docs/attrs.adoc", ":path: current");
  const withInclude = ":path: legacy\ninclude::attrs.adoc[]\ninclude::{path}.adoc[]";
  assert.equal((await handleRefactorInclude({ ...input, source: withInclude, startLine: 3, endLine: 3 })).targetFilePath, active);
  const comment = { ...input, source: "////\ninclude::legacy.adoc[]\n////", startLine: 2, endLine: 2, deleteIncludedFile: true };
  await assert.rejects(handleRefactorInclude(comment), /no include directive|inactive/i);
  const newline = await put("docs/lines.adoc", "one\r\ntwo\r\n");
  const resultWithNewline = await handleRefactorInclude({ ...comment, source: "= Topic\ninclude::lines.adoc[]" });
  assert.ok(resultWithNewline.updatedSource.endsWith("one\r\ntwo\r\n"));
  await assert.rejects(stat(newline), { code: "ENOENT" });
});

test("inline does not restore an unset Antora attribute when resolving the selected directive", async t => {
  const { put, workspacePath, page } = await antora(t);
  const path = await put("guide/modules/ROOT/pages/Local.adoc", "keep");
  const source = ":product!:\ninclude::{product}.adoc[]";
  const preview = await handleRenderPreview({ filePath: page, workspacePath, source });
  assert.deepEqual(preview.includedFiles, []);
  await assert.rejects(handleRefactorInclude({ filePath: page, workspacePath, source, mode: "inline", startLine: 2, endLine: 2,
    deleteIncludedFile: true }), /not found/i);
  assert.equal(await readFile(path, "utf8"), "keep");
});

test("destructive inline rejects selectors and lossy transformations; empty selections are explicit errors", async t => {
  const { location, put } = await workspace(t);
  const body = "// tag::part[]\n== Intro\n// end::part[]\nother";
  const part = await put("docs/part.adoc", body);
  const input = { ...location, mode: "inline" as const, startLine: 1, endLine: 1, deleteIncludedFile: true };
  for (const option of ["lines=1", "tags=part", "tag=part", "leveloffset=+1"]) {
    await assert.rejects(handleRefactorInclude({ ...input, source: `include::part.adoc[${option}]` }), /partial|lossy|delete/i);
    assert.equal(await readFile(part, "utf8"), body);
  }
  for (const option of ["tag=missing", "tags=missing", "lines=99"]) {
    const source = `include::part.adoc[${option}]`;
    const result = await preprocessAsciiDoc({ ...location, source, safeMode: "safe" });
    assert.match(result.warnings[0], /matched no lines|unmatched|zero lines/i);
    await assert.rejects(handleRefactorInclude({ ...input, source }), /matched no lines|unmatched|zero lines/i);
    assert.equal(await readFile(part, "utf8"), body);
  }
  await put("docs/part.adoc", "ifdef::missing[]\nvaluable\nendif::[]");
  await assert.rejects(handleRefactorInclude({ ...input, source: "include::part.adoc[]" }), /lossy|delete/i);
});

test("export refuses incomplete documents before publication and standalone preview never creates a path", async t => {
  const { location, put, workspacePath } = await workspace(t);
  const previous = await put("docs/start.html", "previous");
  const input = { ...location, format: "html" as const, source: "include::missing.adoc[]" };
  const missing = await handleExport(input);
  assert.equal(missing.ok, false);
  assert.match(missing.message, /missing.adoc/);
  assert.equal(await readFile(previous, "utf8"), "previous");
  const direct = await exportAsciiDoc({ ...input, html: "incomplete", requiredIncludeErrors: ["blocked"] });
  assert.equal(direct.ok, false);
  assert.equal(await readFile(previous, "utf8"), "previous");
  const preview = await handleExport({ ...input, source: "= Draft\n\ninclude::missing.adoc[opts=optional]", previewOnly: true, outputPath: "new/file.html" });
  assert.equal(preview.ok, true);
  assert.equal(preview.outputPath, undefined);
  assert.match(preview.htmlPreview!, /^<!doctype html>/i);
  assert.doesNotMatch(preview.htmlPreview!, /<script\b|data-action=/i);
  await assert.rejects(stat(join(workspacePath, "new")), { code: "ENOENT" });
  assert.equal((await handleExport({ ...input, source: "include::missing.adoc[opts=optional]" })).ok, true);
});

test("Antora embeds imagesdir, image$ and confined absolute images but excludes outside paths", async t => {
  const { put, workspacePath, page } = await antora(t);
  const logo = await put("guide/modules/ROOT/images/logo.png", "logo");
  const outside = await put("../secret.png", "private");
  const source = ["logo.png", "image$logo.png", logo, outside].map(path => `image::${path}[]`).join("\n");
  const input = { filePath: page, workspacePath, source };
  const { html } = await handleRenderPreview(input);
  assert.deepEqual(html.match(/src="data:[^"]+"/g), Array(3).fill('src="data:image/png;base64,bG9nbw=="'));
  assert.doesNotMatch((await handleRenderPreview({ ...input, settingsOverride: { safeMode: "secure" } })).html, /src="data:/);
});

test("duplicate oversized and over-budget images are rejected before reading bytes", async t => {
  const { location, put } = await workspace(t);
  await put("docs/fill.png", "f".repeat(2 * 1024 * 1024));
  const large = await put("docs/large.png", "x".repeat(2 * 1024 * 1024 + 1));
  const over = await put("docs/over.png", "o".repeat(2 * 1024 * 1024));
  const source = [...Array(5).fill("fill"), "large", "large", "over", "over"].map(name => `image::${name}.png[]`).join("\n");
  const opened = t.mock.method(fs, "open");
  syncBuiltinESMExports();
  try {
    const { html } = await handleRenderPreview({ ...location, source });
    assert.equal(html.match(/src="data:/g)?.length, 5);
    for (const path of [large, over]) assert.equal(opened.mock.calls.filter(c => c.arguments[0] === path).length, 0);
  } finally { opened.mock.restore(); syncBuiltinESMExports(); }
});

test("index uses a single configured snapshot for forward aliases, fragment diagnostics and missing xrefs", async t => {
  const { put, workspacePath, page } = await antora(t);
  const config = await put(".asciidoctorconfig", ":idprefix: topic_");
  const early = await put("guide/modules/ROOT/pages/a.adoc", "xref:old.adoc[] xref:absent.adoc[] xref:index.adoc#topic_start_here[]\nxref:index.adoc#bad[]");
  const scans = t.mock.method(fs, "readdir");
  const reads = t.mock.method(fs, "readFile");
  syncBuiltinESMExports();
  try {
    const result = await handleIndexWorkspace({ workspacePath, includeDiagnostics: true });
    assert.ok(result.symbols.some(s => s.filePath === page && s.kind === "anchor" && s.name === "topic_start_here"));
    assert.equal(scans.mock.calls.filter(c => c.arguments[0] === workspacePath).length, 1);
    const directories = scans.mock.calls.map(c => c.arguments[0]);
    assert.equal(new Set(directories).size, directories.length);
    for (const path of [early, page, config]) assert.equal(reads.mock.calls.filter(c => c.arguments[0] === path).length, 1);
    const issues = result.diagnostics.filter(d => d.filePath === early);
    assert.ok(issues.some(d => d.ruleId === "AsciiDocXrefToPageAlias"));
    assert.deepEqual(issues.filter(d => d.ruleId === "AsciiDocLinkResolve").map(d => d.line), [1, 2]);
  } finally { reads.mock.restore(); scans.mock.restore(); syncBuiltinESMExports(); }
});

test("real read failures surface through config, discovery, preview and index, absent optional files do not", async t => {
  const { put, filePath, workspacePath, location } = await workspace(t);
  const config = await put(".asciidoctorconfig", ":product: value");
  const descriptor = await put("antora.yml", "name: guide");
  const original = fs.readFile;
  const reads = t.mock.method(fs, "readFile", async (...args: Parameters<typeof original>) => {
    if ([config, descriptor, filePath].includes(String(args[0]))) throw Object.assign(new Error("disk failure"), { code: "EIO" });
    return original(...args);
  });
  syncBuiltinESMExports();
  try {
    const chain = await loadAsciidoctorConfigChain(filePath, workspacePath);
    assert.equal(chain.warnings.length, 1);
    assert.match(chain.warnings[0], /EIO.*asciidoctorconfig|asciidoctorconfig.*EIO/);
    const discovery = await discoverAntoraComponents(workspacePath);
    assert.ok(discovery.warnings.some(w => w.includes("antora.yml") && w.includes("EIO")));
    const preview = await handleRenderPreview({ ...location, source: "draft" });
    assert.ok(preview.preprocessorWarnings.some(w => w.includes("EIO")));
    const exported = await handleExport({ ...location, format: "html", source: "draft" });
    assert.equal(exported.ok, false);
    assert.match(exported.message, /EIO/);
    const index = await handleIndexWorkspace({ workspacePath });
    assert.ok(index.partialWarnings?.some(w => w.includes(filePath) && w.includes("EIO")));
  } finally { reads.mock.restore(); syncBuiltinESMExports(); }
});

test("typing shares discovery and lazy aliases; directory changes, indexing and refactor writes invalidate", async t => {
  const { workspacePath, page, put } = await antora(t);
  const input = { filePath: page, workspacePath, source: "xref:old.adoc[]" };
  const scans = t.mock.method(fs, "readdir");
  const reads = t.mock.method(fs, "open");
  syncBuiltinESMExports();
  const count = () => scans.mock.calls.filter(c => c.arguments[0] === workspacePath).length;
  try {
    await Promise.all([handleRenderPreview(input), handleRenderPreview(input)]);
    await handleRenderPreview({ ...input, source: input.source + " text" });
    assert.equal(count(), 1);
    assert.equal(reads.mock.calls.filter(c => c.arguments[0] === page).length, 1);
    await put("new.adoc", "= New");
    await fs.utimes(workspacePath, 100, 100);
    await handleRenderPreview(input);
    assert.equal(count(), 2);
    await handleIndexWorkspace({ workspacePath });
    await handleRenderPreview(input);
    assert.equal(count(), 4);
    await handleRefactorInclude({ ...input, startLine: 1, endLine: 1, mode: "extract", targetRelativePath: "extracted.adoc" });
    await handleRenderPreview(input);
    assert.equal(count(), 5);
  } finally { reads.mock.restore(); scans.mock.restore(); syncBuiltinESMExports(); }
});

test("index and lazy alias file reads overlap without exceeding sixteen workers", async t => {
  const { put, workspacePath, page } = await antora(t);
  for (let i = 0; i < 32; i++) await put(`docs/p${i}.adoc`, "text");
  for (const method of ["readFile", "open"] as const) {
    const original = fs[method];
    let active = 0, peak = 0;
    // Hold the first wave until all workers have arrived, not for a guessed
    // disk latency. The watchdog lets a broken/serial implementation fail.
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const watchdog = setTimeout(release, 2000);
    const calls = t.mock.method(fs, method, async (...args: unknown[]) => {
      if (/p\d+\.adoc$/.test(String(args[0]))) {
        peak = Math.max(++active, peak);
        if (active === 16) release();
        await gate;
        active--;
      }
      return Reflect.apply(original, fs, args);
    });
    syncBuiltinESMExports();
    try {
      if (method === "readFile") await handleIndexWorkspace({ workspacePath });
      else await handleRenderPreview({ workspacePath, filePath: page, source: "xref:old.adoc[]" });
      assert.equal(peak, 16, `${method}: ${peak} simultaneous reads`);
    } finally { clearTimeout(watchdog); calls.mock.restore(); syncBuiltinESMExports(); }
  }
});

test("bounded workers overlap independent reads, respect the limit and retain input order", async () => {
  let active = 0, peak = 0;
  const items = Array.from({ length: 35 }, (_, i) => i);
  const result = await mapBounded(items, undefined, async i => {
    peak = Math.max(peak, ++active);
    await new Promise(resolve => setTimeout(resolve, i % 2));
    active--;
    return i * 2;
  });
  assert.equal(peak, 16);
  assert.deepEqual(result, items.map(i => i * 2));
});

test("reassigned path attributes resolve each include at its source position in preview and index", async t => {
  const { put, filePath, workspacePath, location } = await workspace(t);
  await put("docs/a/part.adoc", "Part A");
  await put("docs/b/part.adoc", "Part B");
  const source = [
    ":root: a",
    "include::{root}/part.adoc[]",
    ":root: b",
    "include::{root}/part.adoc[]",
  ].join("\n");
  await put("docs/start.adoc", source);
  const preview = await handleRenderPreview({ ...location, source });
  assert.match(preview.html, /Part A/);
  assert.match(preview.html, /Part B/);
  assert.deepEqual(preview.diagnostics.filter(d => d.ruleId === "AsciiDocLinkResolve"), []);
  const index = await handleIndexWorkspace({ workspacePath });
  assert.deepEqual(index.diagnostics.filter(d => d.filePath === filePath && d.ruleId === "AsciiDocLinkResolve"), []);
});

test("large HTML export writes complete document without silent truncation", async t => {
  const { location } = await workspace(t);
  const blocks = Array.from({ length: 600 }, (_, i) => `Block ${i}: ${"z".repeat(900)}`).join("\n\n");
  const source = `= Big Doc\n\n${blocks}\n\nEND_OF_EXPORT_SENTINEL`;
  const exported = await handleExport({ ...location, format: "html", source });
  assert.equal(exported.ok, true);
  assert.ok(exported.outputPath);
  const written = await fs.readFile(exported.outputPath, "utf8");
  assert.doesNotMatch(written, /Output truncated\./);
  assert.match(written, /END_OF_EXPORT_SENTINEL/);
});
