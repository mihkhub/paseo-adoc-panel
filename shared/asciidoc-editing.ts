import { BUILTIN_ATTRIBUTES, generateSectionId, isLineOpaque, parseAsciiDoc, type AsciiDocDocument } from "./asciidoc-ast.ts";

// Editor offsets are zero-based UTF-16 offsets. Line and column arguments use
// the AST's one-based coordinates (column zero also denotes the first cell).
export interface TextEditResult {
  text: string;
  selectionStart: number;
  selectionEnd: number;
}

function eol(text: string): string {
  return /\r\n?|\n/.exec(text)?.[0] ?? "\n";
}

function offset(text: string, pos: number): number {
  return Math.min(text.length, Math.max(0, Math.trunc(pos) || 0));
}

function replace(text: string, start: number, end: number, value: string, from = value.length, to = from): TextEditResult {
  return { text: text.slice(0, start) + value + text.slice(end), selectionStart: start + from, selectionEnd: start + to };
}

function lineAt(text: string, cursor: number) {
  const pos = offset(text, cursor);
  let start = pos;
  while (start && text[start - 1] !== "\n" && text[start - 1] !== "\r") start--;
  const line = /^[^\r\n]*/.exec(text.slice(start))![0];
  return { start, line, column: Math.min(pos - start, line.length) };
}

const delimiters = { bold: "*", italic: "_", mono: "`", highlight: "#", strikethrough: "#" };

export function toggleInlineFormat(text: string, start: number, end: number, kind: keyof typeof delimiters): TextEditResult {
  [start, end] = [offset(text, Math.min(start, end)), offset(text, Math.max(start, end))];
  const mark = delimiters[kind];
  const role = kind === "strikethrough" ? "[.line-through]" : "";
  if (start === end) {
    const current = lineAt(text, start);
    for (const word of current.line.matchAll(/[\p{L}\p{M}\p{N}]+/gu)) {
      if (word.index > current.column) break;
      if (word.index + word[0].length >= current.column) {
        start = current.start + word.index;
        end = start + word[0].length;
        break;
      }
    }
  }
  const selection = text.slice(start, end);
  const selected = selection.trim();
  if (selection && !selected) return { text, selectionStart: start, selectionEnd: end };
  start += selection.length - selection.trimStart().length;
  end = start + selected.length;
  for (const close of [mark + mark, mark]) {
    const open = role + close;
    if (selected.length >= open.length + close.length && selected.startsWith(open) && selected.endsWith(close)) {
      const inner = selected.slice(open.length, -close.length);
      return replace(text, start, end, inner, 0, inner.length);
    }
    if (text.endsWith(open, start) && text.startsWith(close, end)) {
      return replace(text, start - open.length, end + close.length, selected, 0, selected.length);
    }
  }
  const midWord = /[\p{L}\p{M}\p{N}_]$/u.test(text.slice(0, start)) || /^[\p{L}\p{M}\p{N}_]/u.test(text.slice(end));
  const close = midWord ? mark + mark : mark;
  const open = role + close;
  return replace(text, start, end, open + selected + close, open.length, open.length + selected.length);
}

export function toggleTitle(text: string, cursorOffset: number): TextEditResult {
  const { start, line, column } = lineAt(text, cursorOffset);
  const old = /^(={1,6})[ \t]+/.exec(line);
  const length = old?.[0].length ?? 0;
  const level = old?.[1].length ?? 0;
  const next = level >= 3 ? "" : "=".repeat(level + 1) + " ";
  return replace(text, start, start + length, next, next.length + Math.max(0, column - length));
}

export function createLink(text: string, start: number, end: number, url: string, label?: string): TextEditResult {
  [start, end] = [offset(text, Math.min(start, end)), offset(text, Math.max(start, end))];
  const selected = text.slice(start, end);
  const isUrl = /^(?:(?:https?|ftp|file):\/\/|mailto:|link:|www\.)\S+$/i.test(selected);
  const target = url.trim() || (isUrl ? selected : "https://");
  const prefix = /^(?:https?:\/\/|ftp:\/\/|mailto:|link:|xref:)/i.test(target) ? "" : "link:";
  const head = prefix + target.replaceAll(" ", "%20") + "[";
  const body = (label ?? (isUrl ? "" : selected)).replace(/(?<!\\)\]/g, "\\]");
  return replace(text, start, end, head + body + "]", head.length, head.length + body.length);
}

