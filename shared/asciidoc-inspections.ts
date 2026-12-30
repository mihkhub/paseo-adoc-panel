import {
  BUILTIN_ATTRIBUTES, getOpaqueLineRanges, parseAntoraResourceId, parseAsciiDoc, replayAttributesToLine,
  resolveAttributes, selectListingDelimiter, type AsciiDocDocument,
} from "./asciidoc-ast.ts";
import type { AntoraContext, Diagnostic, QuickFix } from "./contracts.ts";

export type InspectionCategory = "structure" | "attributes" | "references" | "macros";
export const INSPECTION_CATEGORIES = [
  { id: "structure", label: "Structure & Formatting" },
  { id: "attributes", label: "Attributes & Descriptions" },
  { id: "references", label: "Anchors, Links & Antora" },
  { id: "macros", label: "Macros & Passthroughs" },
] as const;

function rule<Id extends string>(category: InspectionCategory, id: Id, displayName: string, description: string,
  defaultSeverity: Diagnostic["severity"] = "warning", defaultEnabled = true) {
  return { id, displayName, description, defaultSeverity, defaultEnabled, category };
}

export const INSPECTION_CATALOG = [
  rule("structure", "AsciiDocHeadingStyle", "Heading style", "Use a single-line AsciiDoc heading with leading equals signs."),
  rule("structure", "AsciiDocPageBreak", "Page break", "Write a page break as <<<."),
  rule("structure", "AsciiDocHorizontalRule", "Horizontal rule", "Write a thematic break as three apostrophes."),
  rule("attributes", "AsciiDocAttributeContinuation", "Attribute continuation", "Continue an attribute value with a space and a backslash."),
  rule("structure", "AsciiDocListingStyle", "Listing style", "Use listing delimiters (----) for source code."),
  rule("references", "AsciiDocAnchorWithoutId", "Empty anchor", "An anchor must have an ID."),
  rule("references", "AsciiDocLinkResolve", "Unresolved reference", "The referenced anchor or resource cannot be found.", "error"),
  rule("references", "AsciiDocReferencePattern", "Invalid reference ID", "Use a valid AsciiDoc ID without spaces or reserved characters.", "error"),
  rule("attributes", "AsciiDocDescriptionLength", "Description length", "Keep the page description to 155 characters or fewer."),
  rule("attributes", "AsciiDocDescriptionExists", "Missing description", "Add a :description: attribute to this Antora page.", "warning", false),
  rule("references", "AsciiDocXrefWithFileExtension", "Missing page extension", "Include the .adoc extension in Antora page references."),
  rule("references", "AsciiDocXrefWithNaturalCrossReference", "Natural cross reference", "Reference the section ID instead of its title."),
  rule("references", "AsciiDocXrefToPageAlias", "Reference to a page alias", "Reference the canonical page instead of its alias."),
  rule("references", "AsciiDocInterDocumentShorthandXref", "Inter-document shorthand", "Use the xref macro for references to another document."),
  rule("macros", "AsciiDocBlockMacroShouldBeInlineMacro", "Inline macro syntax", "Use one colon for an inline macro."),
  rule("macros", "AsciiDocInlineMacroShouldBeBlockOrPreprocessorMacro", "Block macro syntax", "Use two colons for a block or preprocessor macro."),
  rule("attributes", "AsciiDocAttributeShouldBeDefined", "Undefined attribute", "Define the attribute before referencing it."),
  rule("macros", "AsciiDocObsoletePassthrough", "Obsolete passthrough", "Replace double-dollar passthroughs with triple plus signs."),
  rule("references", "AsciiDocUnresolvedAntoraModule", "Unknown Antora module", "The referenced Antora component or module cannot be found.", "error"),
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

export function createSuppressFileQuickFix(ruleId: string, source?: string | AsciiDocDocument): QuickFix {
  const doc = typeof source === "string" ? parseAsciiDoc(source) : source;
  const after = doc?.frontMatter?.endLine ?? 0;
  const directive = `// suppress inspection "${ruleId}" for whole file\n`;
  if (doc && after === doc.lines.length) {
    const end = doc.lines[after - 1].length;
    return edit("Suppress for whole file", after, end, end, "\n" + directive);
  }
  return edit("Suppress for whole file", after + 1, 0, 0, directive);
}

export function applyQuickFix(source: string, fix: QuickFix): string {
  // Callers that construct a suppression before loading the document still
  // need to preserve its front matter when the edit is finally applied.
  if (fix.startLine === 1 && fix.endLine === 1 && !fix.startCol && !fix.endCol && /^(?:---|\+\+\+)[\r\n]/.test(source)) {
    const id = /^\/\/ suppress inspection "([\w.-]+)" for whole file\n$/.exec(fix.replacement)?.[1];
    if (id) fix = createSuppressFileQuickFix(id, source);
  }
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

/** Markdown fences and underlined titles are not AST nodes. Skip verbatim
 * ranges as units: an underline or Markdown fence can itself consume an AST
 * opener, in which case its apparent body must not hide later prose. */
function scanStructure(original: AsciiDocDocument) {
  const { lines } = original;
  const suppressions: Suppressions = { wholeFile: new Set(), lines: new Map() };
  const ignored = new Set<number>();
  const enclosed = new Set<number>();
  const listings: QuickFix[] = [];
  const headings: QuickFix[] = [];
  const ranges = new Map(getOpaqueLineRanges(original).map(r => [r.startLine, r.endLine]));
  const last = new Map<string, number>();
  for (const [index, raw] of lines.entries()) {
    const text = raw.trimEnd();
    if (/^([=~^+\-])\1{2,}$/.test(text)) last.set(text, index + 1);
  }
  function listing(line: number, end: number, closed: boolean, header: string) {
    const body = lines.slice(line, end - Number(closed));
    const marker = selectListingDelimiter(body.join("\n"));
    const replacement = [header + marker, ...body, marker].join("\n");
    listings.push(edit("Convert to a source listing", line, 0, lines[end - 1].length, replacement, end));
  }
  for (let line = 1; line <= lines.length; line++) {
    const rangeEnd = ranges.get(line);
    if (rangeEnd) { line = rangeEnd; continue; }
    const text = lines[line - 1].trimEnd();
    const fence = /^(`{3,})\s*([^\s`]*)/.exec(text);
    if (fence) {
      let end = line + 1;
      while (end <= lines.length && lines[end - 1].trimEnd() !== fence[1]) end++;
      listing(line, Math.min(end, lines.length), end <= lines.length, `[source${fence[2] ? "," + fence[2] : ""}]\n`);
      line = end;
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
  const doc = semanticDocument(original, headings, listings);
  for (const fix of listings) for (let n = fix.startLine; n <= fix.endLine; n++) ignored.add(n);
  for (const { kind, startLine, endLine } of getOpaqueLineRanges(doc)) {
    if (kind === "comment" && startLine === endLine) readSuppression(suppressions, lines[startLine - 1], startLine);
    if (kind === "source" && lines[startLine - 1].trimEnd() === "--") {
      listing(startLine, endLine, endLine > startLine && lines[endLine - 1].trimEnd() === "--", "");
    }
    for (let n = startLine; n <= endLine; n++) ignored.add(n);
  }
  for (const block of doc.blocks) {
    if (block.delimiter) for (let n = block.line; n <= block.endLine; n++) enclosed.add(n);
  }
  return { doc, ignored, enclosed, suppressions, listings, headings };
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
  return parseAsciiDoc(lines.join("\n"), doc.externalAttributes);
}

type Report = (id: RuleId, line: number, start: number, end: number, fix?: QuickFix, message?: string) => void;

function inspectIds(text: string, original: string, line: number, report: Report): void {
  function check(mask: string, start: number, from: number, to: number) {
    const id = original.slice(start, start + mask.length);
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

function inspectSyntax(text: string, original: string, line: number, enclosed: boolean, report: Report): void {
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
  inspectIds(text, original, line, report);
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

  return function check(text: string, original: string, line: number) {
    if (!text.includes("<<") && !text.includes("[")) return;
    // Consume incomplete macro targets too, rather than retrying their suffixes.
    for (const m of text.matchAll(/(?<!\\)(?:<<([^<>,]+)(?:,([^<>]*))?>>|\b(xref:|include::|image::?)(?!:)([^\[\]<>]+)(\[)?)/g)) {
      const angle = m[1] !== undefined;
      if (!angle && !m[5]) continue;
      const kind = angle ? "xref" : m[3].split(":")[0];
      if (kind === "include" && optionalIncludes.has(line)) continue;
      const start = m.index + (angle ? 2 : m[3].length);
      const end = start + (angle ? m[1] : m[4]).length;
      const raw = original.slice(start, end);
      const target = resolveAttributes(raw, attributes);
      if (!target || /^(?:[a-z][\w+.-]*:\/\/|mailto:|data:|\/\/)/i.test(target) || target.includes("{")) continue;
      const hash = target.indexOf("#");
      const path = hash < 0 ? target : target.slice(0, hash);
      const fragment = target.slice(path.length);
      const unresolved = () => report("AsciiDocLinkResolve", line, start, end, undefined, `Cannot resolve '${raw}'.`);
      if (kind === "xref") {
        if (angle && /\.adoc$/i.test(path)) {
          const to = m.index + m[0].length;
          const label = m[2] === undefined ? "" : original.slice(end + 1, to - 2);
          report("AsciiDocInterDocumentShorthandXref", line, m.index, to,
            edit("Use an xref macro", line, m.index, to, `xref:${raw}[${label}]`));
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
  if (doc.source !== source && doc.source !== source.replace(/\r\n?/g, "\n")) doc = parseAsciiDoc(source, doc.externalAttributes);
  const { lines } = doc;
  const structure = scanStructure(doc);
  const { ignored, enclosed, headings, listings, suppressions } = structure;
  doc = structure.doc;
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
  // Seed replay once, then advance alongside the source instead of replaying
  // every preceding declaration for every line.
  const attributes = replayAttributesToLine(doc, 0, {
    ...context.configAttributes, ...context.antoraContext?.attributes, ...context.antoraAttributes, ...context.customAttributes,
  });
  let entryIndex = 0;
  const checkReferences = referenceChecker(doc, context, attributes, antora, ignored, report);
  let description = false;
  for (const entry of doc.attributeEntries) {
    if (entry.name !== "description" || ignored.has(entry.line) || context.inactiveLines?.has(entry.line)) continue;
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
    while (doc.attributeEntries[entryIndex]?.line <= line) {
      const entry = doc.attributeEntries[entryIndex++];
      if (context.inactiveLines?.has(entry.line)) continue;
      if (entry.unset) delete attributes[entry.name];
      else attributes[entry.name] = entry.value;
    }
    if (ignored.has(line)) continue;
    const original = lines[line - 1];
    const text = maskInline(original, line, report);
    inspectSyntax(text, original, line, enclosed.has(line), report);
    if (context.inactiveLines?.has(line)) continue;
    checkReferences(text, original, line);
    for (const m of text.matchAll(/(?<!\\)\{([\p{L}\p{N}_][\p{L}\p{N}_.-]*)\}/gu)) {
      const name = m[1].toLowerCase();
      if (!BUILTIN_ATTRIBUTES.has(name) && !Object.hasOwn(attributes, name)) {
        report("AsciiDocAttributeShouldBeDefined", line, m.index, m.index + m[0].length, undefined, `Undefined attribute '${m[1]}'.`);
      }
    }
  }
  return diagnostics.sort((a, b) => a.line - b.line || a.column - b.column);
}
