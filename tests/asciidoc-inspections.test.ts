import assert from "node:assert/strict";
import test from "node:test";
import { parseAsciiDoc } from "../shared/asciidoc-ast.ts";
import {
  applyQuickFix, createSuppressFileQuickFix, createSuppressLineQuickFix,
  INSPECTION_CATALOG, runInspections, type InspectionContext,
} from "../shared/asciidoc-inspections.ts";

function inspect(source: string, context: InspectionContext = {}) {
  return runInspections(parseAsciiDoc(source), source, context);
}

type Rule = typeof INSPECTION_CATALOG[number]["id"];
// For fixable findings the negative example is also the exact expected edit.
const cases: Record<Rule, [bad: string, good: string, fixable: boolean, context?: InspectionContext]> = {
  AsciiDocHeadingStyle: ["## Heading", "== Heading", true],
  AsciiDocPageBreak: ["< < <", "<<<", true],
  AsciiDocHorizontalRule: ["---", "'''", true],
  AsciiDocAttributeContinuation: [":value: line +\ntwo", ":value: line \\\ntwo", true],
  AsciiDocListingStyle: ["```ts\nlet x = 0;\n```", "[source,ts]\n----\nlet x = 0;\n----", true],
  AsciiDocAnchorWithoutId: ["[[]]", "[[here]]", false],
  AsciiDocLinkResolve: ["<<missing>>", "<<found>>", false, { knownAnchors: ["found"] }],
  AsciiDocReferencePattern: ["[[bad id,Label]]", "[[bad_id,Label]]", true],
  AsciiDocDescriptionLength: [`:description: ${"a".repeat(156)}`, `:description: ${"a".repeat(155)}`, false],
  AsciiDocDescriptionExists: ["= Page", "= Page\n:description: Summary", false,
    { isAntora: true, enabledInspections: ["AsciiDocDescriptionExists"] }],
  AsciiDocXrefWithFileExtension: ["xref:guide/start#top[Read]", "xref:guide/start.adoc#top[Read]", true, { isAntora: true }],
  AsciiDocXrefWithNaturalCrossReference: ["== Setup Guide\n\n<<Setup Guide>>", "== Setup Guide\n\n<<_setup_guide>>", true],
  AsciiDocXrefToPageAlias: ["xref:old.adoc#id[Text]", "xref:new.adoc#id[Text]", true,
    { pageAliases: { "old.adoc": "new.adoc" } }],
  AsciiDocInterDocumentShorthandXref: ["<<other.adoc#sect,See>>", "xref:other.adoc#sect[See]", true],
  AsciiDocBlockMacroShouldBeInlineMacro: ["Try kbd::[Ctrl+C]", "Try kbd:[Ctrl+C]", true],
  AsciiDocInlineMacroShouldBeBlockOrPreprocessorMacro: ["include:part.adoc[]", "include::part.adoc[]", true],
  AsciiDocAttributeShouldBeDefined: ["Use {product}", ":product: App\n\nUse {product}", false],
  AsciiDocObsoletePassthrough: ["Use $$raw$$ here", "Use +++raw+++ here", true],
  AsciiDocUnresolvedAntoraModule: ["xref:docs:missing:intro.adoc[]", "xref:docs:api:intro.adoc[]", false,
    { antoraComponents: [{ name: "docs", modules: ["api"] }] }],
};

test("inspection fixtures cover all 19 unique catalog entries", () => {
  assert.equal(INSPECTION_CATALOG.length, 19);
  assert.deepEqual(INSPECTION_CATALOG.map(rule => rule.id).sort(), Object.keys(cases).sort());
});

for (const { id, defaultSeverity } of INSPECTION_CATALOG) {
  test(`${id}: reports only the invalid form and respects disablement`, () => {
    const [bad, good, fixable, context] = cases[id];
    const findings = inspect(bad, context);
    assert.deepEqual(findings.map(d => d.ruleId), [id]);
    const [finding] = findings;
    assert.equal(finding.severity, defaultSeverity);
    assert.deepEqual(inspect(good, context), []);
    assert.deepEqual(inspect(bad, { ...context, disabledInspections: [id] }), []);
    if (fixable) {
      const [fix] = finding.quickFixes;
      assert.ok(fix);
      const edited = applyQuickFix(bad, fix);
      assert.equal(edited, good);
      assert.deepEqual(inspect(edited, context), []);
    }
  });
}

