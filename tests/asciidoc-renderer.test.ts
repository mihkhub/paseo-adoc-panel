import assert from "node:assert/strict";
import test from "node:test";
import { parseAsciiDoc } from "../shared/asciidoc-ast.ts";
import { runInspections } from "../shared/asciidoc-inspections.ts";
import {
  convertMarkdownToAsciiDoc, renderAsciiDocHtml, renderAsciiDocToMarkdown, type HtmlRenderOptions,
} from "../shared/asciidoc-renderer.ts";

function html(source: string, options: HtmlRenderOptions = {}) {
  return renderAsciiDocHtml(parseAsciiDoc(source), options);
}

test("HTML5 source lines, section IDs, TOC and local xrefs agree", () => {
  const output = html("= Title\n:toc:\n\n== Hello\n=== Sub\n\n<<_hello,Back>>");
  assert.match(output, /^<!DOCTYPE html>/);
  assert.match(output, /<h1 data-source-line="1">Title<\/h1>/);
  assert.match(output, /<nav id="toc"[^>]*>.*href="#_hello".*href="#_sub".*<\/nav>/);
  assert.match(output, /<h2 data-source-line="4" id="_hello">Hello/);
  assert.match(output, /<h3 data-source-line="5" id="_sub">Sub/);
  assert.match(output, /<a href="#_hello"[^>]*>Back<\/a>/);
  assert.doesNotMatch(html("= No TOC\n\n== Section"), /<nav id="toc"/);
});

test("both renderers apply attribute reassignments and unsets in source order", () => {
  const doc = parseAsciiDoc(":x: old\n\n{x}\n\n:x: new\n\n{x}\n\n:!x:\n\n{x}");
  assert.equal(renderAsciiDocToMarkdown(doc), "old\n\nnew\n\n{x}");
  assert.match(renderAsciiDocHtml(doc), /<p data-source-line="3">old<\/p>\n<p data-source-line="7">new<\/p>\n<p data-source-line="11">\{x\}<\/p>/);
  assert.equal(Object.hasOwn(doc.attributes, "x"), false);
});

test("overridden external attributes remain visible before the first declaration", () => {
  const doc = parseAsciiDoc("{x}\n\n:x: new\n\n{x}", { X: "initial" });
  assert.equal(renderAsciiDocToMarkdown(doc), "initial\n\nnew");
  assert.match(renderAsciiDocHtml(doc), /<p data-source-line="1">initial<\/p>\n<p data-source-line="5">new<\/p>/);
});

test("header, TOC, nested blocks and images see attributes at their own positions", () => {
  const doc = parseAsciiDoc("= {product} {x}\n:x: old\n:toc:\n:imagesdir: a\n\n== {x}\n\n====\n{x}\n====\n\nimage::pic.png[]\n\n:x: new\n:imagesdir: b\n\n== {x}\n\nimage::pic.png[]", { product: "Guide" });
  const output = renderAsciiDocHtml(doc);
  assert.match(output, /<title>Guide old<\/title>/);
  assert.match(output, /<nav [^>]*>.*href="#_old"[^>]*>old<.*href="#_new"[^>]*>new<.*<\/nav>/);
  assert.equal(renderAsciiDocToMarkdown(doc), "# Guide old\n\n## old\n\nold\n\n![](a/pic.png)\n\n## new\n\n![](b/pic.png)");
});

test("named and quoted image attributes agree across inline and block renderers", () => {
  const doc = parseAsciiDoc('See image:x.png[alt=Cat,width=200] image:y.png["A, B",50%]\n\nimage::z.png[width=90,alt="A, B"]');
  const output = renderAsciiDocHtml(doc);
  assert.match(output, /src="x.png" alt="Cat" width="200"/);
  assert.match(output, /src="y.png" alt="A, B" width="50%"/);
  assert.match(output, /src="z.png" alt="A, B" width="90"/);
  assert.equal(renderAsciiDocToMarkdown(doc), "See ![Cat](x.png) ![A, B](y.png)\n\n![A, B](z.png)");
});

test("Markdown image alt text containing commas or escaped brackets round-trips as one field", () => {
  const input = 'See ![a,b](x.png) and ![a\\]b](y.png)\n\n![a,"b"](z.png)';
  const { asciidoc } = convertMarkdownToAsciiDoc(input);
  assert.ok(asciidoc.startsWith('See image:x.png["a,b"] and image:y.png["a\\]b"]'));
  assert.equal(renderAsciiDocToMarkdown(parseAsciiDoc(asciidoc)), input);
});

