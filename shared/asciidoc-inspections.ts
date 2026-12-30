import {
  BUILTIN_ATTRIBUTES, parseAntoraResourceId, parseAsciiDoc, resolveAttributes,
  type AsciiDocDocument,
} from "./asciidoc-ast.ts";
import type { AntoraContext, Diagnostic, QuickFix } from "./contracts.ts";

function rule<Id extends string>(id: Id, displayName: string, description: string,
  defaultSeverity: Diagnostic["severity"] = "warning", defaultEnabled = true) {
  return { id, displayName, description, defaultSeverity, defaultEnabled };
}

export const INSPECTION_CATALOG = [
  rule("AsciiDocHeadingStyle", "Heading style", "Use a single-line AsciiDoc heading with leading equals signs."),
  rule("AsciiDocPageBreak", "Page break", "Write a page break as <<<."),
  rule("AsciiDocHorizontalRule", "Horizontal rule", "Write a thematic break as three apostrophes."),
  rule("AsciiDocAttributeContinuation", "Attribute continuation", "Continue an attribute value with a space and a backslash."),
  rule("AsciiDocListingStyle", "Listing style", "Use listing delimiters (----) for source code."),
  rule("AsciiDocAnchorWithoutId", "Empty anchor", "An anchor must have an ID."),
  rule("AsciiDocLinkResolve", "Unresolved reference", "The referenced anchor or resource cannot be found.", "error"),
  rule("AsciiDocReferencePattern", "Invalid reference ID", "Use a valid AsciiDoc ID without spaces or reserved characters.", "error"),
  rule("AsciiDocDescriptionLength", "Description length", "Keep the page description to 155 characters or fewer."),
  rule("AsciiDocDescriptionExists", "Missing description", "Add a :description: attribute to this Antora page.", "warning", false),
  rule("AsciiDocXrefWithFileExtension", "Missing page extension", "Include the .adoc extension in Antora page references."),
  rule("AsciiDocXrefWithNaturalCrossReference", "Natural cross reference", "Reference the section ID instead of its title."),
  rule("AsciiDocXrefToPageAlias", "Reference to a page alias", "Reference the canonical page instead of its alias."),
  rule("AsciiDocInterDocumentShorthandXref", "Inter-document shorthand", "Use the xref macro for references to another document."),
  rule("AsciiDocBlockMacroShouldBeInlineMacro", "Inline macro syntax", "Use one colon for an inline macro."),
  rule("AsciiDocInlineMacroShouldBeBlockOrPreprocessorMacro", "Block macro syntax", "Use two colons for a block or preprocessor macro."),
  rule("AsciiDocAttributeShouldBeDefined", "Undefined attribute", "Define the attribute before referencing it."),
  rule("AsciiDocObsoletePassthrough", "Obsolete passthrough", "Replace double-dollar passthroughs with triple plus signs."),
  rule("AsciiDocUnresolvedAntoraModule", "Unknown Antora module", "The referenced Antora component or module cannot be found.", "error"),
] as const;

type RuleId = typeof INSPECTION_CATALOG[number]["id"];
const rules = new Map(INSPECTION_CATALOG.map(entry => [entry.id, entry]));
type Names = ReadonlySet<string> | readonly string[];
type Attributes = Readonly<Record<string, string>>;

/** Omit an index when unavailable. An explicitly empty index means nothing resolves. */
export interface InspectionContext {
  filePath?: string;
  disabledInspections?: Names;
  enabledInspections?: Names;
  includeSuppressed?: boolean;
  knownAnchors?: Names;
  workspaceFiles?: Names;
  inactiveLines?: ReadonlySet<number>;
  fileAnchors?: ReadonlyMap<string, ReadonlySet<string>> | Record<string, Names>;
  configAttributes?: Attributes;
  customAttributes?: Attributes;
  isAntora?: boolean;
  antoraContext?: Partial<AntoraContext>;
  antoraAttributes?: Attributes;
  antoraPages?: Names;
  pageAliases?: Attributes | ReadonlyMap<string, string>;
  antoraComponents?: readonly { name: string; version?: string; modules: Names }[];
}

// The RPC uses 1-based lines and 0-based UTF-16 columns, with an exclusive end.
function edit(title: string, line: number, startCol: number, endCol: number, replacement: string, endLine = line): QuickFix {
  return { title, startLine: line, startCol, endLine, endCol, replacement };
}