const listPattern = /^([ \t]*)(\*+|-|\.+|\d+\.)(?:[ \t]+(\[[ xX*]\])?(?:[ \t]+)?(.*))?$/;

export function applySmartEnter(text: string, cursorOffset: number): TextEditResult | null {
  const { start, line, column } = lineAt(text, cursorOffset);
  const pos = start + column;
  const nl = eol(text);
  const before = line.slice(0, column);
  const atEnd = !line.slice(column).trim();
  const source = atEnd && /^\[source(?:,[^\[\]]*)?\]?\s*$/.test(before);
  const macro = atEnd && /(?:^include::|\bxref:)[^\s\[\]]+$/.test(before.trimEnd());
  const list = listPattern.exec(line);
  if (!source && !macro && !list) return null;
  const cursorLine = 1 + (text.slice(0, start).match(/\r\n?|\n/g)?.length ?? 0);
  if (isLineOpaque(parseAsciiDoc(text), cursorLine)) return null;
  if (source) {
    const head = before.trimEnd().endsWith("]") ? "" : "]";
    const prefix = head + nl + "----" + nl;
    return replace(text, start + before.trimEnd().length, start + line.length, prefix + nl + "----", prefix.length);
  }
  if (macro) return replace(text, start + before.trimEnd().length, start + line.length, "[]", 1);
  if (!list || (list[2].length >= 4 && list[3] === undefined && list[4] === undefined)) return null;
  const [, indent, marker, check, body] = list;
  if (!body?.trim()) return atEnd ? replace(text, start, start + line.length, "") : null;
  if (column < line.length - body.length) return null;
  const next = /^\d/.test(marker) ? `${Number.parseInt(marker, 10) + 1}.` : marker;
  return replace(text, pos, pos, nl + indent + next + (check ? " [ ] " : " "));
}

export interface FormatOptions {
  oneSentencePerLine?: boolean;
  blankLinesAfterHeader?: number;
  trimTrailingWhitespace?: boolean;
  insertFinalNewline?: boolean;
  alignAttributes?: boolean;
}

