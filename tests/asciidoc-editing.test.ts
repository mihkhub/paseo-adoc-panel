import assert from "node:assert/strict";
import test from "node:test";
import { parseAsciiDoc } from "../shared/asciidoc-ast.ts";
import {
  addBlockIdToSection, admonitionToBlock, applySmartEnter, convertMacroAttributes,
  createAsciiDocTable, createLink, editAsciiDocTable, formatAsciiDocDocument,
  getCompletions, parseClipboardTable, toggleInlineFormat, toggleTitle, type TableEditOp,
} from "../shared/asciidoc-editing.ts";

for (const [kind, mark, role] of [
  ["bold", "*", ""], ["italic", "_", ""], ["mono", "`", ""], ["highlight", "#", ""],
  ["strikethrough", "#", "[.line-through]"],
] as const) {
  test(`${kind} toggles on and off while retaining the selected text`, () => {
    for (const [left, right, delimiter] of [["a ", " b", mark], ["a", "b", mark + mark]]) {
      const text = `${left}word${right}`;
      const start = left.length;
      const result = toggleInlineFormat(text, start, start + 4, kind);
      assert.equal(result.text, `${left}${role}${delimiter}word${delimiter}${right}`);
      assert.equal(result.text.slice(result.selectionStart, result.selectionEnd), "word");
      assert.deepEqual(toggleInlineFormat(result.text, result.selectionStart, result.selectionEnd, kind), {
        text, selectionStart: start, selectionEnd: start + 4,
      });
    }
  });
}

test("collapsed cursors target Unicode words and reversed selections unwrap delimiters", () => {
  assert.equal(toggleInlineFormat("🙂 café!", 5, 5, "bold").text, "🙂 *café*!");
  assert.equal(toggleInlineFormat("*bold*", 6, 0, "bold").text, "bold");
  assert.deepEqual(toggleInlineFormat("", 0, 0, "mono"), { text: "``", selectionStart: 1, selectionEnd: 1 });
});

test("inline toggles keep surrounding whitespace outside the markers and selection", () => {
  const result = toggleInlineFormat(" bold ", 0, 6, "bold");
  assert.deepEqual(result, { text: " *bold* ", selectionStart: 2, selectionEnd: 6 });
  assert.equal(toggleInlineFormat(" *bold* ", 8, 0, "bold").text, " bold ");
  assert.equal(toggleInlineFormat("\tword\r\n", 0, 7, "italic").text, "\t_word_\r\n");
  assert.equal(toggleInlineFormat("  ", 0, 2, "bold").text, "  ");
});

test("title cycling updates just the current line and moves the caret with it", () => {
  let text = "before\r\nTitle\r\nafter";
  for (const prefix of ["= ", "== ", "=== ", ""]) {
    const result = toggleTitle(text, text.indexOf("Title") + 2);
    assert.equal(result.text, `before\r\n${prefix}Title\r\nafter`);
    assert.equal(result.selectionStart, result.text.indexOf("Title") + 2);
    text = result.text;
  }
});

test("createLink distinguishes a URL from a label and escapes relative paths and brackets", () => {
  const result = createLink("read it", 0, 4, "https://example.org");
  assert.equal(result.text, "https://example.org[read] it");
  assert.equal(result.text.slice(result.selectionStart, result.selectionEnd), "read");
  assert.equal(createLink("https://example.org", 0, 19, "").text, "https://example.org[]");
  assert.equal(createLink("", 0, 0, "some file.pdf", "v[2]").text, "link:some%20file.pdf[v[2\\]]");
});

test("Smart Enter completes source blocks and macros with the caret inside", () => {
  for (const [input, expected] of [
    ["[source,ts", "[source,ts]\n----\n|\n----"],
    ["= Doc\r\n\r\n[source,js]", "= Doc\r\n\r\n[source,js]\r\n----\r\n|\r\n----"],
    ["include::foo.adoc", "include::foo.adoc[|]"], ["See xref:doc.adoc", "See xref:doc.adoc[|]"],
  ]) {
    const result = applySmartEnter(input, input.length);
    assert.deepEqual(result, { text: expected.replace("|", ""), selectionStart: expected.indexOf("|"), selectionEnd: expected.indexOf("|") });
  }
  assert.equal(applySmartEnter("include::foo.adoc[]", 19), null);
  assert.equal(applySmartEnter("ordinary", 4), null);
});