export function createSuppressLineQuickFix(ruleId: string, line: number): QuickFix {
  return edit("Suppress for this line", line, 0, 0, `// suppress inspection "${ruleId}"\n`);
}

export function createSuppressFileQuickFix(ruleId: string): QuickFix {
  return edit("Suppress for whole file", 1, 0, 0, `// suppress inspection "${ruleId}" for whole file\n`);
}

export function applyQuickFix(source: string, fix: QuickFix): string {
  const lines = source.split(/\r\n?|\n/);
  const { startLine, startCol, endLine, endCol } = fix;
  if (![startLine, startCol, endLine, endCol].every(Number.isInteger) || startLine < 1 || endLine < startLine
    || endLine > lines.length || startCol < 0 || endCol < 0 || startCol > lines[startLine - 1].length
    || endCol > lines[endLine - 1].length || (startLine === endLine && startCol > endCol)) {
    throw new RangeError("Invalid AsciiDoc quick fix range");
  }
  // Keep even mixed line endings outside the edit intact.
  let offset = 0;
  let start = 0;
  for (let n = 1; n <= endLine; n++) {
    if (n === startLine) start = offset + startCol;
    if (n === endLine) break;
    offset += lines[n - 1].length;
    offset += source.startsWith("\r\n", offset) ? 2 : 1;
  }
  const eol = /\r\n?|\n/.exec(source)?.[0] ?? "\n";
  return source.slice(0, start) + fix.replacement.replace(/\r\n?|\n/g, eol) + source.slice(offset + endCol);
}

export interface Suppressions {
  wholeFile: Set<string>;
  lines: Map<number, Set<string>>;
}

function readSuppression(result: Suppressions, text: string, line: number): void {
  const directive = /^\s*\/\/\s*suppress inspection\s+("[\w.-]+"(?:\s*,\s*"[\w.-]+")*)(\s+for whole file)?\s*$/.exec(text);
  if (!directive) return;
  const [, list, wholeFile] = directive;
  const ids = wholeFile ? result.wholeFile : new Set<string>();
  for (const match of list.matchAll(/"([\w.-]+)"/g)) ids.add(match[1]);
  if (!wholeFile) result.lines.set(line + 1, ids);
}

export function parseSuppressions(source: string): Suppressions {
  return scanStructure(parseAsciiDoc(source)).suppressions;
}

const delimiter = /^(?:-{4,}|\.{4,}|={4,}|\*{4,}|_{4,}|--|\+{4,}|\/{4,}|[|!,:]={3,})$/;
const opaque = new Set(["source", "listing", "literal", "pass", "passthrough", "comment"]);

/** Markdown fences and underlined titles are not AST nodes. In particular, a
 * title underline can look like an unclosed listing to the regular parser.
 * Walk boundaries in source order so those constructs cannot hide later lines. */