function splitSentences(line: string): string {
  // Consume protected tokens before considering sentence endings. A period in
  // a version, decimal or hostname isn't followed by whitespace.
  const tokens = /(?<![\w-])[\w-]+:[^\s\[\]]*\[(?:\\.|[^\\\]])*\]|<<[^<>]*>>|`[^`]*`|\b(?:https?|ftp):\/\/[^\s\[]*[^\s\[.!?]|\b(?:e\.g|i\.e|etc|dr|mrs?|ms|vs|prof|sr|jr|fig|no|st|[a-z](?:\.[a-z])+)\.(?=\s)|([.!?]["'’”\])]*)([ \t]+)(?=\S)/gi;
  const structural = /^(?:\/\/|(?:\*+|-|\.+|\d+\.)\s|[=|:\[]|'''|<<<|----|\.\.\.\.|\*\*\*\*|____|\+\+\+\+|--$|[!,]===|(?:NOTE|TIP|IMPORTANT|WARNING|CAUTION):\s|\w+::)/;
  // Once a split is unsafe, leave the entire fragment alone (including the
  // period in an ordered list prefix such as ". item" or "2. item").
  let preserveTail = false;
  return line.replace(tokens, (all, punctuation, _space, index) => {
    if (!punctuation || preserveTail) return all;
    preserveTail = structural.test(line.slice(index + all.length));
    return preserveTail ? all : punctuation + "\n";
  });
}

export function formatAsciiDocDocument(source: string, options: FormatOptions = {}): string {
  const doc = parseAsciiDoc(source);
  const { lines } = doc;
  const nl = eol(source);
  const gap = Math.min(100, Math.max(0, Math.trunc(options.blankLinesAfterHeader ?? 1)));
  const trim = options.trimTrailingWhitespace !== false;
  const result = trim ? lines.map(line => line.trimEnd()) : lines.slice();
  const before = new Set<number>();
  const after = new Map<number, number>();
  function preserve(start: number, end: number) {
    for (let i = start - 1; i < end; i++) result[i] = lines[i];
  }
  if (doc.frontMatter) preserve(1, doc.frontMatter.endLine);
  let headerEnd: number | undefined;
  if (doc.header) {
    // A missing blank line can make a prose sentence look like the author.
    // Keep real author/revision/attribute lines attached to the title.
    const { line, endLine, author } = doc.header;
    headerEnd = endLine;
    if (author && endLine === line + 1 && !doc.header.email && /[.!?](?:\s|$)/.test(author) && /[.!?]$/.test(author)) {
      headerEnd = line;
      if (options.oneSentencePerLine !== false) result[line] = splitSentences(result[line]);
    }
    after.set(headerEnd, gap || 1);
  }
  for (const heading of doc.sections) after.set(heading.line, gap);
  for (const block of doc.blocks) {
    if (block.delimiter) {
      before.add(block.metadataLine ?? block.line);
      if (block.closed) after.set(block.endLine, 1);
    }
    if (block.delimiter || ["literal", "listing", "source", "comment", "passthrough", "table"].includes(block.kind)
      || block.style === "pass" || block.style === "literal") {
      preserve(block.line, block.endLine);
    } else if (block.kind === "ulist" || block.kind === "olist") {
      for (let i = block.line - 1; i < block.endLine; i++) {
        const list = listPattern.exec(result[i]);
        if (list) result[i] = list[1] + list[2] + (list[3] ? " " + list[3] : "") + (list[4] ? " " + list[4] : "");
      }
    } else if (block.kind === "paragraph" && options.oneSentencePerLine !== false) {
      for (let i = block.line - 1; i < block.endLine; i++) result[i] = splitSentences(result[i]);
    }
  }
  if (options.alignAttributes) {
    const attrs = doc.attributeEntries;
    for (let i = 0; i < attrs.length;) {
      const start = i;
      let width = 0;
      while (i < attrs.length && attrs[i].line === attrs[i].endLine && !attrs[i].unset && attrs[i].value
        && (i === start || attrs[i].line === attrs[i - 1].line + 1)) {
        width = Math.max(width, attrs[i].name.length);
        i++;
      }
      if (i === start) i++;
      else if (i > start + 1) for (let j = start; j < i; j++) {
        const index = attrs[j].line - 1;
        result[index] = result[index].replace(/^(:[^:]+:)[ \t]+/, (_, key: string) => key.padEnd(width + 3));
      }
    }
  }
  // Only rewrite gaps at actual block boundaries, never between a block and
  // its title/attributes, or between a continuation marker and its content.
  // Keep each original line's terminator, including mixed EOLs in verbatim blocks.
  const endings = source.match(/\r\n?|\n/g) ?? [];
  const output: string[] = [];
  function emit(index: number) {
    output.push(result[index].replaceAll("\n", nl), endings[index] ?? "");
  }
  let previous = 0;
  for (let i = 0; i < result.length; i++) {
    if (!result[i].trim()) continue;
    const count = after.get(previous) ?? (before.has(i + 1) && previous ? 1 : undefined);
    if (count === undefined) {
      for (let j = previous; j < i; j++) emit(j);
    } else if (previous === headerEnd || (result[previous - 1] !== "+" && result[i] !== "+")) {
      output.push(nl.repeat(count));
    }
    emit(i);
    previous = i + 1;
  }
  for (let j = previous; j < result.length; j++) emit(j);
  const formatted = output.join("");
  return options.insertFinalNewline !== false && formatted && !/[\r\n]$/.test(formatted) ? formatted + nl : formatted;
}

// Table creation and paste --------------------------------------------------

function emitTable(rows: string[][], header: boolean, title?: string): string {
  const lines = title ? ["." + title.replace(/[\r\n]+/g, " ")] : [];
  lines.push(`[cols="${rows[0].length}*"${header ? ',options="header"' : ""}]`, "|===");
  for (const row of rows) lines.push(row.map(cell => "|" + (cell ? " " + cell : "")).join(" "));
  lines.push("|===");
  return lines.join("\n");
}

export function createAsciiDocTable(rows: number, cols: number, options: { hasHeader?: boolean; title?: string } = {}): string {
  if (!Number.isSafeInteger(rows) || !Number.isSafeInteger(cols) || rows < 1 || cols < 1 || rows * cols > 1_000_000) {
    throw new RangeError("Table dimensions must be positive integers with at most 1,000,000 cells");
  }
  const empty = Array<string>(cols).fill("");
  const cells = Array<string[]>(rows).fill(empty);
  if (options.hasHeader) cells[0] = empty.map((_, i) => `Header ${i + 1}`);
  return emitTable(cells, !!options.hasHeader, options.title);
}

function parseDelimited(raw: string, separator: string): string[][] | null {
  const rows: string[][] = [];
  let row: string[] = [];
  let value = "";
  let quoted = false;
  let closed = false;
  for (let i = 0; i <= raw.length; i++) {
    const c = raw[i];
    if (quoted) {
      if (c === '"' && raw[i + 1] === '"') { value += c; i++; }
      else if (c === '"') { quoted = false; closed = true; }
      else if (c === undefined) return null;
      else value += c;
    } else if (c === separator || c === "\n" || c === undefined) {
      row.push(value.trim());
      value = "";
      closed = false;
      if (c !== separator) { rows.push(row); row = []; }
    } else if (closed) {
      if (!/\s/.test(c)) return null;
    } else if (c === '"' && !value.trim()) quoted = true;
    else value += c;
  }
  return rows;
}

export function parseClipboardTable(raw: string): string | null {
  const data = raw.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").replace(/^\n+|\n+$/g, "");
  const lines = data.split("\n");
  let rows: string[][] | null;
  let header = false;
  if (lines[1]?.includes("|") && /^[|:\s-]+$/.test(lines[1])) {
    rows = lines.map(line => line.trim().replace(/^\||(?<!\\)\|$/g, "").split(/(?<!\\)\|/).map(cell => cell.trim().replaceAll("\\|", "|")));
    if (rows[1].length !== rows[0].length || !rows[1].every(cell => /^:?-+:?$/.test(cell))) return null;
    rows.splice(1, 1);
    header = true;
  } else {
    const tsv = data.includes("\t");
    if (!tsv && (!data.includes(",") || lines.length < 2)) return null;
    rows = parseDelimited(data, tsv ? "\t" : ",");
  }
  if (!rows || rows[0].length < 2 || rows.some(row => row.length !== rows[0].length)) return null;
  for (const row of rows) for (let i = 0; i < row.length; i++) {
    row[i] = row[i].replaceAll("|", "\\|").replace(/\n/g, " ");
  }
  return emitTable(rows, header);
}

// Table edits --------------------------------------------------------------

const tableMessages = {
  insertRowAbove: "Inserted row above.", insertRowBelow: "Inserted row below.", deleteRow: "Deleted row.",
  moveRowUp: "Moved row up.", moveRowDown: "Moved row down.",
  insertColumnLeft: "Inserted column on the left.", insertColumnRight: "Inserted column on the right.", deleteColumn: "Deleted column.",
  moveColumnLeft: "Moved column left.", moveColumnRight: "Moved column right.",
};
export type TableEditOp = keyof typeof tableMessages;

type Refusal = { ok: false; reason: string };
function refuse(reason: string): Refusal { return { ok: false, reason }; }

interface Cell {
  line: number;
  column: number;
  raw: string;
}

// Keep the original escaped text and cell style, neither of which can be
// reconstructed from the AST's normalized cell values.
function readCells(line: string, number: number): Cell[] | Refusal {
  const cells: Cell[] = [];
  let start = 0;
  for (let i = 0; i < line.length; i++) {
    if (line[i] === "\\") { i++; continue; }
    if (line[i] !== "|") continue;
    const prefix = line.slice(start, i);
    const match = /(?:^|\s)((?:(?:\d+(?:\.\d+)?|\.\d+)\+|\d+\*)?[<^>]?(?:\.[<^>])?[adehlmsv]?)$/.exec(prefix);
    const candidate = match?.[1] ?? "";
    if (/[+*]/.test(candidate)) return refuse("Tables with cell spans or repeated cells cannot be edited safely.");
    // In compact rows like |a|b the 'a' is the previous cell, not a style.
    const spec = cells.length && prefix.trim() === candidate ? "" : candidate;
    if (!cells.length && prefix.trim() !== spec) return refuse("Unsupported table cell prefix or multiline content.");
    if (cells.length) cells.at(-1)!.raw += prefix.slice(0, prefix.length - spec.length).trimEnd();
    cells.push({ line: number, column: i + 1, raw: spec + "|" });
    start = i + 1;
  }
  if (!cells.length) return refuse("Multiline cells and comments are not supported by table editing.");
  cells.at(-1)!.raw += line.slice(start).trimEnd();
  return cells;
}

function columnSpecs(value: string, limit: number): string[] | null {
  if (/^\d+$/.test(value)) return Number(value) <= limit ? Array<string>(Number(value)).fill("") : null;
  const specs: string[] = [];
  for (const item of value.split(",")) {
    const [, repeat, rest] = /^(?:(\d+)\*)?(.*)$/.exec(item.trim())!;
    const count = Number(repeat ?? 1);
    if (!count || specs.length + count > limit || !/^[<^>.\d%~adehlmsv]*$/.test(rest)) return null;
    for (let i = 0; i < count; i++) specs.push(rest);
  }
  return specs;
}

function writeColumnSpecs(specs: string[], original: string): string {
  if (specs.every(spec => spec === specs[0])) {
    if (/^\d+$/.test(original) && !specs[0]) return String(specs.length);
    if (original.includes("*") || specs.length === 1 || !specs[0]) return `${specs.length}*${specs[0]}`;
  }
  return specs.map(spec => spec || "1").join(",");
}

export function editAsciiDocTable(source: string, cursorLine: number, cursorCol: number, op: TableEditOp):
  { ok: true; text: string; message: string } | Refusal {
  if (!Object.hasOwn(tableMessages, op)) return refuse("Unknown table edit operation.");
  if (!Number.isInteger(cursorCol) || cursorCol < 0) return refuse("Invalid table cursor column.");
  const doc = parseAsciiDoc(source);
  const block = doc.blocks.find(b => b.table && b.line <= cursorLine && b.endLine >= cursorLine);
  const table = block?.table;
  if (!block || !table) return refuse("Place the cursor inside a table.");
  if (!table.closed) return refuse("Cannot edit an unclosed table.");
  if (!table.delimiter.startsWith("|") || Object.hasOwn(block.attributes, "format") || Object.hasOwn(block.attributes, "separator")) {
    return refuse("Custom table format or separator is not supported.");
  }
  const { lines } = doc;
  // A nested table using the same delimiter can look like a premature close.
  if (/^\s*(?:[adehlmsv]?\|)(?!={3,})/.test(lines[table.endLine] ?? "")) return refuse("Possible nested table after the closing delimiter.");
  const groups: Cell[][] = [];
  let group: Cell[] = [];
  let total = 0;
  for (let line = table.line + 1; line < table.endLine; line++) {
    const raw = lines[line - 1];
    if (!raw.trim()) {
      if (group.length) groups.push(group);
      group = [];
      continue;
    }
    if (/(?:^|\|)\s*[|!,:]={3,}\s*$/.test(raw)) return refuse("Nested tables cannot be edited safely.");
    if (/\b(?:include|ifdef|ifndef|ifeval|endif)::/.test(raw)) return refuse("Tables with include or conditional directives cannot be edited safely.");
    const cells = readCells(raw, line);
    if (!Array.isArray(cells)) return cells;
    for (const cell of cells) group.push(cell);
    total += cells.length;
  }
  if (group.length) groups.push(group);
  if (!total) return refuse("The table has no cells.");
  const specs = table.cols === undefined ? undefined : columnSpecs(table.cols.trim(), total);
  if (specs === null || specs?.length === 0) return refuse("Invalid or unsupported cols attribute.");
  const width = table.columnCount;
  if (!width || (specs && specs.length !== width)) return refuse("Invalid or unsupported column count.");
  const rows: Cell[][] = [];
  const gaps: boolean[] = [];
  for (const part of groups) {
    if (part.length % width !== 0) return refuse("Incomplete rows do not match the column count.");
    for (let i = 0; i < part.length; i += width) {
      const cells = part.slice(i, i + width);
      if (cells[0].line === rows.at(-1)?.at(-1)?.line) return refuse("Multiple rows on the same line are not supported.");
      rows.push(cells);
      gaps.push(i === 0 && rows.length > 1);
    }
  }
  const row = rows.findIndex(cells => cells.some(c => c.line === cursorLine));
  if (row < 0) return refuse("Place the cursor on a table cell.");
  let col = rows[row].findIndex(c => c.line === cursorLine);
  while (col + 1 < width && rows[row][col + 1].line === cursorLine && rows[row][col + 1].column <= cursorCol) col++;
  const has = (option: string) => table.options.includes(option);
  const header = has("header") || (!has("noheader") && gaps[1] && rows[0][0].line === rows[0].at(-1)!.line);
  const first = header ? 1 : 0;
  const last = rows.length - (has("footer") ? 2 : 1);
  const perLine = rows.map(cells => cells.length > 1 && cells[0].line !== cells.at(-1)!.line);
  const content = rows.map(cells => cells.map(c => c.raw));
  if (op.includes("Row")) {
    if (op === "insertRowAbove" || op === "insertRowBelow") {
      const index = row + Number(op === "insertRowBelow");
      if (index < first || index > last + 1) return refuse("Cannot insert outside the header or footer.");
      content.splice(index, 0, Array<string>(width).fill("|"));
      perLine.splice(index, 0, perLine[row]);
      gaps.splice(index + 1, 0, perLine[row] || (gaps.length > 1 && gaps.slice(1).every(Boolean)));
    } else {
      if (row < first || row > last) return refuse("Cannot delete or move a header or footer row.");
      if (op === "deleteRow") {
        if (rows.length === 1) return refuse("Cannot delete the last row.");
        content.splice(row, 1);
        perLine.splice(row, 1);
        gaps.splice(row + 1, 1);
      } else {
        const other = row + (op === "moveRowUp" ? -1 : 1);
        if (other < first || other > last) return refuse("Cannot move beyond the table body or across its header or footer.");
        [content[row], content[other]] = [content[other], content[row]];
      }
    }
  } else {
    const insert = op === "insertColumnLeft" || op === "insertColumnRight";
    const other = col + (op === "moveColumnLeft" ? -1 : 1);
    if (op === "deleteColumn" && width === 1) return refuse("Cannot delete the last column.");
    if (!insert && op !== "deleteColumn" && (other < 0 || other >= width)) return refuse("Cannot move beyond the table edge.");
    function edit(cells: string[], value: string) {
      if (insert) cells.splice(col + Number(op === "insertColumnRight"), 0, value);
      else if (op === "deleteColumn") cells.splice(col, 1);
      else [cells[col], cells[other]] = [cells[other], cells[col]];
    }
    for (const cells of content) edit(cells, "|");
    if (specs && table.cols !== undefined) {
      edit(specs, specs[col]);
      const value = writeColumnSpecs(specs, table.cols);
      let updated = false;
      for (let i = table.line - 2; i >= (block.metadataLine ?? table.line) - 1; i--) {
        const raw = lines[i].trimEnd();
        if (!raw.startsWith("[") || !raw.endsWith("]")) continue;
        const fields = attributeFields(raw.slice(1, -1));
        if (!fields) return refuse("Malformed table attributes.");
        const index = fields.findLastIndex(field => /^\s*cols\s*=/.test(field));
        if (index < 0) continue;
        const field = fields[index];
        const head = /^\s*cols\s*=\s*/.exec(field)![0];
        const quote = /["']/.test(field[head.length]) ? field[head.length] : value.includes(",") ? '"' : "";
        fields[index] = head + quote + value + quote;
        lines[i] = "[" + fields.join(",") + lines[i].slice(raw.length - 1);
        updated = true;
        break;
      }
      if (!updated) return refuse("Cannot safely update the cols attribute.");
    }
  }
  const body = content.map((cells, i) => (i && gaps[i] ? "\n" : "") + cells.join(perLine[i] ? "\n" : " "));
  if (body.some(row => /^\|===/m.test(row))) return refuse("A serialized cell would conflict with the table delimiter.");
  const text = [...lines.slice(0, table.line), ...body, ...lines.slice(table.endLine - 1)].join("\n");
  const parsed = parseAsciiDoc(text);
  const edited = parsed.tables.find(t => t.line === table.line);
  if (!edited?.closed || edited.endLine !== table.endLine + parsed.lines.length - lines.length
    || edited.columnCount !== content[0].length || edited.rows.length !== content.length
    || edited.rows.some((row, i) => row.cells.length !== content[i].length)) {
    return refuse("The edit would change the expected table structure.");
  }
  return { ok: true, text: text.replaceAll("\n", eol(source)), message: tableMessages[op] };
}

// Intentions ---------------------------------------------------------------

type RefactorResult = { ok: true; text: string } | Refusal;

export function admonitionToBlock(source: string, cursorLine: number): RefactorResult {
  const doc = parseAsciiDoc(source);
  const block = doc.blocks.find(b => b.kind === "admonition" && !b.delimiter && b.line <= cursorLine && cursorLine <= b.endLine);
  if (!block) return refuse("Place the cursor on an inline admonition.");
  const lines = doc.lines;
  lines[block.line - 1] = lines[block.line - 1].replace(/^(\w+):[ \t]+/, "");
  lines.splice(block.endLine, 0, "====");
  lines.splice(block.line - 1, 0, `[${block.style}]`, "====");
  return { ok: true, text: lines.join(eol(source)) };
}

export function addBlockIdToSection(source: string, cursorLine: number): { ok: true; text: string; id: string } | Refusal {
  const doc = parseAsciiDoc(source);
  const section = doc.sections.find(s => s.line === cursorLine);
  if (!section) return refuse("Place the cursor on a section heading.");
  if (section.explicitId) return refuse("The section already has an explicit ID.");
  const used = new Set(doc.anchors.filter(a => !a.generated || a.line !== cursorLine).map(a => a.id));
  const id = section.id && !used.has(section.id) ? section.id
    : generateSectionId(section.title, doc.attributes.idprefix, doc.attributes.idseparator, used);
  if (!id || /[\s\[\],]/.test(id)) return refuse("Cannot generate a valid section ID.");
  doc.lines.splice(cursorLine - 1, 0, `[#${id}]`);
  return { ok: true, text: doc.lines.join(eol(source)), id };
}

