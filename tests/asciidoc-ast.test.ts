import assert from "node:assert/strict";
import test from "node:test";
import { asciidocExportRpc, asciidocIndexWorkspaceRpc, asciidocRenderPreviewRpc } from "../shared/contracts.ts";
import {
  buildOutline, generateSectionId, getBreadcrumbsAtLine, getBreadcrumbsFromOutline, getOpaqueLineRanges,
  isLineOpaque, parseAntoraResourceId, parseAsciiDoc, parseMacroAttrList, replayAttributesToLine,
  resolveAttributes, selectListingDelimiter,
} from "../shared/asciidoc-ast.ts";

test("header and attribute ranges survive CRLF, continuations, overrides and unsets", () => {
  const source = ["= Book", "Ada Doe <ada@example.com>", "v1.2, 2025-02-01: Revision", ":a: 1",
    ":summary: one \\", "  two \\", "three", ":!a:", "", "See {summary}."];
  const doc = parseAsciiDoc(source.join("\r\n"), { a: "default", Product: "Paseo" });
  assert.equal(doc.source, source.join("\n"));
  assert.deepEqual(doc.header, { title: "Book", line: 1, endLine: 8, author: "Ada Doe", email: "ada@example.com",
    revision: source[2], revnumber: "1.2", revdate: "2025-02-01", revremark: "Revision" });
  assert.deepEqual(doc.attributeEntries, [
    { name: "a", value: "1", unset: false, line: 4, endLine: 4 },
    { name: "summary", value: "one two three", unset: false, line: 5, endLine: 7 },
    { name: "a", value: "", unset: true, line: 8, endLine: 8 },
  ]);
  assert.equal(Object.hasOwn(doc.attributes, "a"), false);
  assert.equal(resolveAttributes("{PRODUCT}: {summary} {a} \\{product}", doc.attributes), "Paseo: one two three {a} {product}");
  assert.deepEqual(doc.attributeUsages.map(u => [u.name, u.line, u.column]), [["summary", 10, 5]]);
});

test("attribute replay starts from normalized external values, then overrides and unsets in order", () => {
  const external = { X: "old" };
  const doc = parseAsciiDoc("{x}\n\n:x: new\n\n{x}", external);
  external.X = "changed";
  assert.deepEqual(doc.externalAttributes, { x: "old" });
  assert.equal(doc.attributes.x, "new");
  assert.equal(replayAttributesToLine(doc, 1).x, "old");
  assert.equal(replayAttributesToLine(doc, 2, { X: "extra" }).x, "extra");
  assert.equal(replayAttributesToLine(doc, 3, { x: "extra" }).x, "new");
  assert.equal(replayAttributesToLine(doc, 5).x, "new");
  const unset = parseAsciiDoc(":!x:\n:x: again\n:x!:", { x: "old" });
  assert.equal(Object.hasOwn(replayAttributesToLine(unset, 1), "x"), false);
  assert.equal(replayAttributesToLine(unset, 2).x, "again");
  assert.equal(Object.hasOwn(replayAttributesToLine(unset, 3), "x"), false);
});

test("macro attributes share quoting and escape rules with AST metadata and block macros", () => {
  const raw = String.raw`"a=b",,'quoted, arg',alt="a,b",width=200,title="a \"quote\"",path=C:\docs,one\,two,John's,final`;
  const expected = { positional: ["a=b", "", "quoted, arg", "one,two", "John's", "final"],
    named: { alt: "a,b", width: "200", title: 'a "quote"', path: "C:\\docs" } };
  const [image] = parseAsciiDoc(`image::pic.png[${raw}]`).blocks;
  assert.deepEqual(image.positional, expected.positional);
  assert.deepEqual({ ...image.attributes }, expected.named);
  assert.deepEqual(parseMacroAttrList(raw), expected);
  assert.deepEqual(parseMacroAttrList(""), { positional: [], named: {} });
  assert.deepEqual(parseMacroAttrList('alt="the ""red, green"" key",200'), { positional: ["200"], named: { alt: 'the "red, green" key' } });
  const [block] = parseAsciiDoc(String.raw`[source#id.role%opt,ts,title='a \'quote\', b']` + "\n----\n----").blocks;
  assert.deepEqual([block.language, block.anchorId, block.roles, block.options, block.title], ["ts", "id", ["role"], ["opt"], "a 'quote', b"]);
});

