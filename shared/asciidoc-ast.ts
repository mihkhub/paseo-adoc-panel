// All source ranges are 1-based, with inclusive lines and exclusive end columns.
interface LineRange {
  line: number;
  endLine: number;
}

interface InlineRange extends LineRange {
  column: number;
  endColumn: number;
}

export interface AsciiDocDocument extends LineRange {
  source: string;
  lines: string[];
  frontMatter?: LineRange & { format: "yaml" | "toml"; content: string };
  header?: DocumentHeader;
  /** Normalized input, before header or body entries change attributes. */
  externalAttributes: Record<string, string>;
  attributes: Record<string, string>;
  attributeEntries: AttributeEntry[];
  attributeUsages: AttributeUsage[];
  /** Flat, in source order. Section ranges extend through their subsections. */
  sections: SectionNode[];
  /** Content blocks only; header, metadata, attributes and headings are separate. */
  blocks: BlockNode[];
  /** Non-overlapping and in source order, including nested verbatim blocks. */
  opaqueLineRanges: OpaqueLineRange[];
  tables: TableModel[];
  anchors: AnchorDef[];
  xrefs: XrefRef[];
  includes: IncludeDirective[];
  macros: MacroRef[];
  todos: TodoComment[];
}

export interface DocumentHeader extends LineRange {
  title: string;
  author?: string;
  email?: string;
  revision?: string;
  revnumber?: string;
  revdate?: string;
  revremark?: string;
}

export interface AttributeEntry extends LineRange {
  name: string;
  value: string;
  unset: boolean;
}

export interface SectionNode extends LineRange {
  /** Document title is not a section; == is level 1. */
  level: number;
  title: string;
  id?: string;
  explicitId: boolean;
  reftext?: string;
  metadataLine?: number;
  style?: string;
}

export type BlockKind =
  | "paragraph" | "listing" | "source" | "literal" | "example" | "admonition" | "frontmatter"
  | "sidebar" | "quote" | "verse" | "open" | "passthrough" | "comment" | "table"
  | "ulist" | "olist" | "dlist" | "thematic-break" | "page-break"
  | "image" | "video" | "audio" | "include" | "ifdef" | "ifndef" | "ifeval" | "endif" | "toc";

export interface OpaqueLineRange {
  startLine: number;
  endLine: number;
  kind: BlockKind;
}

export interface BlockNode extends LineRange {
  kind: BlockKind;
  /** Body without delimiters. For macros and lists, the original source lines. */
  content: string;
  metadataLine?: number;
  title?: string;
  anchorId?: string;
  anchorLine?: number;
  style?: string;
  language?: string;
  attributes: Record<string, string>;
  positional: string[];
  options: string[];
  roles: string[];
  delimiter?: string;
  closed?: boolean;
  target?: string;
  items?: ListItemNode[];
  table?: TableModel;
}

export interface TableModel extends LineRange {
  delimiter: string;
  closed: boolean;
  cols?: string;
  format: string;
  separator: string;
  options: string[];
  columnCount: number;
  rows: TableRow[];
}

export interface TableRow extends LineRange {
  cells: TableCell[];
}

export interface TableCell extends InlineRange {
  text: string;
  spec: string;
}

export interface ListItemNode extends LineRange {
  marker: string;
  level: number;
  text: string;
  checked?: boolean;
  term?: string;
}

export interface AnchorDef extends InlineRange {
  id: string;
  reftext?: string;
  kind: "section" | "block" | "inline";
  generated: boolean;
}

export interface XrefRef extends InlineRange {
  target: string;
  text?: string;
  syntax: "angle" | "macro";
}

export interface IncludeDirective extends InlineRange {
  target: string;
  attributes: Record<string, string>;
  options: string[];
  rawAttributes: string;
}

export interface MacroRef extends InlineRange {
  name: string;
  target: string;
  text: string;
  block: boolean;
}

export interface AttributeUsage extends InlineRange {
  name: string;
}

export interface TodoComment extends InlineRange {
  kind: "TODO" | "FIXME";
  text: string;
}

export interface OutlineNode extends LineRange {
  id: string;
  title: string;
  kind: "section" | "block" | "image" | "include" | "anchor";
  level: number;
  anchorId?: string;
  blockStyle?: string;
  target?: string;
  children: OutlineNode[];
}

export type BreadcrumbItem = Omit<OutlineNode, "children">;

export interface AntoraResourceId {
  version?: string;
  component?: string;
  module?: string;
  family?: "page" | "partial" | "example" | "image" | "attachment";
  path: string;
  fragment?: string;
}