function scanStructure(doc: AsciiDocDocument) {
  const { lines } = doc;
  const suppressions: Suppressions = { wholeFile: new Set(), lines: new Map() };
  const ignored = new Set<number>();
  const enclosed = new Set<number>();
  const listings: QuickFix[] = [];
  const headings: QuickFix[] = [];
  const blocks = new Map(doc.blocks.map(block => [block.line, block]));
  const stack: string[] = [];
  const last = new Map<string, number>();
  for (const [index, raw] of lines.entries()) {
    const text = raw.trimEnd();
    if (delimiter.test(text)) last.set(text, index + 1);
  }
  const front = doc.frontMatter?.endLine ?? 0;
  for (let n = 1; n <= front; n++) ignored.add(n);
  for (let line = front + 1; line <= lines.length; line++) {
    const text = lines[line - 1].trimEnd();
    if (stack.length) enclosed.add(line);
    if (text === stack.at(-1)) {
      stack.pop();
      ignored.add(line);
      continue;
    }
    const fence = /^(`{3,})\s*([^\s`]*)/.exec(text);
    const block = blocks.get(line);
    const style = block?.style ?? /^\[([\w-]+)[,\]]/.exec(lines[line - 2] ?? "")?.[1];
    const sourceOpen = text === "--" && style === "source";
    if (fence || delimiter.test(text)) {
      if (!fence && !/^[-.+/]{4,}$/.test(text) && !opaque.has(style ?? "")) {
        stack.push(text);
        ignored.add(line);
        continue;
      }
      const closing = fence?.[1] ?? text;
      let end = line + 1;
      while (end <= lines.length && lines[end - 1].trimEnd() !== closing) end++;
      const closed = end <= lines.length;
      if (!closed) end = lines.length;
      if (fence || sourceOpen) {
        // A wire quick fix is a single contiguous edit: change both delimiters atomically.
        const language = fence?.[2];
        const header = fence ? `[source${language ? "," + language : ""}]\n` : "";
        const body = lines.slice(line, end - Number(closed));
        const replacement = [header + "----", ...body, "----"].join("\n");
        listings.push(edit("Convert to a source listing", line, 0, lines[end - 1].length, replacement, end));
      }
      for (let n = line; n <= end; n++) ignored.add(n);
      line = end;
      continue;
    }
    if (text.trimStart().startsWith("//")) {
      readSuppression(suppressions, text, line);
      ignored.add(line);
      continue;
    }
    if (block && !block.delimiter && (opaque.has(block.kind) || opaque.has(block.style ?? ""))) {
      for (let n = line; n <= block.endLine; n++) ignored.add(n);
      line = block.endLine;
      continue;
    }
    const next = lines[line]?.trimEnd();
    if (next && /^([=~^+\-])\1{2,}$/.test(next) && (last.get(next) ?? 0) <= line + 1
      && !/^[\s:=#\[.]/.test(text) && /[\p{L}\p{N}]/u.test(text) && Math.abs([...text].length - next.length) <= 1) {
      const level = "=-~^+".indexOf(next[0]) + 1;
      headings.push(edit("Convert underlined heading", line, 0, lines[line].length, `${"=".repeat(level)} ${text}`, line + 1));
      ignored.add(++line);
    }
  }
  return { ignored, enclosed, suppressions, listings, headings };
}

// Rebuild semantic indexes only if non-AsciiDoc syntax affected the parse.
// Preserve line numbers, external attributes and the original text for edits.
function semanticDocument(doc: AsciiDocDocument, headings: QuickFix[], listings: QuickFix[]): AsciiDocDocument {
  if (!headings.length && !listings.length) return doc;
  const lines = doc.lines.slice();
  for (const fix of headings) {
    lines[fix.startLine - 1] = fix.replacement;
    lines[fix.endLine - 1] = "";
  }
  for (const fix of listings) lines.fill("", fix.startLine - 1, fix.endLine);
  const external = { ...doc.attributes };
  for (const entry of doc.attributeEntries) delete external[entry.name];
  return parseAsciiDoc(lines.join("\n"), external);
}

type Report = (id: RuleId, line: number, start: number, end: number, fix?: QuickFix, message?: string) => void;