test("inline opaque spans do not reserve IDs or index references and preserve real source columns", () => {
  const hidden = "[[ghost]] <<no>> xref:hidden[] {skip}";
  const line = ["`[[ghost]]`", "`" + hidden + "`", `+++${hidden}+++`, `$$${hidden}$$`, `pass:[${hidden}]`,
    "[[real]] xref:yes[] {keep}"].join(" ");
  const doc = parseAsciiDoc(line + "\n\n`[[_title]]`\n\n== Title");
  assert.deepEqual(doc.anchors.map(a => a.id), ["real", "_title"]);
  assert.equal(doc.anchors[0].column, line.indexOf("[[real]]") + 1);
  assert.deepEqual(doc.xrefs.map(x => [x.target, x.column]), [["yes", line.indexOf("xref:yes") + 1]]);
  assert.deepEqual(doc.attributeUsages.map(a => [a.name, a.column]), [["keep", line.indexOf("{keep}") + 1]]);
});

test("masking opaque content keeps the original labels on surrounding macros and references", () => {
  const doc = parseAsciiDoc("xref:real[`{code}`] <<other,$$raw$$>> [[id,+++text+++]]");
  assert.deepEqual(doc.xrefs.map(x => x.text), ["`{code}`", "$$raw$$"]);
  assert.equal(doc.macros[0].text, "`{code}`");
  assert.equal(doc.anchors[0].reftext, "+++text+++");
  assert.deepEqual(doc.attributeUsages, []);
});

test("nested verbatim fences suspend semantic indexing until their exact closing delimiter", () => {
  for (const container of ["====", "--", "****"]) {
    for (const [delimiter, kind] of [["----", "source"], ["-----", "listing"], ["....", "literal"], ["++++", "passthrough"], ["////", "comment"]]) {
      const doc = parseAsciiDoc([container, kind === "source" ? "[source,ts]" : "", delimiter, "[[nested]]", container,
        "xref:ghost[] <<no>> {skip}", delimiter, "[[real]] <<yes>> {keep}", container].join("\n"));
      assert.deepEqual(doc.anchors.map(a => a.id), ["real"]);
      assert.deepEqual(doc.xrefs.map(x => x.target), ["yes"]);
      assert.deepEqual(doc.attributeUsages.map(a => a.name), ["keep"]);
      assert.equal(doc.blocks[0].endLine, 9);
      assert.deepEqual(getOpaqueLineRanges(doc), [{ startLine: 3, endLine: 7, kind }]);
      for (let n = 1; n <= 9; n++) assert.equal(isLineOpaque(doc, n), n >= 3 && n <= 7);
    }
  }
});

test("opaque ranges include front matter, comments, literals and unfinished fenced blocks", () => {
  const doc = parseAsciiDoc("---\ntitle: private\n---\n// comment\n\n indented\n\n[source,ts]\n----\ncode");
  assert.deepEqual(getOpaqueLineRanges(doc), [
    { startLine: 1, endLine: 3, kind: "frontmatter" }, { startLine: 4, endLine: 4, kind: "comment" },
    { startLine: 6, endLine: 6, kind: "literal" }, { startLine: 9, endLine: 10, kind: "source" },
  ]);
  for (let n = 0; n <= 11; n++) assert.equal(isLineOpaque(doc, n), [1, 2, 3, 4, 6, 9, 10].includes(n));
  for (const n of [NaN, 2.5]) assert.equal(isLineOpaque(doc, n), false);
});

test("listing delimiters skip trimmed collisions, but not gaps or embedded runs", () => {
  assert.equal(selectListingDelimiter("----text\n-----"), "----");
  assert.equal(selectListingDelimiter(" ---- \r\n-----\n-------"), "------");
  assert.equal(selectListingDelimiter("....\n......\n----", "."), ".....");
});

test("preview, workspace and export contracts accept legacy inputs and retain optional fields", () => {
  const preview = { html: "", markdown: "", outline: [], diagnostics: [], attributes: {}, antoraContext: { isAntora: false, attributes: {} },
    includedFiles: [], configFiles: [], preprocessorWarnings: [], renderMs: 0 };
  const mapped = { ...preview, lineMap: [{ renderedLine: 1, sourceFile: "a.adoc", sourceLine: 2 }], hasExpandedIncludes: true };
  for (const data of [preview, mapped]) assert.deepEqual(asciidocRenderPreviewRpc.output.parse(data), data);
  for (const bad of [{ sourceLine: 0 }, { renderedLine: 1.5 }]) {
    assert.equal(asciidocRenderPreviewRpc.output.safeParse({ ...mapped, lineMap: [{ ...mapped.lineMap[0], ...bad }] }).success, false);
  }
  const index = { files: [], symbols: [], diagnostics: [], antoraComponents: [], playbooks: [], todos: [], indexedAt: "now" };
  for (const data of [index, { ...index, partialWarnings: ["unreadable"] }]) assert.deepEqual(asciidocIndexWorkspaceRpc.output.parse(data), data);
  const input = { filePath: "a.adoc", format: "html" };
  for (const data of [input, { ...input, previewOnly: true }]) assert.deepEqual(asciidocExportRpc.input.parse(data), data);
});