export const BUILTIN_ATTRIBUTES: ReadonlySet<string> = new Set(`
  empty sp nbsp zwsp wj apos quot lsquo rsquo ldquo rdquo deg plus brvbar vbar amp lt gt
  startsb endsb caret asterisk tilde backslash backtick two-colons two-semicolons cpp pp
  blank docfile docdir docname docfilesuffix docdate doctime docdatetime docyear
  localdate localtime localdatetime localyear doctitle author authors authorcount
  firstname middlename lastname authorinitials email revnumber revdate revremark
  sectids sectanchors sectlinks sectnums sectnumlevels numbered toc toc-title toclevels toc-placement
  icons iconsdir icontype iconfont-name iconfont-cdn imagesdir partialsdir examplesdir attachmentsdir
  experimental stem idprefix idseparator description keywords navtitle reftext page-aliases
  page-component-name page-component-version page-component-title page-component-display-version
  page-component-latest-version page-module page-relative-src-path page-family page-version
  page-origin-type page-origin-url page-origin-refname page-origin-reftype page-origin-start-path
  page-edit-url page-url site-title site-url site-gen antora-version antora-component-root
  asciidoctorconfigdir leveloffset tabsize source-highlighter source-language source-indent
  noheader nofooter notitle showtitle hardbreaks linkattrs asciidoctor asciidoctor-version
  asciidoctor-platform asciidoctor-platform-opal asciidoctor-platform-ruby
  backend backend-html5 backend-docbook5 backend-html5-doctype-article basebackend basebackend-html
  basebackend-html-doctype-article doctype doctype-article doctype-book doctype-manpage doctype-inline
  embedded outdir outfile outfilesuffix filetype filetype-html htmlsyntax linkcss stylesheet stylesdir
  prewrap safe-mode-level safe-mode-name safe-mode-unsafe safe-mode-safe safe-mode-server safe-mode-secure
  attribute-missing attribute-undefined max-attribute-value-size max-include-depth user-home
  appendix-caption appendix-refsig caution-caption chapter-refsig example-caption figure-caption
  important-caption last-update-label note-caption part-refsig section-refsig table-caption tip-caption
  untitled-label version-label warning-caption listing-caption appendix-number chapter-number
  figure-number table-number listing-number example-number data-uri allow-uri-read cache-uri
  docinfo docinfodir reproducible encoding lang html-lang textdirection xrefstyle relfileprefix
  relfilesuffix compat-mode skip-front-matter front-matter highlightjs-theme rouge-style pygments-style
`.trim().split(/\s+/));

const attributeReference = /\\?\{([\p{L}\p{N}_][\p{L}\p{N}_.-]*)\}/gu;

// Limit amplification from a large value referenced repeatedly. Once the
// budget is exhausted leave the reference intact, as for an unknown name.
function expand(text: string, attributes: Record<string, string>, budget: { remaining: number }): string {
  return text.replace(attributeReference, (match, name: string) => {
    if (match.startsWith("\\")) return match.slice(1);
    const key = Object.hasOwn(attributes, name) ? name : name.toLowerCase();
    if (!Object.hasOwn(attributes, key)) return match;
    const value = attributes[key];
    const growth = Math.max(0, value.length - match.length);
    if (growth > budget.remaining) return match;
    budget.remaining -= growth;
    return value;
  });
}

export function resolveAttributes(text: string, attributes: Record<string, string>): string {
  return expand(text, attributes, { remaining: text.length + 1_048_576 });
}