test("xref fixes use original UTF-16 slices, never opaque inline placeholders", () => {
  const cases = [
    ["<<page.adoc,`label` +++raw+++>>", "xref:page.adoc[`label` +++raw+++]", "AsciiDocInterDocumentShorthandXref"],
    ["xref:guide/page#`id`[pass:[label]]", "xref:guide/page.adoc#`id`[pass:[label]]", "AsciiDocXrefWithFileExtension"],
    ["<<See `This`,`label`>>", "<<_see_this,`label`>>", "AsciiDocXrefWithNaturalCrossReference"],
    ["xref:old.adoc#`id`[`title`]", "xref:new.adoc#`id`[`title`]", "AsciiDocXrefToPageAlias"],
  ];
  for (const [bad, good, id] of cases) {
    const prefix = "== See `This`\n\n🙂 `skip` ";
    const finding = inspect(prefix + bad, { isAntora: true, pageAliases: { "old.adoc": "new.adoc" } }).find(d => d.ruleId === id);
    const fix = finding?.quickFixes[0];
    assert.ok(fix, id);
    assert.doesNotMatch(fix.replacement, /\uFFFC/);
    assert.equal(applyQuickFix(prefix + bad, fix), prefix + good);
  }
});

test("listing repairs choose an unused delimiter without consuming later prose", () => {
  const body = "----\n# opaque\n-----  ";
  for (const [open, close] of [["```js", "```"], ["[source,js]\n--", "--"]]) {
    const source = `${open}\n${body}\n${close}\n\n# real`;
    const diagnostics = inspect(source);
    assert.deepEqual(diagnostics.map(d => d.ruleId), ["AsciiDocListingStyle", "AsciiDocHeadingStyle"]);
    const edited = applyQuickFix(source, diagnostics[0].quickFixes[0]);
    assert.equal(edited, `[source,js]\n------\n${body}\n------\n\n# real`);
    assert.equal(parseAsciiDoc(edited).blocks[0].content, body);
  }
});

test("inspections replay definitions, unsets and file references at the line of use", () => {
  const source = "{x} {ext} {custom}\n:x: 1\n{X}\n:!x:\n{x}\n:root: a\ninclude::{root}/part.adoc[]\n:root: b\ninclude::{root}/part.adoc[]\n:!ext:\n{ext}\n```\n# skip\n```";
  const doc = parseAsciiDoc(source, { EXT: "old" });
  const findings = runInspections(doc, source, { customAttributes: { CUSTOM: "yes" }, workspaceFiles: ["a/part.adoc"] });
  assert.deepEqual(findings.map(d => [d.ruleId, d.line]), [
    ["AsciiDocAttributeShouldBeDefined", 1], ["AsciiDocAttributeShouldBeDefined", 5], ["AsciiDocLinkResolve", 9],
    ["AsciiDocAttributeShouldBeDefined", 11], ["AsciiDocListingStyle", 12],
  ]);
});

test("whole-file suppression follows YAML or TOML front matter, even for legacy callers", () => {
  const id = "AsciiDocHeadingStyle";
  for (const fence of ["---", "+++"]) {
    const front = `${fence}\r\ntitle: Example\r\n${fence}`;
    const source = front + "\r\n# Heading";
    for (const fix of [createSuppressFileQuickFix(id, source), createSuppressFileQuickFix(id)]) {
      const result = applyQuickFix(source, fix);
      assert.equal(result, `${front}\r\n// suppress inspection "${id}" for whole file\r\n# Heading`);
      assert.deepEqual(inspect(result), []);
    }
    assert.equal(applyQuickFix(front, createSuppressFileQuickFix(id, front)), `${front}\r\n// suppress inspection "${id}" for whole file\r\n`);
  }
});

test("inspections honor nested opaque ranges even with named style metadata", () => {
  const source = '====\n[style=literal]\n--\n# hidden\n{missing}\n// suppress inspection "AsciiDocHeadingStyle" for whole file\n--\n====\n# real';
  assert.deepEqual(inspect(source).map(d => [d.ruleId, d.line]), [["AsciiDocHeadingStyle", 9]]);
});

test("a suppression applies only to the immediately following line and specified rules", () => {
  const source = '// suppress inspection "AsciiDocHeadingStyle", "AsciiDocObsoletePassthrough"\n# $$x$$ {missing}\n# other';
  assert.deepEqual(inspect(source).map(d => [d.ruleId, d.line]), [
    ["AsciiDocAttributeShouldBeDefined", 2], ["AsciiDocHeadingStyle", 3],
  ]);
  assert.deepEqual(inspect(source, { includeSuppressed: true }).filter(d => d.suppressed).map(d => d.ruleId),
    ["AsciiDocHeadingStyle", "AsciiDocObsoletePassthrough"]);
});