test("section IDs honor changing sectids, explicit IDs, duplicate titles and substitutions", () => {
  const doc = parseAsciiDoc([":sectids:", ":app: App", "== Hello, {app}!", "== Hello App", ":!sectids:",
    "== No ID", "[[manual,See here]]", "=== Explicit", ":sectids:", "[#_hello_app_3]", "== Reserved",
    "== Hello App", "== End [[finish]]"].join("\n"));
  assert.deepEqual(doc.sections.map(s => s.id), ["_hello_app", "_hello_app_2", undefined, "manual", "_hello_app_3", "_hello_app_4", "finish"]);
  assert.equal(doc.sections[3].reftext, "See here");
  assert.equal(doc.sections.at(-1)?.title, "End");
  assert.deepEqual(doc.anchors.filter(a => !a.generated).map(a => [a.id, a.line]), [["manual", 7], ["_hello_app_3", 10], ["finish", 13]]);
  assert.equal(generateSectionId("Über *the* API!", "sec-", "-"), "sec-über-the-api");
  assert.equal(parseAsciiDoc(":idprefix:\n:idseparator: -\n== Get Started").sections[0].id, "get-started");
});

test("block boundaries retain titles, styles, options, opaque bodies and line numbers", () => {
  const doc = parseAsciiDoc(`.Code
[source,ts]
----
== Not a heading
// TODO: not a comment
----
....
{unexpanded}
....
NOTE: Pay attention

[WARNING]
====
Stop
====
****
Aside
****
[quote,Ada]
____
Words
____
====
Example
====
--
Open
--
[%collapsible]
====
Details
====
[tabs]
====
One::
====
++++
<raw>
++++
////
FIXME later
////`);
  assert.deepEqual(doc.blocks.map(b => b.kind), ["source", "literal", "admonition", "admonition", "sidebar", "quote", "example", "open", "example", "example", "passthrough", "comment"]);
  const [code, literal, note, warning] = doc.blocks;
  assert.deepEqual([code.title, code.language, code.line, code.endLine, code.content], ["Code", "ts", 3, 6, "== Not a heading\n// TODO: not a comment"]);
  assert.equal(literal.content, "{unexpanded}");
  assert.deepEqual([note.style, note.content, warning.style], ["NOTE", "Pay attention", "WARNING"]);
  assert.deepEqual(doc.blocks[8].options, ["collapsible"]);
  assert.equal(doc.blocks[9].style, "tabs");
  assert.ok(doc.blocks.filter(b => b.delimiter).every(b => b.closed));
  assert.deepEqual(doc.todos.map(t => t.text), ["FIXME later"]);
  assert.deepEqual(doc.sections, []);
  assert.deepEqual(doc.attributeUsages, []);
});

test("front matter is not mistaken for document content", () => {
  for (const [fence, format] of [["---", "yaml"], ["+++", "toml"]]) {
    const doc = parseAsciiDoc(`${fence}\n== Not a section\n${fence}\n= Title`);
    assert.deepEqual(doc.frontMatter, { line: 1, endLine: 3, content: "== Not a section", format });
    assert.equal(doc.header?.line, 4);
    assert.deepEqual(doc.sections, []);
  }
});

test("lists preserve marker depth, checkbox state and description terms", () => {
  const { blocks } = parseAsciiDoc("* [x] done\n** [ ] child\n* plain\n\n. first\n.. second\n\nTerm:: Definition");
  assert.deepEqual(blocks.map(b => b.kind), ["ulist", "olist", "dlist"]);
  assert.deepEqual(blocks[0].items?.map(i => [i.text, i.checked, i.level]), [["done", true, 1], ["child", false, 2], ["plain", undefined, 1]]);
  assert.deepEqual(blocks[1].items?.map(i => i.marker), [".", ".."]);
  assert.deepEqual(blocks[2].items?.map(i => [i.term, i.text]), [["Term", "Definition"]]);
});