function sectionIdBase(title: string, prefix: string, separator: string): string {
  // Remove markup and character references before filtering punctuation. Avoid
  // retrying an unterminated tag at every '<' on a long incomplete heading.
  const cleaned = title.toLowerCase().replace(/<[^<>]+>|&(?:[a-z]{2,}\d{0,2}|#\d{2,6}|#x[\da-f]{2,5});/g, "")
    .replace(/[^\p{L}\p{M}\p{N}\p{Pc} .-]/gu, "");
  const value = prefix + cleaned;
  if (!separator) return value.replaceAll(" ", "");
  let result = "";
  let pending = false;
  for (const char of value) {
    if (char === " " || char === "." || char === "-" || char === separator) {
      pending = !!prefix || !!result;
    } else {
      if (pending) result += separator;
      pending = false;
      result += char;
    }
  }
  return result;
}

function uniqueSectionId(base: string, separator: string, seen: Set<string>, next?: Map<string, number>): string {
  let id = base;
  if (seen.has(id)) {
    const stem = base + separator;
    let count = next?.get(stem) ?? 2;
    do { id = stem + count++; } while (seen.has(id));
    next?.set(stem, count);
  }
  seen.add(id);
  return id;
}

export function generateSectionId(title: string, idPrefix = "_", idSeparator = "_", seen = new Set<string>()): string {
  const separator = idSeparator[Symbol.iterator]().next().value ?? "";
  return uniqueSectionId(sectionIdBase(title, idPrefix, separator), separator, seen);
}

export function parseAntoraResourceId(raw: string): AntoraResourceId | null {
  const hash = raw.indexOf("#");
  let location = hash < 0 ? raw : raw.slice(0, hash);
  if (!location || /[\s\\?\0]/.test(location) || location.includes("://")) return null;
  const id: AntoraResourceId = { path: "" };
  if (hash >= 0) id.fragment = raw.slice(hash + 1);
  const at = location.indexOf("@");
  if (at >= 0 && !/[:/$]/.test(location.slice(0, at))) {
    if (!at) return null;
    id.version = location.slice(0, at);
    location = location.slice(at + 1);
  }
  const parts = location.split(":");
  if (parts.length > 3) return null;
  const resource = parts.pop()!;
  if (parts.some(part => /[/$@]/.test(part))) return null;
  if (parts.length === 2) {
    if (!parts[0]) return null;
    id.component = parts[0];
    id.module = parts[1] || "ROOT";
  } else if (parts.length) {
    if (!parts[0]) return null;
    id.module = parts[0];
  }
  const dollar = resource.indexOf("$");
  if (dollar >= 0) {
    const family = resource.slice(0, dollar);
    if (family !== "page" && family !== "partial" && family !== "example" && family !== "image" && family !== "attachment") return null;
    id.family = family;
  }
  id.path = resource.slice(dollar + 1);
  return id.path && !id.path.startsWith("/") && !id.path.includes("$") ? id : null;
}

function range(line: number, index: number, length: number): InlineRange {
  return { line, endLine: line, column: index + 1, endColumn: index + length + 1 };
}

function stringMap(): Record<string, string> {
  return Object.create(null);
}

export function replayAttributesToLine(doc: AsciiDocDocument, line: number, extra: Record<string, string> = {}): Record<string, string> {
  const attributes = Object.assign(stringMap(), doc.externalAttributes);
  for (const [name, value] of Object.entries(extra)) attributes[name.toLowerCase()] = value;
  for (const entry of doc.attributeEntries) {
    if (entry.line > line) break;
    if (entry.unset) delete attributes[entry.name];
    else attributes[entry.name] = entry.value;
  }
  return attributes;
}

export function getOpaqueLineRanges(doc: AsciiDocDocument): OpaqueLineRange[] {
  return doc.opaqueLineRanges;
}

export function isLineOpaque(doc: AsciiDocDocument, line: number): boolean {
  if (!Number.isInteger(line)) return false;
  const ranges = getOpaqueLineRanges(doc);
  let low = 0, high = ranges.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    const range = ranges[mid];
    if (line < range.startLine) high = mid;
    else if (line > range.endLine) low = mid + 1;
    else return true;
  }
  return false;
}

export function selectListingDelimiter(content: string, char: "-" | "." = "-"): string {
  const lengths = new Set<number>();
  for (const raw of content.split(/[\r\n]/)) {
    const text = raw.trim();
    if (text[0] === char && /^(?:-{4,}|\.{4,})$/.test(text)) lengths.add(text.length);
  }
  let length = 4;
  while (lengths.has(length)) length++;
  return char.repeat(length);
}

function newBlock(line: number): BlockNode {
  return { kind: "paragraph", line, endLine: line, content: "", attributes: stringMap(), positional: [], roles: [], options: [] };
}

// Parse quoted commas in block attributes, macro arguments and CSV cells.
function splitFields(value: string, separator: string): { text: string; index: number }[] {
  const fields: { text: string; index: number }[] = [];
  let from = 0;
  let quote = "";
  for (let i = 0; i < value.length; i++) {
    const char = value[i];
    if (char === "\\") i++;
    else if (quote) {
      if (char === quote && value[i + 1] === quote) i++;
      else if (char === quote) quote = "";
    } else if ((char === '"' || char === "'") && (i === from || /[=\s]/.test(value[i - 1]))) quote = char;
    else if (char === separator) {
      fields.push({ text: value.slice(from, i), index: from });
      from = i + 1;
    }
  }
  fields.push({ text: value.slice(from), index: from });
  return fields;
}

function unquote(text: string): string {
  return text.length > 1 && (text[0] === '"' || text[0] === "'") && text.at(-1) === text[0]
    ? text.slice(1, -1).replaceAll('""', '"') : text;
}

// Metadata also needs the original field position for style/role shorthand.
function* macroFields(raw: string) {
  if (!raw.trim()) return;
  for (const { text, index } of splitFields(raw, ",")) {
    const field = text.trim();
    const named = /^([\w.-]+)\s*=/.exec(field);
    const value = named ? field.slice(named[0].length).trim() : field;
    yield { key: named?.[1], first: index === 0, quoted: /^["']/.test(value),
      text: unquote(value).replace(/\\([\\'",\]])/g, "$1") };
  }
}

export function parseMacroAttrList(raw: string): { positional: string[]; named: Record<string, string> } {
  const positional: string[] = [];
  const named = stringMap();
  for (const { key, text } of macroFields(raw)) {
    if (key) named[key] = text;
    else positional.push(text);
  }
  return { positional, named: { ...named } };
}

function readAttributes(block: BlockNode, raw: string, metadata: boolean): void {
  for (const { key, text, first, quoted } of macroFields(raw)) {
    if (key) {
      block.attributes[key] = text;
      if (key === "options" || key === "opts") {
        for (const option of text.split(/[,\s]+/)) if (option) block.options.push(option);
      }
      if (key === "role") {
        for (const role of text.split(/\s+/)) if (role) block.roles.push(role);
      }
      if (key === "id") block.anchorId = text;
      if (key === "title") block.title = text;
      if (key === "style") block.style = text;
    } else if (metadata && first) {
      const style = quoted ? text : text.split(/[.#%]/, 1)[0];
      if (style) {
        block.style = style;
        block.positional.push(style);
      }
      if (quoted) continue;
      for (const token of text.matchAll(/([.#%])([^.#%\s]+)/g)) {
        if (token[1] === "#") block.anchorId = token[2];
        if (token[1] === ".") block.roles.push(token[2]);
        if (token[1] === "%") block.options.push(token[2]);
      }
    } else if (!quoted && text.startsWith("%")) block.options.push(text.slice(1));
    else block.positional.push(text);
  }
  if (block.style === "source") block.language = block.attributes.language ?? block.positional[1];
}

function parseTable(block: BlockNode, lines: string[]): TableModel {
  const delimiter = block.delimiter!;
  const closed = !!block.closed;
  const { cols } = block.attributes;
  const format = block.attributes.format ?? (delimiter[0] === "," ? "csv" : delimiter[0] === ":" ? "dsv" : "psv");
  const separator = block.attributes.separator?.[0] ?? (format === "csv" ? "," : format === "tsv" ? "\t" : format === "dsv" ? ":" : delimiter[0]);
  let columnCount = 0;
  if (cols) {
    if (/^\d+$/.test(cols)) columnCount = Number(cols);
    else for (const col of cols.split(",")) columnCount += Number(/^\s*(\d+)\*/.exec(col)?.[1] ?? 1);
    if (!Number.isSafeInteger(columnCount)) columnCount = 0;
  }
  const rows: TableRow[] = [];
  let row: TableRow | undefined;
  const last = block.endLine - Number(closed);
  for (let line = block.line + 1; line <= last; line++) {
    const text = lines[line - 1];
    if (!text.trim() || text.startsWith("//")) continue;
    const cells: TableCell[] = [];
    if (format !== "psv") {
      for (const field of splitFields(text, separator)) {
        cells.push({ ...range(line, field.index, field.text.length), text: unquote(field.text.trim()), spec: "" });
      }
    } else {
      let start = -1;
      let spec = "";
      for (let i = 0; i <= text.length; i++) {
        if (i !== text.length && (text[i] !== separator || text[i - 1] === "\\")) continue;
        if (start >= 0) {
          const raw = text.slice(start, i);
          cells.push({ ...range(line, start, raw.length), spec, text: raw.trim().replaceAll("\\" + separator, separator) });
          spec = "";
        } else spec = text.slice(0, i).trim();
        start = i + 1;
      }
      if (!cells.length) {
        const previous = rows.at(-1);
        const cell = previous?.cells.at(-1);
        if (previous && cell) {
          cell.text += "\n" + text;
          cell.endColumn = text.length + 1;
          cell.endLine = previous.endLine = line;
        }
        continue;
      }
    }
    if (!columnCount) columnCount = cells.length;
    for (const cell of cells) {
      if (!row || row.cells.length >= columnCount || format !== "psv" && row.line !== line) {
        row = { line, endLine: line, cells: [] };
        rows.push(row);
      }
      row.cells.push(cell);
      row.endLine = line;
    }
  }
  return { line: block.line, endLine: block.endLine, delimiter, closed, cols, format, separator, options: block.options, columnCount, rows };
}

const attributeEntry = /^:(!?)([\p{L}\p{N}_][\p{L}\p{N}_.-]*)(!?):(?:[ \t]+(.*)|$)/u;
const heading = /^(={1,6})[ \t]+(.+)$/;
const blockMacro = /^(image|video|audio|include|ifdef|ifndef|ifeval|endif|toc)::([^\[]*)\[(.*)\]\s*$/;
const admonition = /^(NOTE|TIP|IMPORTANT|WARNING|CAUTION):[ \t]+(.*)$/;
const anchorLine = /^\[\[([^,\]\s]+)(?:,([^\]]*))?\]\]\s*$/;
const metadataLine = /^\[(?!\[)(.*)\]\s*$/;
const blockTitle = /^\.([^\s.].*)$/;
const delimiterLine = /^(?:-{4,}|\.{4,}|={4,}|\*{4,}|_{4,}|--|\+{4,}|\/{4,}|[|!,:]={3,})\s*$/;
const breaks = /^(?:'''|<<<)\s*$/;
const delimitedKinds: Record<string, BlockKind> = {
  "-": "listing", ".": "literal", "=": "example", "*": "sidebar", "_": "quote",
  "+": "passthrough", "/": "comment", "|": "table", "!": "table", ",": "table", ":": "table",
};

function listItem(text: string, line: number): { kind: BlockKind; item: ListItemNode } | undefined {
  const bullet = /^\s*(\*+|-|\.+|\d+\.)\s+(?:\[([ *xX])\]\s+)?(.*)$/.exec(text);
  if (bullet) {
    const [, marker, check, body] = bullet;
    const item: ListItemNode = { marker, level: /^\d/.test(marker) ? 1 : marker.length, text: body, line, endLine: line };
    if (check !== undefined) item.checked = check !== " ";
    return { kind: marker[0] === "*" || marker === "-" ? "ulist" : "olist", item };
  }
  const description = /^(.+?)(:{2,4})(?:\s+(.*)|$)/.exec(text);
  if (description) {
    const [, term, marker, body] = description;
    return { kind: "dlist", item: { marker, level: marker.length - 1, term, text: body ?? "", line, endLine: line } };
  }
}

function startsBlock(text: string): boolean {
  return !text.trim() || text.startsWith("//") || heading.test(text) || attributeEntry.test(text)
    || delimiterLine.test(text) || breaks.test(text) || anchorLine.test(text) || metadataLine.test(text)
    || blockTitle.test(text) || blockMacro.test(text) || admonition.test(text) || !!listItem(text, 0);
}

function scanTodos(doc: AsciiDocDocument, text: string, line: number): void {
  for (const match of text.matchAll(/\b(TODO|FIXME)\b/gi)) {
    doc.todos.push({ ...range(line, match.index, match[0].length), kind: match[1].toUpperCase() as TodoComment["kind"], text: text.slice(match.index) });
  }
}

// Keep offsets in UTF-16 source columns, even when a span contains a macro
// with its own brackets (e.g. pass:[xref:target[label] {ignored}]).
function maskOpaqueInline(text: string): string {
  const spans = /(?<!\\)(?:``.*?``|`[^`]+`|\+\+\+.*?\+\+\+|\$\$.*?\$\$|\bpass:[\w,-]*\[)/g;
  let match, from = 0;
  const parts: string[] = [];
  while ((match = spans.exec(text))) {
    if (match[0].startsWith("pass:")) {
      let depth = 1;
      while (depth && spans.lastIndex < text.length) {
        const char = text[spans.lastIndex++];
        if (char === "\\" && spans.lastIndex < text.length) spans.lastIndex++;
        else if (char === "[") depth++;
        else if (char === "]") depth--;
      }
    }
    parts.push(text.slice(from, match.index), " ".repeat(spans.lastIndex - match.index));
    from = spans.lastIndex;
  }
  if (!from) return text;
  parts.push(text.slice(from));
  return parts.join("");
}

function scanUsages(doc: AsciiDocDocument, text: string, line: number): string {
  text = maskOpaqueInline(text);
  for (const match of text.matchAll(attributeReference)) {
    if (match[0][0] !== "\\") doc.attributeUsages.push({ ...range(line, match.index, match[0].length), name: match[1] });
  }
  return text;
}

function scanInline(doc: AsciiDocDocument, text: string, line: number, seen: Set<string>): void {
  const visible = scanUsages(doc, text, line);
  // Consume whole words and candidate targets, including incomplete ones.
  // Otherwise each hyphen in a-b-c- or colon in a:b:c: retries the suffix.
  if (!visible.includes("[") && !visible.includes("<<")) return;
  const token = /\[\[([^,\s\[\]]+)(?:,([^\[\]]*))?\]\]|<<([^<>,]+)(?:,([^<>]*))?>>|\b([a-zA-Z][\w-]*)(?::([^\s<>\[\]]*)(?:\[((?:\\.|[^\\\[\]])*)\])?)?/g;
  for (const match of visible.matchAll(token)) {
    if (text[match.index - 1] === "\\") continue;
    const [, id, reftext, angle, label, name, target, body] = match;
    if (name && body === undefined) continue;
    const position = range(line, match.index, match[0].length);
    // Tokenize the mask but retain the raw content before ], ]] or >>.
    const masked = reftext ?? label ?? body;
    const end = match.index + match[0].length - (name ? 1 : 2);
    const content = masked === undefined ? undefined : text.slice(end - masked.length, end);
    if (name) doc.macros.push({ ...position, name, target, text: content ?? "", block: false });
    if (angle || name === "xref") {
      doc.xrefs.push({ ...position, target: angle ?? target, text: content, syntax: angle ? "angle" : "macro" });
    } else if (id || name === "anchor") {
      seen.add(id ?? target);
      doc.anchors.push({ ...position, id: id ?? target, reftext: content, kind: "inline", generated: false });
    }
  }
}

function recordMacro(doc: AsciiDocDocument, match: RegExpExecArray, line: number, block: BlockNode, opaque = false): void {
  const [, name, target, text] = match;
  const position = range(line, 0, match[0].length);
  doc.macros.push({ ...position, name, target, text, block: true });
  block.kind = name as BlockKind;
  block.target = target;
  readAttributes(block, text, false);
  if (name === "include") {
    doc.includes.push({ ...position, target, attributes: block.attributes, options: block.options, rawAttributes: text });
  }
  if (!opaque) scanUsages(doc, match[0], line);
}

function readHeader(doc: AsciiDocDocument, line: number): number {
  const { lines, attributes } = doc;
  const title = /^=\s+(.+)$/.exec(lines[line - 1] ?? "");
  if (!title) return line;
  const header: DocumentHeader = { title: title[1].trim(), line, endLine: line };
  doc.header = header;
  attributes.doctitle = header.title;
  scanUsages(doc, lines[line - 1], line++);
  const revision = /^(?:v?\d[^,:]*,\s*|\d{4}-\d{2}-\d{2})/;
  let text = lines[line - 1];
  if (text && !startsBlock(text) && !revision.test(text)) {
    const email = /<([^<>]+)>\s*$/.exec(text);
    header.author = attributes.author = text.slice(0, email?.index).trim();
    if (email) header.email = attributes.email = email[1];
    scanUsages(doc, text, line++);
    text = lines[line - 1];
  }
  if (text && revision.test(text)) {
    header.revision = text;
    const colon = text.indexOf(":");
    const datePart = colon < 0 ? text : text.slice(0, colon);
    const comma = datePart.indexOf(",");
    if (comma >= 0) header.revnumber = attributes.revnumber = datePart.slice(0, comma).trim().replace(/^v/, "");
    header.revdate = attributes.revdate = datePart.slice(comma + 1).trim();
    if (colon >= 0) header.revremark = attributes.revremark = text.slice(colon + 1).trim();
    scanUsages(doc, text, line++);
  }
  header.endLine = line - 1;
  return line;
}

function readEntry(doc: AsciiDocDocument, match: RegExpExecArray, line: number): AttributeEntry {
  const name = match[2].toLowerCase();
  const unset = !!(match[1] || match[3]);
  let endLine = line;
  let piece = match[4] ?? "";
  const parts: string[] = [];
  scanUsages(doc, doc.lines[line - 1], line);
  while (piece.endsWith(" \\") && endLine < doc.lines.length) {
    parts.push(piece.slice(0, -2));
    const next = doc.lines[endLine++];
    scanUsages(doc, next, endLine);
    piece = next.trimStart();
  }
  parts.push(piece);
  const value = parts.join(" ");
  if (unset) delete doc.attributes[name];
  else doc.attributes[name] = value;
  const entry = { name, value, unset, line, endLine };
  doc.attributeEntries.push(entry);
  return entry;
}

const opaqueKinds = new Set<BlockKind>(["listing", "source", "literal", "passthrough", "comment", "frontmatter"]);

function delimitedKind(delimiter: string, style?: string): BlockKind {
  if (style === "source" || style === "listing" || style === "literal" || style === "verse") return style;
  if (style === "pass" || style === "passthrough") return "passthrough";
  if (style && /^(NOTE|TIP|IMPORTANT|WARNING|CAUTION)$/.test(style)) return "admonition";
  return delimiter === "--" ? "open" : delimitedKinds[delimiter[0]];
}

// Consume verbatim fences as a unit, so a container delimiter in their body
// cannot terminate the parent. Include directives still run at preprocess time.
function scanOpaqueBody(doc: AsciiDocDocument, startLine: number, delimiter: string, kind: BlockKind): number {
  let end = startLine + 1;
  while (end <= doc.lines.length && doc.lines[end - 1].trimEnd() !== delimiter) {
    const text = doc.lines[end - 1];
    if (kind === "comment") scanTodos(doc, text, end);
    else if (text.startsWith("include::")) {
      const macro = blockMacro.exec(text);
      if (macro) recordMacro(doc, macro, end, newBlock(end), true);
    }
    end++;
  }
  doc.opaqueLineRanges.push({ startLine, endLine: Math.min(end, doc.lines.length), kind });
  return end;
}

function readDelimited(doc: AsciiDocDocument, block: BlockNode, delimiter: string, seen: Set<string>): void {
  const { lines } = doc;
  block.delimiter = delimiter;
  block.kind = delimitedKind(delimiter, block.style);
  let end = opaqueKinds.has(block.kind) ? scanOpaqueBody(doc, block.line, delimiter, block.kind) : block.line + 1;
  while (end <= lines.length && lines[end - 1].trimEnd() !== delimiter) {
    const text = lines[end - 1];
    if (delimiterLine.test(text)) {
      const fence = text.trimEnd();
      const metadata = metadataLine.exec(lines[end - 2]);
      const nested = newBlock(end);
      if (metadata) readAttributes(nested, metadata[1], true);
      const kind = delimitedKind(fence, nested.style);
      if (opaqueKinds.has(kind)) {
        end = scanOpaqueBody(doc, end, fence, kind) + 1;
        continue;
      }
    } else if (text.startsWith("//")) {
      scanTodos(doc, text, end);
      doc.opaqueLineRanges.push({ startLine: end, endLine: end, kind: "comment" });
    } else {
      const macro = blockMacro.exec(text);
      if (macro) recordMacro(doc, macro, end, newBlock(end));
      else scanInline(doc, text, end, seen);
    }
    end++;
  }
  block.closed = end <= lines.length;
  block.endLine = Math.min(end, lines.length);
  block.content = lines.slice(block.line, end - 1).join("\n");
  if (block.kind === "table") {
    block.table = parseTable(block, lines);
    doc.tables.push(block.table);
  }
}

/** A tolerant, line-oriented parse. Unterminated blocks consume the remaining
 * input and retain closed=false so inspections can offer a precise repair. */
export function parseAsciiDoc(source: string, externalAttributes: Record<string, string> = {}): AsciiDocDocument {
  source = source.replace(/\r\n?/g, "\n");
  const lines = source.split("\n");
  const attributes = stringMap();
  for (const [name, value] of Object.entries(externalAttributes)) attributes[name.toLowerCase()] = value;
  const doc: AsciiDocDocument = {
    source, lines, line: 1, endLine: lines.length, externalAttributes: { ...attributes }, attributes,
    attributeEntries: [], attributeUsages: [], opaqueLineRanges: [],
    sections: [], blocks: [], tables: [], anchors: [], xrefs: [], includes: [], macros: [], todos: [],
  };
  let line = 1;
  if (lines[0] === "---" || lines[0] === "+++") {
    const close = lines.indexOf(lines[0], 1);
    if (close > 0) {
      doc.frontMatter = { line, endLine: close + 1, format: lines[0] === "---" ? "yaml" : "toml", content: lines.slice(1, close).join("\n") };
      doc.opaqueLineRanges.push({ startLine: line, endLine: close + 1, kind: "frontmatter" });
      line = close + 2;
    }
  }
  let headerOpen = true;
  let sectids = !Object.hasOwn(attributes, "sectids!") && !Object.hasOwn(attributes, "!sectids");
  const stack: SectionNode[] = [];
  const seen = new Set<string>();
  const nextId = new Map<string, number>();
  const expansionBudget = { remaining: source.length + 1_048_576 };
  let pending: BlockNode | undefined;
  let anchor: AnchorDef | undefined;
  while (line <= lines.length) {
    const text = lines[line - 1];
    if (!text.trim()) {
      if (doc.header) headerOpen = false;
      pending = anchor = undefined;
      line++;
      continue;
    }
    const entry = attributeEntry.exec(text);
    if (entry) {
      const attribute = readEntry(doc, entry, line);
      if (attribute.name === "sectids") sectids = !attribute.unset;
      if (headerOpen && doc.header) doc.header.endLine = attribute.endLine;
      line = attribute.endLine + 1;
      continue;
    }
    if (headerOpen && !doc.header && !pending && text.startsWith("= ")) {
      const next = readHeader(doc, line);
      if (next !== line) {
        line = next;
        continue;
      }
    }
    const block: BlockNode = pending ?? newBlock(line);
    const explicit = anchorLine.exec(text);
    const metadata = metadataLine.exec(text);
    const title = blockTitle.exec(text);
    if (explicit || metadata || title) {
      pending = block;
      block.metadataLine ??= line;
      const previousId = block.anchorId;
      if (explicit) block.anchorId = explicit[1];
      if (metadata) readAttributes(block, metadata[1], true);
      if (title) block.title = title[1];
      if (block.anchorId && block.anchorId !== previousId) {
        block.anchorLine = line;
        anchor = { ...range(line, 0, text.length), id: block.anchorId, reftext: explicit?.[2] ?? block.attributes.reftext, kind: "block", generated: false };
        doc.anchors.push(anchor);
        seen.add(anchor.id);
      }
      scanUsages(doc, text, line++);
      continue;
    }
    pending = undefined;
    block.line = block.endLine = line;
    const section = heading.exec(text);
    if (section) {
      headerOpen = false;
      const level = section[1].length - 1;
      const suffix = /[ \t]\[\[([^,\s\[\]]+)(?:,([^\[\]]*))?\]\]\s*$/.exec(text);
      const headingText = text.slice(0, suffix?.index);
      const title = headingText.slice(section[1].length).trim();
      if (suffix) {
        anchor = { ...range(line, suffix.index + 1, suffix[0].trim().length), id: suffix[1], reftext: suffix[2], kind: "section", generated: false };
        doc.anchors.push(anchor);
        seen.add(anchor.id);
      }
      while (stack.length && stack.at(-1)!.level >= level) stack.pop()!.endLine = (block.metadataLine ?? line) - 1;
      let id = anchor?.id;
      if (anchor) anchor.kind = "section";
      else if (sectids) {
        const sep = (attributes.idseparator ?? "_")[Symbol.iterator]().next().value ?? "";
        const prefix = attributes.idprefix ?? "_";
        const boundedPrefix = prefix.length <= expansionBudget.remaining ? prefix : "_";
        expansionBudget.remaining -= boundedPrefix.length;
        const base = sectionIdBase(expand(title, attributes, expansionBudget), boundedPrefix, sep);
        id = uniqueSectionId(base, sep, seen, nextId);
        doc.anchors.push({ ...range(line, 0, text.length), id, kind: "section", generated: true });
      }
      const node = { level, title, id, explicitId: !!anchor, reftext: anchor?.reftext, line, endLine: lines.length, metadataLine: block.metadataLine, style: block.style };
      doc.sections.push(node);
      stack.push(node);
      scanInline(doc, headingText, line++, seen);
      anchor = undefined;
      continue;
    }
    anchor = undefined;
    const macro = blockMacro.exec(text);
    const note = admonition.exec(text);
    const list = listItem(text, line);
    if (delimiterLine.test(text)) readDelimited(doc, block, text.trimEnd(), seen);
    else if (text.startsWith("//")) {
      block.kind = "comment";
      scanTodos(doc, text, line);
    } else if (macro) recordMacro(doc, macro, line, block);
    else if (breaks.test(text)) block.kind = text.startsWith("<") ? "page-break" : "thematic-break";
    else if (list) {
      block.kind = list.kind;
      block.items = [list.item];
      scanInline(doc, text, line, seen);
      while (block.endLine < lines.length) {
        const next = lines[block.endLine];
        const child = listItem(next, block.endLine + 1);
        if (child?.kind !== list.kind) break;
        block.items.push(child.item);
        scanInline(doc, next, ++block.endLine, seen);
      }
    } else {
      if (note) {
        block.kind = "admonition";
        block.style = note[1];
      } else if (block.style === "source" || block.style === "listing" || block.style === "literal") block.kind = block.style;
      else if (/^\s/.test(text)) block.kind = "literal";
      while (block.endLine < lines.length && !startsBlock(lines[block.endLine])) block.endLine++;
      if (block.kind === "paragraph" || block.kind === "admonition") {
        for (let n = line; n <= block.endLine; n++) scanInline(doc, lines[n - 1], n, seen);
      }
    }
    if (!block.delimiter) {
      if (opaqueKinds.has(block.kind)) doc.opaqueLineRanges.push({ startLine: line, endLine: block.endLine, kind: block.kind });
      block.content = lines.slice(line - 1, block.endLine).join("\n");
      if (note) block.content = block.content.slice(text.length - note[2].length);
    }
    if (block.kind !== "comment") headerOpen = false;
    doc.blocks.push(block);
    line = block.endLine + 1;
  }
  return doc;
}

export function buildOutline(doc: AsciiDocDocument): OutlineNode[] {
  const entries: OutlineNode[] = [];
  const attached = new Set<number>();
  for (const section of doc.sections) {
    entries.push({
      id: `section:${section.line}`, kind: "section", title: section.title, level: section.level,
      line: section.line, endLine: section.endLine, anchorId: section.id, blockStyle: section.style, children: [],
    });
  }
  for (const block of doc.blocks) {
    const kind = block.kind === "image" || block.kind === "include" ? block.kind : "block";
    if (kind === "block" && !block.title && !block.anchorId && !block.delimiter && !block.style) continue;
    if (block.kind === "comment") continue;
    if (block.anchorLine) attached.add(block.anchorLine);
    entries.push({
      id: `${kind}:${block.line}`, kind, level: 0, line: block.line, endLine: block.endLine,
      title: block.title || block.target || block.anchorId || block.language || block.style || block.kind,
      anchorId: block.anchorId, blockStyle: block.style ?? block.kind, target: block.target, children: [],
    });
  }
  for (const anchor of doc.anchors) {
    if (anchor.kind === "section" || attached.has(anchor.line)) continue;
    entries.push({
      id: `anchor:${anchor.line}:${anchor.column}`, kind: "anchor", title: anchor.reftext || anchor.id,
      anchorId: anchor.id, level: 0, line: anchor.line, endLine: anchor.endLine, children: [],
    });
  }
  entries.sort((a, b) => a.line - b.line);
  const roots: OutlineNode[] = [];
  const stack: OutlineNode[] = [];
  for (const node of entries) {
    while (stack.length && stack.at(-1)!.endLine < node.line) stack.pop();
    const parent = stack.at(-1);
    if (node.kind !== "section") node.level = (parent?.level ?? 0) + 1;
    (parent?.children ?? roots).push(node);
    if (node.kind === "section") stack.push(node);
  }
  return roots;
}

export function getBreadcrumbsAtLine(doc: AsciiDocDocument, line: number): BreadcrumbItem[] {
  return getBreadcrumbsFromOutline(buildOutline(doc), line);
}

export function getBreadcrumbsFromOutline(outline: readonly OutlineNode[], line: number): BreadcrumbItem[] {
  const path: BreadcrumbItem[] = [];
  let nodes = outline;
  while (nodes.length) {
    const current = nodes.find(node => node.line <= line && line <= node.endLine);
    if (!current) break;
    const { children, ...item } = current;
    path.push(item);
    nodes = children;
  }
  return path;
}