test("Smart Enter continues nested, numbered and task lists, and terminates empty items", () => {
  for (const [line, next] of [["** nested", "** "], ["2. item", "3. "], ["* [x] done", "* [ ] "]]) {
    assert.equal(applySmartEnter(line, line.length)?.text, `${line}\n${next}`);
  }
  assert.equal(applySmartEnter("* ", 2)?.text, "");
  assert.equal(applySmartEnter("....", 4), null);
});

test("Smart Enter leaves list and directive text alone in opaque blocks", () => {
  for (const fence of ["----", "....", "++++", "////", "[source,ts]\r\n--"]) {
    for (const fragment of ["* item", "[source,ts]", "include::part.adoc", "See xref:page"]) {
      const prefix = `====\r\n${fence}\r\n${fragment}`;
      assert.equal(applySmartEnter(prefix + "\r\n" + fence.split("\r\n").at(-1) + "\r\n====", prefix.length), null);
    }
  }
});

test("sentence splitting never turns a trailing fragment into a structural line", () => {
  for (const tail of ["// path", "* Second.", "- bullet", ". ordered", "= Title", "|cell", ":x: 1", "[source]", "'''", "<<<",
    "----", "....", "====", "****", "____", "++++", "2. item", "** nested", "NOTE: warning", "include::x[]"]) {
    const line = `See one. ${tail}`;
    assert.equal(formatAsciiDocDocument(line), line + "\n");
  }
  assert.equal(formatAsciiDocDocument("First. Second. // path"), "First.\nSecond. // path\n");
});

test("formatter splits sentences but preserves abbreviations, versions, inline code and source bodies", () => {
  const code = "[source,ts]\n----\n  // One. Two.  \nconst x = 'a. b';\n----";
  const input = `= Book\n\nUse e.g. v1.2 today. Read \`a. b\` now! Done?  \n${code}`;
  const result = formatAsciiDocDocument(input, { oneSentencePerLine: true });
  assert.equal(result, `= Book\n\nUse e.g. v1.2 today.\nRead \`a. b\` now!\nDone?\n\n${code}\n`);
  assert.equal(formatAsciiDocDocument(result), result);
  assert.equal(formatAsciiDocDocument("One. Two.", { oneSentencePerLine: false, insertFinalNewline: false }), "One. Two.");
});

test("zero section spacing keeps prose out of document header metadata", () => {
  assert.equal(formatAsciiDocDocument("= Guide\n\n+\n", { blankLinesAfterHeader: 0 }), "= Guide\n\n+\n");
  for (const header of ["= Guide", "= Guide\nA. Writer <a@example.org>\nv1, 2026-01-01\n:lang: en"]) {
    const source = `${header}\n\nFirst line\n\n== Details\n\nSecond line\n`;
    const formatted = formatAsciiDocDocument(source, { blankLinesAfterHeader: 0 });
    assert.equal(formatted, `${header}\n\nFirst line\n\n== Details\nSecond line\n`);
    assert.deepEqual(parseAsciiDoc(formatted).header, parseAsciiDoc(source).header);
  }
});

test("formatter aligns adjacent value attributes only, preserving CRLF", () => {
  const formatted = formatAsciiDocDocument(":a: 1\r\n:long: 2\r\n:!old:\r\n:x: 3", { alignAttributes: true });
  assert.equal(formatted, ":a:    1\r\n:long: 2\r\n:!old:\r\n:x: 3\r\n");
});

function cells(text: string) {
  return parseAsciiDoc(text).tables[0].rows.map(row => row.cells.map(cell => cell.text));
}

test("createAsciiDocTable counts the header as a row and rejects invalid dimensions", () => {
  const text = createAsciiDocTable(2, 3, { title: "Plan", hasHeader: true });
  assert.match(text, /^\.Plan\n\[cols="3\*",options="header"\]/);
  assert.deepEqual(cells(text), [["Header 1", "Header 2", "Header 3"], ["", "", ""]]);
  for (const [rows, cols] of [[0, 1], [2, -1], [1.5, 2], [1001, 1000]]) {
    assert.throws(() => createAsciiDocTable(rows, cols), RangeError);
  }
});