test("table model groups cells across lines and preserves header metadata", () => {
  const doc = parseAsciiDoc('[cols="1,2",options="header"]\n|===\n|Name |Value\n\n|a\n|b\n|===');
  const [table] = doc.tables;
  assert.equal(doc.blocks[0].table, table);
  assert.deepEqual([table.columnCount, table.cols, table.options, table.closed], [2, "1,2", ["header"], true]);
  assert.deepEqual(table.rows.map(row => row.cells.map(c => [c.text, c.line])), [[["Name", 3], ["Value", 3]], [["a", 5], ["b", 6]]]);
});

test("indexes block and inline macros, targets, include attributes, TODOs and anchors", () => {
  const doc = parseAsciiDoc(`// TODO: update
image::logo.svg[Logo]
include::part.adoc[tag=intro,opts=optional]

See [[here]] <<here,Here>> and xref:other.adoc#top[Other] and image:icon.svg[].`);
  assert.deepEqual(doc.macros.map(m => [m.name, m.block]), [["image", true], ["include", true], ["xref", false], ["image", false]]);
  assert.deepEqual(doc.xrefs.map(x => [x.syntax, x.target, x.text]), [["angle", "here", "Here"], ["macro", "other.adoc#top", "Other"]]);
  const [include] = doc.includes;
  assert.deepEqual([include.target, include.attributes.tag, include.options], ["part.adoc", "intro", ["optional"]]);
  assert.deepEqual(doc.anchors.map(a => [a.id, a.kind]), [["here", "inline"]]);
  assert.deepEqual(doc.todos.map(t => [t.line, t.column, t.text]), [[1, 4, "TODO: update"]]);
});

test("outline and breadcrumbs respect nesting and sibling boundaries", () => {
  const doc = parseAsciiDoc("= Book\n\n== Start\n=== API\n.Sample\n----\ncode\n----\ninclude::more.adoc[]\n== End\nimage::last.svg[]");
  const roots = buildOutline(doc);
  assert.deepEqual(roots.map(r => [r.title, r.line, r.endLine]), [["Start", 3, 9], ["End", 10, 11]]);
  assert.deepEqual(roots[0].children[0].children.map(n => n.kind), ["block", "include"]);
  assert.deepEqual(getBreadcrumbsAtLine(doc, 7).map(n => n.title), ["Start", "API", "Sample"]);
  assert.deepEqual(getBreadcrumbsAtLine(doc, 11).map(n => n.title), ["End", "last.svg"]);
  assert.deepEqual(getBreadcrumbsAtLine(doc, 12), []);
});

test("breadcrumbs reuse the supplied outline independently of the document", () => {
  const doc = parseAsciiDoc("== Start\n=== API\n.Sample\n----\ncode\n----\n== End");
  const outline = buildOutline(doc);
  const paths = doc.lines.map((_, i) => getBreadcrumbsAtLine(doc, i + 1));
  doc.sections.length = doc.blocks.length = 0;
  for (const [i, path] of paths.entries()) assert.deepEqual(getBreadcrumbsFromOutline(outline, i + 1), path);
});

test("Antora resource IDs distinguish version, component, module, family, path and fragment", () => {
  assert.deepEqual(parseAntoraResourceId("2.0@docs:api:partial$guide/setup.adoc#start"), {
    version: "2.0", component: "docs", module: "api", family: "partial", path: "guide/setup.adoc", fragment: "start",
  });
  assert.deepEqual(parseAntoraResourceId("docs::intro.adoc"), { component: "docs", module: "ROOT", path: "intro.adoc" });
  assert.deepEqual(parseAntoraResourceId("image$logo.png"), { family: "image", path: "logo.png" });
  for (const invalid of ["", "#only", "https://example.com", "bad$path", "mod:", "a:b:c:d", "/abs", "a b"]) {
    assert.equal(parseAntoraResourceId(invalid), null, invalid);
  }
});

test("empty or truncated buffers remain navigable and retain unfinished block bodies", () => {
  const empty = parseAsciiDoc("");
  assert.deepEqual(empty.blocks, []);
  assert.deepEqual(buildOutline(empty), []);
  const doc = parseAsciiDoc("== Work\n[source,js]\n----\nif (true) {\n[[unfinished");
  assert.deepEqual([doc.blocks[0].closed, doc.blocks[0].content, doc.blocks[0].endLine], [false, "if (true) {\n[[unfinished", 5]);
  assert.equal(doc.sections[0].endLine, 5);
  assert.equal(parseAsciiDoc("|===\n|one").tables[0].closed, false);
  assert.equal(parseAsciiDoc("---\nopen").frontMatter, undefined);
});
