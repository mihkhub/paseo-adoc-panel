import assert from "node:assert/strict";
import test from "node:test";
import {
  buildOutline, generateSectionId, getBreadcrumbsAtLine, parseAntoraResourceId,
  parseAsciiDoc, resolveAttributes,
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