test("clipboard import handles quoted CSV, TSV, Markdown headers and escaped pipes", () => {
  const csv = parseClipboardTable('Name,Value\r\n"A, B","a ""quote"""');
  const tsv = parseClipboardTable("A\tB\n1\t2");
  const markdown = parseClipboardTable("| A | B |\n| :--- | ---: |\n| a\\|b | 2 |");
  assert.ok(csv && tsv && markdown);
  assert.deepEqual(cells(csv), [["Name", "Value"], ["A, B", 'a "quote"']]);
  assert.deepEqual(cells(tsv), [["A", "B"], ["1", "2"]]);
  assert.match(markdown, /options="header"/);
  assert.deepEqual(cells(markdown), [["A", "B"], ["a|b", "2"]]);
  for (const invalid of ["plain text", "a,b\nx", 'a,b\n"unterminated,c', "a\tb\nc\td\te"]) {
    assert.equal(parseClipboardTable(invalid), null);
  }
});

// Cursor on E (line 4, column 5). Distinct column weights expose stale metadata.
const table = '[cols="1,2,3"]\n|===\n|A |B |C\n|D |E |F\n|G |H |I\n|===';
const operations: Record<TableEditOp, [cols: string, rows: string[]]> = {
  insertRowAbove: ["1,2,3", ["ABC", "   ", "DEF", "GHI"]],
  insertRowBelow: ["1,2,3", ["ABC", "DEF", "   ", "GHI"]],
  deleteRow: ["1,2,3", ["ABC", "GHI"]],
  moveRowUp: ["1,2,3", ["DEF", "ABC", "GHI"]],
  moveRowDown: ["1,2,3", ["ABC", "GHI", "DEF"]],
  insertColumnLeft: ["1,2,2,3", ["A BC", "D EF", "G HI"]],
  insertColumnRight: ["1,2,2,3", ["AB C", "DE F", "GH I"]],
  deleteColumn: ["1,3", ["AC", "DF", "GI"]],
  moveColumnLeft: ["2,1,3", ["BAC", "EDF", "HGI"]],
  moveColumnRight: ["1,3,2", ["ACB", "DFE", "GIH"]],
};
for (const op of Object.keys(operations) as TableEditOp[]) {
  test(`table edit ${op} preserves both cell order and column specifications`, () => {
    const [cols, rows] = operations[op];
    const result = editAsciiDocTable(table, 4, 5, op);
    assert.ok(result.ok);
    assert.equal(parseAsciiDoc(result.text).tables[0].cols, cols);
    assert.deepEqual(cells(result.text), rows.map(row => [...row].map(c => c.trim())));
  });
}

test("vertical table edits follow the AST's first-line or declared column count", () => {
  const vertical = "|===\n|A\n|B\n\n|C\n|D\n|===";
  assert.deepEqual(cells(vertical), [["A"], ["B"], ["C"], ["D"]]);
  const refused = editAsciiDocTable(vertical, 2, 1, "deleteColumn");
  assert.equal(refused.ok, false);
  assert.match(refused.reason, /last column/i);

  const declared = editAsciiDocTable(`[cols="2"]\n${vertical}`, 3, 1, "deleteColumn");
  assert.ok(declared.ok);
  assert.deepEqual(cells(declared.text), [["B"], ["D"]]);
  const inferred = editAsciiDocTable(vertical.replace("|A", "| H1 | H2\n\n|A"), 4, 1, "deleteColumn");
  assert.ok(inferred.ok);
  assert.deepEqual(cells(inferred.text), [["H2"], ["B"], ["D"]]);
});

test("table edits reject cell lines that could close a table or change its parsed dimensions", () => {
  for (const second of ["|===|B", "|====other|B"]) {
    const result = editAsciiDocTable(`|===\n${second}\n|C|D\n|===`, 2, second.length, "deleteColumn");
    assert.equal(result.ok, false);
    assert.match(result.reason, /delimiter/i);
  }
  // Without explicit cols, deleting the first row would infer one column instead of two.
  const vertical = "|===\n|A|B\n|C\n|D\n|===";
  const result = editAsciiDocTable(vertical, 2, 1, "deleteRow");
  assert.equal(result.ok, false);
  assert.match(result.reason, /structure|dimension/i);
});