// Keep raw quoting and whitespace in fields not targeted by the edit.
function attributeFields(raw: string): string[] | null {
  let quote = "";
  let start = 0;
  let atValue = true;
  const fields: string[] = [];
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i];
    if (c === "\\") { i++; atValue = false; }
    else if (quote) {
      if (c === quote) quote = "";
    } else if (c === ",") {
      fields.push(raw.slice(start, i));
      start = i + 1;
      atValue = true;
    } else if (!/\s/.test(c)) {
      if (atValue && (c === '"' || c === "'")) quote = c;
      atValue = c === "=";
    }
  }
  fields.push(raw.slice(start));
  return quote ? null : fields;
}

export function convertMacroAttributes(source: string, cursorLine: number, direction: "positionalToNamed" | "namedToPositional"): RefactorResult {
  const doc = parseAsciiDoc(source);
  const image = doc.macros.find(m => m.line === cursorLine && m.name === "image");
  if (!image) return refuse("Place the cursor on an image macro.");
  const keys = ["alt", "width", "height"];
  const fields = attributeFields(image.text)?.map(field => field.trim());
  if (!fields || !image.text.trim()) return refuse("Missing or malformed image attributes.");
  const converted: string[] = [];
  const extra: string[] = [];
  const seen = new Set<string>();
  for (const [index, field] of fields.entries()) {
    const named = /^([\w.-]+)\s*=\s*/.exec(field);
    if (named && !keys.includes(named[1])) { extra.push(field); continue; }
    if (direction === "positionalToNamed") {
      if (named || index >= keys.length) return refuse("Expected positional alt, width and height attributes.");
      if (!field) continue;
      const quoted = /^(?:".*"|'.*')$/.test(field);
      const value = index === 0 && !quoted ? `"${field.replace(/(?<!\\)"/g, '\\"')}"` : field;
      converted.push(`${keys[index]}=${value}`);
    } else {
      if (!named || seen.has(named[1])) return refuse("Expected unique named image attributes.");
      seen.add(named[1]);
      const value = field.slice(named[0].length);
      const plain = value.replace(/^(["'])(.*)\1$/, "$2");
      converted[keys.indexOf(named[1])] = /,|^\s|\s$|^[\w.-]+\s*=/.test(plain) ? value : plain;
    }
  }
  if (!converted.length) return refuse("No convertible image attributes.");
  const line = doc.lines[cursorLine - 1];
  const start = line.indexOf("[", image.column - 1) + 1;
  doc.lines[cursorLine - 1] = line.slice(0, start) + [...converted, ...extra].join(",") + line.slice(start + image.text.length);
  return { ok: true, text: doc.lines.join(eol(source)) };
}

// Completion ---------------------------------------------------------------

export interface CompletionItem {
  label: string;
  insertText: string;
  kind: "attribute" | "anchor" | "macro" | "language" | "template" | "file";
  detail: string;
  /** Half-open UTF-16 range in the original (not newline-normalized) source. */
  replaceStart: number;
  replaceEnd: number;
}

function template(label: string, insertText: string, detail: string): CompletionItem {
  // Static templates describe insertion into an empty buffer. getCompletions
  // binds each suggestion to the caller's actual source range.
  return { label, insertText, detail, kind: "template", replaceStart: 0, replaceEnd: 0 };
}

export const LIVE_TEMPLATES: readonly CompletionItem[] = [
  template("source", "[source,typescript]\n----\n\n----", "Source code block"),
  ...["note", "tip", "warning", "caution", "important"].map(name => template(name, `[${name.toUpperCase()}]\n====\n\n====`, "Admonition block")),
  template("table", createAsciiDocTable(3, 2, { hasHeader: true }), "Two-column table with header"),
  template("sidebar", ".Sidebar\n****\n\n****", "Sidebar block"),
  template("quote", "[quote,Author,Source]\n____\n\n____", "Attributed quotation"),
  template("collapsible", ".Details\n[%collapsible]\n====\n\n====", "Collapsible example"),
  template("tabs", "[tabs]\n====\nTab 1::\n+\n--\nFirst tab\n--\nTab 2::\n+\n--\nSecond tab\n--\n====", "Tabbed content"),
  template("plantuml", "[plantuml]\n....\nAlice -> Bob: Hello\n....", "PlantUML diagram"),
  template("mermaid", "[mermaid]\n....\ngraph TD\n  A --> B\n....", "Mermaid diagram"),
  template("include", "include::file.adoc[]", "Include a document"),
  template("xref", "xref:target.adoc[]", "Cross-reference"),
  template("image", "image::image.png[Alt text]", "Block image"),
  template("frontmatter", "---\ntitle: Title\n---\n", "YAML front matter"),
  template("asciidoctorconfig", ":imagesdir: {asciidoctorconfigdir}/images\n:icons: font\n:source-highlighter: highlight.js", "Shared Asciidoctor attributes"),
];

const languages = "asciidoc bash c cpp csharp css dart diff dockerfile elixir go groovy html java javascript json kotlin lua markdown php plaintext python ruby rust scala shell sql swift toml tsx typescript xml yaml".split(" ");
const macros = ["include::", "image::", "image:", "xref:", "link:", "anchor:", "footnote:", "kbd:", "btn:", "menu:", "pass:", "stem:", "video::", "audio::", "toc::", "ifdef::", "ifndef::", "endif::"];

export function getCompletions(doc: AsciiDocDocument, source: string, cursorOffset: number, extra: {
  workspaceFiles?: string[];
  workspaceAnchors?: string[];
  workspaceAttributes?: string[];
} = {}): CompletionItem[] {
  const { line, column, start } = lineAt(source, cursorOffset);
  const replaceEnd = start + column;
  const before = line.slice(0, column);
  const tail = line.slice(column);
  const items: CompletionItem[] = [];
  const seen = new Set<string>();
  function add(labels: Iterable<string>, kind: CompletionItem["kind"], prefix: string, suffix: string, detail: string) {
    const partial = prefix.toLowerCase();
    for (const label of labels) {
      if (!label || seen.has(label) || !label.toLowerCase().startsWith(partial)) continue;
      seen.add(label);
      const close = !suffix || tail.startsWith(suffix[0]) || (suffix === ">>" && tail.startsWith(",")) ? "" : suffix;
      items.push({ label, kind, insertText: label + close, detail, replaceStart: replaceEnd - prefix.length, replaceEnd });
    }
  }
  const attr = /(?<!\\)\{([\p{L}\p{N}_.-]*)$/u.exec(before);
  const angle = /(?<!\\)<<([^<>,\s]*)$/.exec(before);
  const macro = /\b(xref:|include::|image::?)([^\s\[\]]*)$/.exec(before);
  const language = /^\[source,\s*([\w+#.-]*)$/.exec(before);
  if (attr) {
    add(Object.keys(doc.attributes), "attribute", attr[1], "}", "Document attribute");
    add(extra.workspaceAttributes ?? [], "attribute", attr[1], "}", "Workspace attribute");
    add(BUILTIN_ATTRIBUTES, "attribute", attr[1], "}", "Built-in attribute");
  } else if (angle || macro) {
    const prefix = angle?.[1] ?? macro![2];
    const suffix = angle ? ">>" : "[]";
    if (angle || macro?.[1] === "xref:") {
      const fragment = prefix.slice(prefix.lastIndexOf("#") + 1);
      add(doc.anchors.map(a => a.id), "anchor", fragment, suffix, "Document anchor");
      add(extra.workspaceAnchors ?? [], "anchor", fragment, suffix, "Workspace anchor");
    }
    if (macro && !prefix.includes("#")) {
      const files = extra.workspaceFiles ?? [];
      const candidates = macro[1].startsWith("image") ? files.filter(file => /\.(png|jpe?g|gif|svg|webp|bmp|avif|ico)$/i.test(file)) : files;
      add(candidates, "file", prefix, suffix, "Workspace file");
    }
  } else if (language) {
    add(languages, "language", language[1], "]", "Source language");
  } else {
    const prefix = /(?<![\w-])[\w-]+$/.exec(before)?.[0].toLowerCase() ?? "";
    for (const item of LIVE_TEMPLATES) if (item.label.startsWith(prefix)) {
      items.push({ ...item, replaceStart: replaceEnd - prefix.length, replaceEnd });
    }
    add(macros, "macro", prefix, "", "AsciiDoc macro");
  }
  return items;
}