test("line and file suppression fixes preserve CRLF and differ in scope", () => {
  const source = "# One\r\n# Two";
  const id = "AsciiDocHeadingStyle";
  const line = applyQuickFix(source, createSuppressLineQuickFix(id, 2));
  assert.equal(line, `# One\r\n// suppress inspection "${id}"\r\n# Two`);
  assert.deepEqual(inspect(line).map(d => d.line), [1]);
  const all = applyQuickFix(source, createSuppressFileQuickFix(id));
  assert.equal(all, `// suppress inspection "${id}" for whole file\r\n${source}`);
  assert.deepEqual(inspect(all), []);
  assert.throws(() => applyQuickFix(source, createSuppressLineQuickFix(id, 3)), RangeError);
});

test("source listings neither generate findings nor suppress findings outside them", () => {
  const source = '[source,sh]\n----\n# comment\n---\n{missing}\n// suppress inspection "AsciiDocHeadingStyle" for whole file\n----\n\n# Real';
  assert.deepEqual(inspect(source).map(d => [d.ruleId, d.line]), [["AsciiDocHeadingStyle", 9]]);
});

test("optional include options suppress only missing optional resources", () => {
  const source = ["opts=optional", "options=optional", 'opts="lines,optional"', 'options="optional,foo"',
    "opts=nonoptional", "tag=optional", ""].map(opts => `include::missing.adoc[${opts}]`).join("\n");
  assert.deepEqual(inspect(source, { workspaceFiles: [] }).map(d => [d.ruleId, d.line]),
    [5, 6, 7].map(line => ["AsciiDocLinkResolve", line]));
});

test("inactive lines do not report undefined attributes or unresolved references", () => {
  const line = "{missing} xref:missing.adoc[] <<unknown>>";
  const findings = inspect(`${line}\n${line}`, { inactiveLines: new Set([1]), workspaceFiles: [], knownAnchors: [] });
  assert.deepEqual(findings.map(d => [d.ruleId, d.line]), [
    ["AsciiDocAttributeShouldBeDefined", 2], ["AsciiDocLinkResolve", 2], ["AsciiDocLinkResolve", 2],
  ]);
});

test("cross-file fragments require a known ID only for files with an anchor index", () => {
  const source = ["../guide.adoc#intro", "../guide.adoc#absent", "empty.adoc#intro", "unknown.adoc#intro", "missing.adoc#intro"]
    .map(target => `xref:${target}[]`).join("\n");
  const context = { filePath: "docs/sub/start.adoc", workspaceFiles: ["docs/guide.adoc", "empty.adoc", "unknown.adoc"] };
  assert.deepEqual(inspect(source, context).map(d => d.line), [5]);
  for (const fileAnchors of [
    new Map([["docs/guide.adoc", new Set(["intro"])], ["empty.adoc", new Set<string>()]]),
    { "../guide.adoc": ["intro"], "empty.adoc": [] },
  ]) {
    assert.deepEqual(inspect(source, { ...context, fileAnchors }).map(d => [d.ruleId, d.line]),
      [2, 3, 5].map(line => ["AsciiDocLinkResolve", line]));
  }
});

test("workspace context resolves relative paths, config attributes and local anchors", () => {
  const context = { filePath: "docs/start.adoc", workspaceFiles: ["shared/part.adoc"],
    configAttributes: { root: "../shared" }, knownAnchors: [] };
  const source = "[[here]]\n== Here\n\n<<here>>\n\ninclude::{root}/part.adoc[]";
  assert.deepEqual(inspect(source, context), []);
  assert.deepEqual(inspect(source, { ...context, workspaceFiles: [] }).map(d => [d.ruleId, d.filePath]),
    [["AsciiDocLinkResolve", "docs/start.adoc"]]);
  assert.deepEqual(inspect("= Page", { isAntora: true }), []);
});

test("inactive attribute declarations and unsets do not affect inspection state", () => {
  const source = [
    ":x: keep",
    "ifdef::disabled[]",
    ":!x:",
    ":y: hidden",
    "endif::[]",
    "{x} and {y}",
  ].join("\n");
  const issues = inspect(source, { inactiveLines: new Set([3, 4]) });
  assert.deepEqual(issues.map(d => [d.ruleId, d.line, d.message]), [
    ["AsciiDocAttributeShouldBeDefined", 6, "Undefined attribute 'y'."],
  ]);
});