test("unsafe edits refuse spans, nesting, headers, incomplete tables and edge moves", () => {
  const refusals: [string, number, TableEditOp, RegExp][] = [
    ["|===\n2+|wide\n|a |b\n|===", 2, "deleteRow", /span/i],
    ["|===\na|\n!===\n!nested\n!===\n|===", 2, "insertRowBelow", /nested/i],
    [createAsciiDocTable(2, 2, { hasHeader: true }), 3, "deleteRow", /header/i],
    ["|===\n|a |b", 2, "deleteColumn", /unclosed/i],
    [table, 3, "moveRowUp", /beyond/i], [table, 4, "moveColumnLeft", /edge/i],
    ["|===\n|a\n|===", 2, "deleteColumn", /last column/i],
    ["not a table", 1, "deleteRow", /inside a table/i],
  ];
  for (const [source, line, op, reason] of refusals) {
    const result = editAsciiDocTable(source, line, 1, op);
    assert.equal(result.ok, false);
    assert.match(result.reason, reason);
  }
});

test("intentions convert a whole admonition and make a deduplicated section ID explicit", () => {
  assert.deepEqual(admonitionToBlock("NOTE: First\ncontinued\n\nAfter", 2), {
    ok: true, text: "[NOTE]\n====\nFirst\ncontinued\n====\n\nAfter",
  });
  assert.equal(admonitionToBlock("ordinary", 1).ok, false);
  assert.deepEqual(addBlockIdToSection("== Same\n== Same", 2), {
    ok: true, text: "== Same\n[#_same_2]\n== Same", id: "_same_2",
  });
  assert.equal(addBlockIdToSection("[[here]]\n== Title", 2).ok, false);
});

test("macro conversion round-trips quoted commas and leaves unrelated options alone", () => {
  const positional = 'image::logo.png["A, B",80,40,role=icon]';
  const named = 'image::logo.png[alt="A, B",width=80,height=40,role=icon]';
  assert.deepEqual(convertMacroAttributes(positional, 1, "positionalToNamed"), { ok: true, text: named });
  assert.deepEqual(convertMacroAttributes(named, 1, "namedToPositional"), { ok: true, text: positional });
  assert.equal(convertMacroAttributes("image:x[alt=a,alt=b]", 1, "namedToPositional").ok, false);
});

test("completion replacement offsets select only the UTF-16 prefix, including fragments after #", () => {
  for (const [before, prefix, label, tail] of [
    ["{", "pro", "product", "}"], ["xref:page.adoc#", "ho", "home", "[]"], ["<<", "ho", "home", ",Label>>"],
    ["include::", "sub/p", "sub/part.adoc", ""], ["[source, ", "ty", "typescript", "]"], ["", "sou", "source", ""], ["", "xr", "xref:", ""],
  ]) {
    const start = `🙂\r\n${before}`;
    const source = start + prefix + tail;
    const item = getCompletions(parseAsciiDoc(source), source, source.length - tail.length, {
      workspaceFiles: ["sub/part.adoc"], workspaceAnchors: ["home"], workspaceAttributes: ["product"],
    }).find(i => i.label === label);
    assert.ok(item);
    assert.deepEqual([item.replaceStart, item.replaceEnd], [start.length, start.length + prefix.length]);
  }
});

test("completion is context-sensitive, deduplicates workspace symbols and avoids duplicate closers", () => {
  function complete(prefix: string, suffix = "") {
    const source = `:product: App\n\n[[home]]\n== Start\n\n${prefix}${suffix}`;
    return getCompletions(parseAsciiDoc(source), source, source.length - suffix.length, {
      workspaceFiles: ["asset.adoc", "asset.png"], workspaceAnchors: ["home", "hosting"], workspaceAttributes: ["product"],
    }).map(item => [item.kind, item.insertText]);
  }
  assert.deepEqual(complete("{produc", "}"), [["attribute", "product"]]);
  assert.deepEqual(complete("<<ho"), [["anchor", "home>>"], ["anchor", "hosting>>"]]);
  assert.deepEqual(complete("[source,typ"), [["language", "typescript]"]]);
  assert.deepEqual(complete("image::ass"), [["file", "asset.png[]"]]);
  assert.deepEqual(complete("include::asset.a"), [["file", "asset.adoc[]"]]);
  assert.deepEqual(complete("{zzunknown"), []);
  assert.ok(complete("sou").some(([kind, value]) => kind === "template" && value.startsWith("[source,")));
});