test("Markdown listings select the shortest free AsciiDoc fence", () => {
  const { asciidoc } = convertMarkdownToAsciiDoc("```ts\n------\n----\n```");
  assert.equal(asciidoc, "[source,ts]\n-----\n------\n----\n-----");
});

test("line maps remap headings, nested blocks and table cells, escaping included paths", () => {
  const output = html("== Title\n\n====\nNested\n====\n\n|===\n|Cell\n|===\n\nEnd", { lineMap: [
    { renderedLine: 4, sourceLine: 3, sourceFile: 'sub/"a&b.adoc' },
    { renderedLine: 1, sourceLine: 20, sourceFile: "root.adoc" },
    { renderedLine: 8, sourceLine: 9, sourceFile: "table.adoc" },
  ] });
  assert.match(output, /<h2 data-source-line="20"/);
  assert.match(output, /<p data-source-line="3" data-source-file="sub\/&quot;a&amp;b.adoc">Nested/);
  assert.match(output, /<td data-source-line="9" data-source-file="table.adoc"/);
  assert.match(output, /<p data-source-line="11">End/);
});

test("repeated TOCs emit one navigation tree including nested directives", () => {
  const sections = Array.from({ length: 200 }, (_, i) => `== Part ${i}`).join("\n");
  const output = html(":toc:\n" + "toc::[]\n".repeat(200) + "====\ntoc::[]\n====\n" + sections);
  assert.equal(output.match(/<nav id="toc"/g)?.length, 1);
  assert.equal(output.match(/href="#_part_199"/g)?.length, 2);
  assert.ok(output.length < 100_000);
});

test("2,000 implicit xrefs share a bounded label budget; explicit labels survive", () => {
  for (const size of [200, 1024]) {
    const label = "L".repeat(size);
    const doc = parseAsciiDoc(`[[here,${label}]]\nTarget\n\n${"<<here>> ".repeat(2000)}<<here,Explicit>>`);
    for (const result of [renderAsciiDocHtml(doc), renderAsciiDocToMarkdown(doc)]) {
      assert.ok(result.length <= 512_000);
      assert.ok((result.match(/L{2,}/g) ?? []).join("").length <= 64_000);
      assert.ok(!result.includes("L".repeat(257)));
      assert.ok(result.includes("#here"));
      assert.ok(result.includes("Explicit"));
    }
  }
});

test("aggregate output is capped with a clean truncation notice and a complete HTML frame", () => {
  for (const source of ["A".repeat(520_000), ("B".repeat(2048) + "\n\n").repeat(300)]) {
    const doc = parseAsciiDoc(source);
    for (const result of [renderAsciiDocHtml(doc), renderAsciiDocToMarkdown(doc)]) {
      assert.ok(result.length <= 512_000);
      assert.match(result, /truncated/i);
    }
    assert.ok(renderAsciiDocHtml(doc).endsWith("</body></html>"));
  }
});