function inspectIds(text: string, line: number, report: Report): void {
  function check(id: string, start: number, from: number, to: number) {
    if (!id.trim()) {
      report("AsciiDocAnchorWithoutId", line, from, to);
    } else if (!/^[\p{L}_:][\p{L}\p{M}\p{N}_.:-]*$/u.test(id)) {
      const cleaned = id.replace(/[^\p{L}\p{M}\p{N}_.:-]+/gu, "_").replace(/^(?![\p{L}_:])/u, "_");
      report("AsciiDocReferencePattern", line, start, start + id.length,
        edit(`Use ID '${cleaned}'`, line, start, start + id.length, cleaned));
    }
  }
  for (const m of text.matchAll(/(?<!\\)\[\[([^,\[\]]*)(?:,[^\[\]]*)?\]\]/g)) {
    check(m[1], m.index + 2, m.index, m.index + m[0].length);
  }
  const shorthand = /^\[([\w.-]*#)([^,.%\]]*)[,.%\]]/.exec(text);
  if (shorthand) check(shorthand[2], 1 + shorthand[1].length, 0, shorthand[0].length);
  if (/^\[(?!\[)/.test(text)) {
    const named = /(?:\[|,)\s*id\s*=\s*(["']?)([^"',\]]*)\1(?=[,\]])/.exec(text);
    if (named) check(named[2], named.index + named[0].length - named[1].length - named[2].length, named.index, named.index + named[0].length);
  }
}

function inspectSyntax(text: string, line: number, enclosed: boolean, report: Report): void {
  const heading = /^(#{1,6})(?=\s+\S)/.exec(text);
  if (heading) report("AsciiDocHeadingStyle", line, 0, heading[1].length,
    edit("Convert Markdown heading", line, 0, heading[1].length, "=".repeat(heading[1].length)));
  const trimmed = text.trimEnd();
  if (trimmed !== "<<<" && /^<(?:\s*<){2,}$/.test(trimmed)) {
    report("AsciiDocPageBreak", line, 0, trimmed.length, edit("Use <<<", line, 0, trimmed.length, "<<<"));
  }
  if (!enclosed && /^(?:---|\*\*\*|___)$/.test(trimmed)) {
    report("AsciiDocHorizontalRule", line, 0, trimmed.length, edit("Use '''", line, 0, trimmed.length, "'''"));
  }
  if (/^:[\p{L}\p{N}_.-]+:.* \+$/u.test(trimmed)) {
    report("AsciiDocAttributeContinuation", line, trimmed.length - 1, trimmed.length,
      edit("Use a backslash continuation", line, trimmed.length - 1, text.length, "\\"));
  }
  if (!text.includes("[")) return;
  const single = /^(include|ifdef|ifndef|ifeval|endif|toc):(?!:)[^\[]*\[/.exec(text);
  if (single) {
    const start = single[1].length;
    report("AsciiDocInlineMacroShouldBeBlockOrPreprocessorMacro", line, start, start + 1,
      edit("Use a block macro", line, start, start + 1, "::"));
  }
  for (const m of text.matchAll(/(?<!\\)\b(kbd|btn|menu|footnote|pass|xref)::[^\s\[]*(\[)?/g)) {
    if (!m[2]) continue;
    const start = m.index + m[1].length;
    report("AsciiDocBlockMacroShouldBeInlineMacro", line, start, start + 2,
      edit("Use an inline macro", line, start, start + 2, ":"));
  }
  inspectIds(text, line, report);
}

// Mask opaque spans without changing offsets for subsequent inline checks.
function maskInline(text: string, line: number, report: Report): string {
  return text.replace(/(?<!\\)(?:\+\+\+.*?\+\+\+|\$\$.*?\$\$|`[^`]+`|\bpass:[\w,-]*\[[^\]]*\])/g,
    (match, start: number) => {
      if (match.startsWith("$$")) {
        report("AsciiDocObsoletePassthrough", line, start, start + match.length,
          edit("Use a triple-plus passthrough", line, start, start + match.length, `+++${match.slice(2, -2)}+++`));
      }
      return "\uFFFC".repeat(match.length);
    });
}

function asSet(names?: Names): ReadonlySet<string> | undefined {
  return names && ("has" in names ? names : new Set(names));
}

function normalizePath(path: string): string {
  const parts: string[] = [];
  for (const part of path.replaceAll("\\", "/").split("/")) {
    if (!part || part === ".") continue;
    if (part === ".." && parts.length && parts.at(-1) !== "..") parts.pop();
    else parts.push(part);
  }
  return (path.startsWith("/") ? "/" : "") + parts.join("/");
}

function referenceChecker(doc: AsciiDocDocument, context: InspectionContext, attributes: Attributes,
  antora: boolean, ignored: Set<number>, report: Report) {
  const anchors = new Set(context.knownAnchors);
  for (const anchor of doc.anchors) if (!ignored.has(anchor.line)) anchors.add(anchor.id);
  const titles = new Map<string, string>();
  for (const section of doc.sections) {
    if (section.id && !ignored.has(section.line) && !titles.has(section.title)) titles.set(section.title, section.id);
  }
  const pages = asSet(context.antoraPages);
  const files = asSet(context.workspaceFiles);
  const optionalIncludes = new Set(doc.includes.filter(include => include.options.includes("optional")).map(include => include.line));
  const fileAnchors: ReadonlyMap<string, ReadonlySet<string>> | undefined = context.fileAnchors && (
    context.fileAnchors instanceof Map ? context.fileAnchors :
      new Map(Object.entries(context.fileAnchors).map(([path, ids]) => [path, asSet(ids)!]))
  );
  const aliases = context.pageAliases instanceof Map ? context.pageAliases : new Map(Object.entries(context.pageAliases ?? {}));
  const directory = context.filePath?.replaceAll("\\", "/").replace(/[^/]*$/, "") ?? "";
  const components = new Map<string, Set<string>>();
  const allModules = new Set<string>();
  for (const component of context.antoraComponents ?? []) {
    const modules = components.get(component.name) ?? new Set<string>();
    for (const name of component.modules) {
      modules.add(name);
      allModules.add(name);
    }
    components.set(component.name, modules);
    if (component.version) components.set(`${component.version}@${component.name}`, new Set(component.modules));
  }

  return function check(text: string, line: number) {
    if (!text.includes("<<") && !text.includes("[")) return;
    // Consume incomplete macro targets too, rather than retrying their suffixes.
    for (const m of text.matchAll(/(?<!\\)(?:<<([^<>,]+)(?:,([^<>]*))?>>|\b(xref:|include::|image::?)(?!:)([^\[\]<>]+)(\[)?)/g)) {
      const angle = m[1] !== undefined;
      if (!angle && !m[5]) continue;
      const raw = angle ? m[1] : m[4];
      const kind = angle ? "xref" : m[3].split(":")[0];
      if (kind === "include" && optionalIncludes.has(line)) continue;
      const start = m.index + (angle ? 2 : m[3].length);
      const end = start + raw.length;
      const target = resolveAttributes(raw, attributes);
      if (!target || /^(?:[a-z][\w+.-]*:\/\/|mailto:|data:|\/\/)/i.test(target) || target.includes("{")) continue;
      const hash = target.indexOf("#");
      const path = hash < 0 ? target : target.slice(0, hash);
      const fragment = target.slice(path.length);
      const unresolved = () => report("AsciiDocLinkResolve", line, start, end, undefined, `Cannot resolve '${raw}'.`);
      if (kind === "xref") {
        if (angle && /\.adoc$/i.test(path)) {
          const to = m.index + m[0].length;
          report("AsciiDocInterDocumentShorthandXref", line, m.index, to,
            edit("Use an xref macro", line, m.index, to, `xref:${raw}[${m[2] ?? ""}]`));
        }
        const local = !path || (hash < 0 && !/[/:$]/.test(path) && !/\.(?:adoc|asciidoc|asc|ad)$/i.test(path));
        const id = path || fragment.slice(1);
        if (local && (!id || anchors.has(id))) continue;
        const sectionId = local && titles.get(id);
        if (local && /[\p{Lu}\s]/u.test(id) && (sectionId || angle || !path || !antora || /\s/.test(id))) {
          report("AsciiDocXrefWithNaturalCrossReference", line, start, end, sectionId
            ? edit(`Use section ID '${sectionId}'`, line, start, end, (path ? "" : "#") + sectionId) : undefined);
          if (sectionId) continue;
        }
        if (!path || (local && (angle || !antora))) {
          if (context.knownAnchors) unresolved();
          continue;
        }
      }
      const resource = antora && parseAntoraResourceId(target);
      const page = resource && (!resource.family || resource.family === "page") && kind === "xref";
      const missingExtension = page && !/\.adoc$/i.test(path);
      const fullPath = missingExtension ? `${path}.adoc` : path;
      if (missingExtension && !angle) {
        const at = raw.includes("#") ? start + raw.indexOf("#") : end;
        report("AsciiDocXrefWithFileExtension", line, start, at, edit("Append .adoc", line, at, at, ".adoc"));
      }
      if (resource && kind !== "image" && context.antoraComponents && (resource.component || resource.module)) {
        const name = resource.component ?? context.antoraContext?.componentName;
        const key = resource.version && name ? `${resource.version}@${name}` : name;
        const module = resource.module ?? "ROOT";
        const known = key ? components.get(key)?.has(module) : allModules.has(module);
        if (!known) {
          report("AsciiDocUnresolvedAntoraModule", line, start, end, undefined,
            `Unknown Antora component or module '${key ? key + ":" : ""}${module}'.`);
          continue;
        }
      }
      if (page && !angle) {
        const canonical = aliases.get(path) ?? aliases.get(fullPath);
        if (canonical !== undefined) {
          report("AsciiDocXrefToPageAlias", line, start, end,
            edit(`Reference '${canonical}'`, line, start, end, canonical + fragment));
          continue;
        }
      }
      const checkFragment = kind === "xref" && fragment.length > 1 && fileAnchors;
      if (!checkFragment && !files && !(page && pages)) continue;
      const relative = kind === "image" && attributes.imagesdir ? `${attributes.imagesdir}/${path}` : fullPath;
      const candidates = [normalizePath(directory + relative), normalizePath(relative), fullPath, path];
      const missing = page && pages ? !pages.has(path) && !pages.has(fullPath)
        : files && !candidates.some(name => files.has(name));
      if (missing) unresolved();
      else if (checkFragment) {
        for (const name of candidates) {
          const ids = fileAnchors.get(name);
          if (!ids) continue;
          if (!ids.has(fragment.slice(1))) unresolved();
          break;
        }
      }
    }
  };
}

export function runInspections(doc: AsciiDocDocument, source: string, context: InspectionContext = {}): Diagnostic[] {
  if (doc.source !== source && doc.source !== source.replace(/\r\n?/g, "\n")) doc = parseAsciiDoc(source);
  const { lines } = doc;
  const { ignored, enclosed, headings, listings, suppressions } = scanStructure(doc);
  doc = semanticDocument(doc, headings, listings);
  const disabled = asSet(context.disabledInspections);
  const enabled = asSet(context.enabledInspections);
  const diagnostics: Diagnostic[] = [];
  const report: Report = (ruleId, line, column, endColumn, fix, message) => {
    const entry = rules.get(ruleId)!;
    if (disabled?.has(ruleId) || (!entry.defaultEnabled && !enabled?.has(ruleId))) return;
    const suppressed = suppressions.wholeFile.has(ruleId) || suppressions.lines.get(line)?.has(ruleId);
    if (suppressed && !context.includeSuppressed) return;
    diagnostics.push({ ruleId, severity: entry.defaultSeverity, message: message ?? entry.description,
      line, column, endColumn, quickFixes: fix ? [fix] : [],
      ...(context.filePath && { filePath: context.filePath }), ...(suppressed && { suppressed: true }) });
  };
  for (const fix of headings) report("AsciiDocHeadingStyle", fix.startLine, 0, lines[fix.startLine - 1].length, fix);
  for (const fix of listings) report("AsciiDocListingStyle", fix.startLine, 0, lines[fix.startLine - 1].length, fix);

  const antora = context.isAntora ?? context.antoraContext?.isAntora
    ?? !!(context.antoraPages || context.antoraComponents || context.pageAliases);
  const attributes: Record<string, string> = Object.create(null);
  for (const source of [context.configAttributes, context.antoraContext?.attributes, context.antoraAttributes, doc.attributes, context.customAttributes]) {
    if (source) for (const [name, value] of Object.entries(source)) attributes[name.toLowerCase()] = value;
  }
  const checkReferences = referenceChecker(doc, context, attributes, antora, ignored, report);
  let description = false;
  for (const entry of doc.attributeEntries) {
    if (entry.name !== "description" || ignored.has(entry.line)) continue;
    description = !entry.unset;
    if (description && [...entry.value].length > 155) {
      report("AsciiDocDescriptionLength", entry.line, 0, lines[entry.line - 1].length);
    }
  }
  const family = context.antoraContext?.family;
  if (antora && (!family || family === "page" || family === "pages") && !description) {
    const line = doc.header?.line ?? Math.min((doc.frontMatter?.endLine ?? 0) + 1, lines.length);
    report("AsciiDocDescriptionExists", line, 0, lines[line - 1].length);
  }
  for (let line = 1; line <= lines.length; line++) {
    if (ignored.has(line)) continue;
    const text = maskInline(lines[line - 1], line, report);
    inspectSyntax(text, line, enclosed.has(line), report);
    if (context.inactiveLines?.has(line)) continue;
    checkReferences(text, line);
    for (const m of text.matchAll(/(?<!\\)\{([\p{L}\p{N}_][\p{L}\p{N}_.-]*)\}/gu)) {
      const name = m[1].toLowerCase();
      if (!BUILTIN_ATTRIBUTES.has(name) && !Object.hasOwn(attributes, name)) {
        report("AsciiDocAttributeShouldBeDefined", line, m.index, m.index + m[0].length, undefined, `Undefined attribute '${m[1]}'.`);
      }
    }
  }
  return diagnostics.sort((a, b) => a.line - b.line || a.column - b.column);
}