test("preview sends unknown bare xrefs to the host, but scrolls local IDs and fragments", () => {
  const output = html("xref:other[] xref:local[] xref:_intro[] xref:#explicit[]\n\n== Intro\n\n[[local]]\nHere");
  assert.match(output, /href="xref:other" data-link-kind="xref" data-xref-target="other"/);
  assert.doesNotMatch(output, /href="#other"/);
  for (const id of ["local", "_intro", "explicit"]) assert.ok(output.includes(`href="#${id}" data-link-kind="anchor"`));
  assert.match(output, /const href = a\.dataset\.xrefTarget/);
  assert.match(output, /const kind = a\.dataset\.linkKind/);
  assert.doesNotMatch(html("xref:javascript:bad[unsafe]"), /href="xref:javascript:/);
});

test("inline formatting distinguishes word boundaries, escapes and unconstrained markup", () => {
  const output = html("*bold* _italic_ `code` #mark# [.line-through]#old#\npre**bold**post a__b__c a*b*c \\*plain\\*");
  assert.match(output, /<strong>bold<\/strong> <em>italic<\/em> <code>code<\/code> <mark>mark<\/mark>/);
  assert.match(output, /<span class="line-through">old<\/span>/);
  assert.match(output, /pre<strong>bold<\/strong>post a<em>b<\/em>c a\*b\*c \*plain\*/);
});

test("keyboard, button, menu, stem and footnote macros have distinct semantics", () => {
  const output = html("kbd:[Ctrl+C] btn:[OK] menu:File[Open > Doc] stem:[x+y] footnote:[A note]");
  assert.match(output, /<kbd[^>]*>Ctrl\+C<\/kbd>/);
  assert.match(output, /class="btn">OK</);
  assert.match(output, /class="menu">File › Open › Doc</);
  assert.match(output, /class="math">x\+y</);
  assert.match(output, /href="#fn-1">1<\/a>/);
  assert.match(output, /<li id="fn-1"[^>]*>A note<\/li>/);
});

test("both forms of admonition preserve inline content and style", () => {
  const output = html("TIP: Try *this*\n\n[CAUTION]\n====\nDo not proceed\n====");
  assert.match(output, /<aside class="admonition TIP"[^>]*>.*Try <strong>this<\/strong>/);
  assert.match(output, /<aside class="admonition CAUTION"[^>]*>.*Do not proceed/);
});

test("source syntax highlighting preserves text and only offers Run for enabled supported code", () => {
  const source = "[source,js]\n----\nconst x = 42;\n----";
  const output = html(source);
  assert.match(output, /<code class="language-js"><span class="tok-keyword">const<\/span> x = <span class="tok-number">42<\/span>;/);
  assert.match(output, /data-action="copy">Copy<\/button>/);
  assert.doesNotMatch(output, /data-action="run"/);
  assert.match(html(source, { enableCodeExecution: true }), /data-action="run">Run<\/button>/);
  assert.doesNotMatch(html(source.replace(",js", ",unknown"), { enableCodeExecution: true }), /data-action="run"/);
});

test("tabs have selectable controls with one visible panel and collapsibles use a summary", () => {
  const output = html(`[tabs]
====
One::
+
--
first
--
Two::
+
--
second
--
====

.About
[%collapsible]
====
More
====`);
  assert.match(output, /role="tablist"/);
  assert.match(output, /role="tab" data-tab="0" aria-selected="true">One</);
  assert.match(output, /role="tab" data-tab="1" aria-selected="false">Two</);
  assert.match(output, /role="tabpanel" data-panel="0" data-source-line="3">.*first/);
  assert.match(output, /role="tabpanel" data-panel="1"[^>]* hidden>.*second/);
  assert.match(output, /<details[^>]*><summary>About<\/summary>.*More/);
});

test("tables render a semantic header and inline formatting in body cells", () => {
  const output = html('[cols="1,1",options="header"]\n|===\n|A |B\n|1 |*two*\n|===');
  assert.match(output, /<table data-source-line="2">.*<thead>.*<th [^>]*>A<\/th>.*<th [^>]*>B<\/th>/);
  assert.match(output, /<tbody>.*<td [^>]*>1<\/td>.*<td [^>]*><strong>two<\/strong><\/td>/);
});

test("theme selection overrides host mode and validates colors and zoom bounds", () => {
  assert.match(html("", { themeMode: "dark", previewTheme: "auto" }), /color-scheme:dark/);
  assert.match(html("", { themeMode: "dark", previewTheme: "light" }), /color-scheme:light/);
  assert.match(html("", { previewTheme: "antora" }), /--accent:#1565c0/);
  const output = html("", { zoomPercent: 1000, themeColors: { background: "#abcdef", accent: "</style><script>bad()</script>" } });
  assert.match(output, /font-size:200%/);
  assert.match(output, /--bg:#abcdef/);
  assert.doesNotMatch(output, /bad\(\)/);
});

test("untrusted source cannot introduce executable HTML, handlers or scripts", () => {
  const raw = '<script>alert(1)</script><img src=x onerror="alert(2)">';
  const source = `${raw}\n\n+++${raw}+++\n\n++++\n${raw}<b onclick="alert(3)">safe</b>\n++++`;
  const output = html(source, { standalone: true });
  assert.match(output, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(output, /<b>safe<\/b>/);
  assert.doesNotMatch(output, /<script\b|<img\b|<[^>]+\son\w+\s*=/i);
  // The preview has a trusted host bridge, identical regardless of user content.
  assert.deepEqual(html(source).match(/<script\b[^>]*>.*?<\/script>/gis), html("").match(/<script\b[^>]*>.*?<\/script>/gis));
});

test("non-web schemes are inert while safe links and images remain usable", () => {
  const output = html("link:javascript:alert(1)[bad] link:JaVaScRiPt:alert(2)[other] https://example.org[good]\n\nimage::javascript:alert(3)[bad]\n\nimage::ok.png[ok]", { standalone: true });
  assert.doesNotMatch(output, /(?:href|src)=["']?\s*javascript:/i);
  assert.match(output, /href="https:\/\/example.org"[^>]*>good</);
  assert.match(output, /src="ok.png"/);
});

const asciidoc = `= Book

== Setup

*bold* _italic_ [.line-through]#old# https://example.org[Site]

image::pic.png[Logo]

* a
* b

. first
. next

[WARNING]
====
Stop
====

[source,ts]
----
let x = 1;
----

[cols="1,1",options="header"]
|===
|A |B
|1 |2
|===`;
const markdown = `# Book

## Setup

**bold** *italic* ~~old~~ [Site](https://example.org)

![Logo](pic.png)

- a
- b

1. first
1. next

> [!WARNING]
> Stop

\`\`\`ts
let x = 1;
\`\`\`

| A | B |
| --- | --- |
| 1 | 2 |`;

test("Markdown to AsciiDoc converts headings, emphasis, links, lists, alerts, code and tables", () => {
  assert.deepEqual(convertMarkdownToAsciiDoc(markdown), { asciidoc, warnings: [] });
});

test("only standalone Markdown images become block macros", () => {
  const input = "See ![Icon](i.png) here.\n\n  ![Logo](l.png)  \n\n![Left](a.png) ![Right](b.png)\n\n- ![One](one.png)";
  assert.equal(convertMarkdownToAsciiDoc(input).asciidoc,
    "See image:i.png[Icon] here.\n\nimage::l.png[Logo]\n\nimage:a.png[Left] image:b.png[Right]\n\n* image:one.png[One]");
});

test("converted forward and backward heading links resolve without changing unreferenced headings or code", () => {
  const input = "[Intro](#intro)\n\n## Intro\n\n## More Info!\n\n[Details](#more-info)\n\n## Other\n\n`[Other](#other)`\n\n## Intro\n\n[Again](#intro-1)";
  const { asciidoc } = convertMarkdownToAsciiDoc(input);
  assert.match(asciidoc, /\[#intro\]\n== Intro/);
  assert.match(asciidoc, /\[#more-info\]\n== More Info!/);
  assert.doesNotMatch(asciidoc, /\[#other\]/);
  const doc = parseAsciiDoc(asciidoc);
  assert.deepEqual(doc.xrefs.map(ref => ref.target), ["intro", "more-info", "intro-1"]);
  assert.deepEqual(runInspections(doc, asciidoc, { knownAnchors: [] }), []);
});

test("AsciiDoc to Markdown converts the same structures, labeling quoted admonitions", () => {
  assert.equal(renderAsciiDocToMarkdown(parseAsciiDoc(asciidoc)), markdown.replace("[!WARNING]\n> Stop", "**WARNING:** Stop"));
});

test("Markdown repair reports unterminated fences without interpreting their body", () => {
  const result = convertMarkdownToAsciiDoc("```js\n----\n**not bold**");
  assert.match(result.warnings[0], /Unclosed code fence at line 1/);
  assert.equal(result.asciidoc, "[source,js]\n-----\n----\n**not bold**\n-----");
  assert.equal(parseAsciiDoc(result.asciidoc).blocks[0].closed, true);
});

test("standalone HTML export does not truncate large documents", () => {
  const body = Array.from({ length: 600 }, (_, i) => `Paragraph ${i}: ${"x".repeat(900)}`).join("\n\n");
  const source = `= Large Export\n\n${body}\n\nFINAL_EXPORT_MARKER`;
  const html = renderAsciiDocHtml(parseAsciiDoc(source), { standalone: true });
  assert.doesNotMatch(html, /Output truncated\./);
  assert.match(html, /FINAL_EXPORT_MARKER/);
});
