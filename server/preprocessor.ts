import { constants } from "node:fs";
import { open, realpath } from "node:fs/promises";
import { dirname, isAbsolute, resolve } from "node:path";
import { parseAsciiDoc, resolveAttributes } from "../shared/asciidoc-ast.ts";
import type { AntoraComponentSummary, AntoraContext, SafeMode } from "../shared/contracts.ts";
import { discoverAntoraComponents, isWithin, resolveAntoraTarget } from "./config-antora.ts";

interface PreprocessInput {
  source: string;
  filePath: string;
  workspacePath?: string;
  safeMode: SafeMode;
  attributes?: Record<string, string>;
  antoraContext?: AntoraContext;
  antoraComponents?: AntoraComponentSummary[];
  maxDepth?: number;
}

function testAttributes(names: string, attributes: Record<string, string>) {
  return names.split(",").some(group => group.split("+").every(name => Object.hasOwn(attributes, name.trim().toLowerCase())));
}

function operand(text: string): number | string {
  text = text.trim();
  if ((text.startsWith('"') || text.startsWith("'")) && text.endsWith(text[0])) return text.slice(1, -1);
  return /^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(text) ? Number(text) : text;
}

function evaluate(expression: string) {
  const comparison = /^("[^"]*"\s*|'[^']*'\s*|[^<>=!]*)(==|!=|<=|>=|<|>)(.*)$/.exec(expression.trim());
  if (!comparison) return false;
  const left = operand(comparison[1]);
  const right = operand(comparison[3]);
  switch (comparison[2]) {
    case "==": return left === right;
    case "!=": return left !== right;
    case "<=": return left <= right;
    case ">=": return left >= right;
    case "<": return left < right;
    default: return left > right;
  }
}

interface SourceLine { text: string; sourceLine: number }

function physicalLines(source: string): SourceLine[] {
  return source.split(/\r\n?|\n/).map((text, index) => ({ text, sourceLine: index + 1 }));
}

function lineSelection(lines: SourceLine[], spec: string) {
  const selected = new Uint8Array(lines.length);
  const ranges: [number, number][] = [];
  for (const part of spec.split(/[;,]/)) {
    const match = /^(\d+)(?:\.\.(-?\d+)?)?$/.exec(part.trim());
    if (!match) continue;
    const end = match[2] ? Number(match[2]) : part.includes("..") ? -1 : Number(match[1]);
    ranges.push([Math.max(0, Number(match[1]) - 1), end < 0 ? Math.max(0, lines.length + 1 + end) : end]);
  }
  let through = 0;
  for (const [start, end] of ranges.sort(([a], [b]) => a - b)) {
    if (end <= through) continue;
    selected.fill(1, Math.max(through, start), end);
    through = end;
  }
  return lines.filter((_, i) => selected[i]);
}

function tagSelection(lines: SourceLine[], spec: string) {
  const names = spec.split(/[;,]/).map(item => item.trim()).filter(Boolean);
  const positive = new Set(names.filter(name => !name.startsWith("!")));
  const negative = new Set(names.filter(name => name.startsWith("!")).map(name => name.slice(1)));
  const active = new Map<string, number>();
  let wanted = 0;
  let excluded = 0;
  return lines.filter(({ text: line }) => {
    const marker = /(?:^|[\s/#*]|<!--)(tag|end)::([^\s[\]]+)\[\]/.exec(line);
    if (marker) {
      const name = marker[2];
      const count = active.get(name) ?? 0;
      const delta = marker[1] === "tag" ? 1 : count ? -1 : 0;
      if (count + delta) active.set(name, count + delta);
      else active.delete(name);
      if (positive.has(name)) wanted += delta;
      if (negative.has(name)) excluded += delta;
      return false;
    }
    if (excluded || negative.has("**") || active.size && negative.has("*")) return false;
    return !positive.size || positive.has("**") || positive.has("*") && active.size > 0 || wanted > 0;
  });
}

function stripMargin(lines: SourceLine[]) {
  let common = Infinity;
  for (const { text } of lines) {
    const first = text.search(/\S/);
    if (first >= 0) common = Math.min(first, common);
  }
  for (const line of lines) line.text = line.text.slice(common);
}

function normalizedAttributes(initial: Record<string, string>) {
  const attributes: Record<string, string> = Object.create(null);
  for (const [key, value] of Object.entries(initial)) attributes[key.toLowerCase()] = value;
  return attributes;
}

// Yield before handling an include so its attributes are visible to subsequent
// conditions. A synchronous prefix walk uses exactly the same state machine.
function* activeLines(lines: SourceLine[], attributes: Record<string, string>, conditions: boolean[],
  literal = false, inactive?: number[], warnings?: string[], from?: string) {
  let delimiter = "";
  for (let i = 0; i < lines.length; i++) {
    let { text, sourceLine } = lines[i];
    const active = conditions.at(-1) ?? true;
    if (active && delimiter.startsWith("/")) {
      if (text.trimEnd() === delimiter) delimiter = "";
      yield { text, sourceLine, literal: true, include: false };
      continue;
    }
    if (/^endif::[^[]*\[\]\s*$/.test(text)) {
      if (!conditions.length) warnings?.push(`${from}: Unmatched endif`);
      else conditions.pop();
      continue;
    }
    const conditional = /^(ifdef|ifndef)::([^[]+)\[(.*)\]\s*$/.exec(text);
    const comparison = /^ifeval::\[(.*?)\](?:\[(.*)\])?\s*$/.exec(text);
    if (conditional || comparison) {
      const enabled = active && (conditional
        ? testAttributes(conditional[2], attributes) === (conditional[1] === "ifdef")
        : evaluate(resolveAttributes(comparison![1], attributes)));
      const inline = conditional?.[3] ?? comparison?.[2];
      if (!active || inline && !enabled) inactive?.push(sourceLine);
      if (!inline) { conditions.push(enabled); continue; }
      if (!enabled) continue;
      text = inline;
    } else if (!active) {
      inactive?.push(sourceLine);
      continue;
    }
    if (/^(?:\/{4,}|-{4,}|\.{4,}|\+{4,})\s*$/.test(text)) {
      if (!delimiter) delimiter = text.trimEnd();
      else if (delimiter === text.trimEnd()) delimiter = "";
    }
    const opaque = literal || !!delimiter;
    const include = text.startsWith("include::");
    if (!opaque && text.startsWith(":")) {
      const entry = parseAsciiDoc(text).attributeEntries[0];
      if (entry?.unset) delete attributes[entry.name];
      else if (entry) {
        const parts: string[] = [];
        let value = entry.value;
        while (i + 1 < lines.length && / [\\+]$/.test(value)) {
          parts.push(value.slice(0, -2));
          yield { text: text.slice(0, -1) + "\\", sourceLine, literal: false, include: false };
          ({ text, sourceLine } = lines[++i]);
          value = text.trimStart();
        }
        parts.push(value);
        attributes[entry.name] = resolveAttributes(parts.join(" "), attributes);
      }
    }
    yield { text, sourceLine, literal: opaque, include };
  }
}

export function evaluatePrefixConditionals(source: string, endLine: number, initialAttributes: Record<string, string>) {
  const attributes = normalizedAttributes(initialAttributes);
  const conditions: boolean[] = [];
  for (const _ of activeLines(physicalLines(source).slice(0, endLine), attributes, conditions)) { /* consume prefix */ }
  return { active: conditions.at(-1) ?? true, attributes: { ...attributes } };
}

export async function preprocessAsciiDoc(input: PreprocessInput) {
  const attributes = normalizedAttributes({ ...input.antoraContext?.attributes, ...input.attributes });
  const warnings: string[] = [];
  const requiredIncludeErrors: string[] = [];
  const output: string[] = [];
  const lineMap: { renderedLine: number; sourceFile: string; sourceLine: number }[] = [];
  function emit(text: string, sourceFile: string, sourceLine: number) {
    output.push(text);
    lineMap.push({ renderedLine: output.length, sourceFile, sourceLine });
  }
  const inactiveLines: number[] = [];
  const includedFiles = new Set<string>();
  const filePath = resolve(input.filePath);
  const workspace = resolve(input.workspacePath ?? dirname(filePath));
  const jailed = input.safeMode !== "unsafe";
  const root = jailed && input.safeMode !== "secure" ? await realpath(workspace).catch(() => undefined) : undefined;
  const visitedStack = new Set([await realpath(filePath).catch(() => filePath)]);
  const maxDepth = Number.isFinite(input.maxDepth) ? Math.max(0, Math.floor(input.maxDepth!)) : 16;
  let components = input.antoraComponents;
  // Depth alone does not bound a tree of repeated, non-recursive includes.
  let bytesLeft = 16 * 1024 * 1024;
  let requestsLeft = 2048;

  async function expandInclude(line: string, sourceLine: number, from: string, depth: number, offset: number, literal: boolean) {
    const directive = parseAsciiDoc(line).includes[0];
    if (!directive) return emit(line, from, sourceLine);
    const target = resolveAttributes(directive.target.trim(), attributes);
    const options = directive.attributes;
    for (const key of Object.keys(options)) options[key] = resolveAttributes(options[key], attributes);
    const optional = directive.options.includes("optional") || /(?:^|[,;\s])optional(?:$|[,;\s])/.test(options.opts ?? "");
    const reject = (message: string) => {
      const warning = `${from}:${sourceLine}: ${message}`;
      warnings.push(warning);
      if (!optional) requiredIncludeErrors.push(warning);
      emit(`// ${line}`, from, sourceLine);
    };
    if (input.safeMode === "secure") return reject(`Include disabled in secure mode: ${line}`);
    if (depth >= maxDepth) return reject(`Maximum include depth (${maxDepth}) exceeded: ${line}`);
    if (--requestsLeft < 0) return reject("Include count limit exceeded");
    const missing = () => optional ? undefined : reject(`Include not found: ${target}`);
    if (!target || target.includes("\0") || /^\w+:\/\//.test(target)) return missing();
    let path: string;
    if (!isAbsolute(target) && (/(?:^|:)(?:partial|example|page|image|attachment)\$/.test(target)
        || input.antoraContext?.isAntora && target.includes(":"))) {
      const antoraRoot = input.workspacePath ?? input.antoraContext?.rootDir ?? workspace;
      components ??= (await discoverAntoraComponents(antoraRoot)).components;
      const result = await resolveAntoraTarget(target, from, antoraRoot, components);
      if (!result.resolvedPath) return missing();
      path = result.resolvedPath;
    } else path = resolve(dirname(from), target);
    if (jailed && (!root || !isWithin(workspace, path) && !isWithin(root, path))) {
      return reject(`Include outside workspace blocked by safe mode: ${target}`);
    }
    const canonical = await realpath(path).catch(() => undefined);
    if (!canonical) return missing();
    if (jailed && (!root || !isWithin(root, canonical))) return reject(`Include symlink outside workspace blocked: ${target}`);
    if (visitedStack.has(canonical)) return reject(`Include cycle detected: ${target}`);
    let source: string;
    try {
      const file = await open(canonical, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const info = await file.stat();
        if (!info.isFile()) return reject(`Include is not a regular file: ${target}`);
        if (info.size > bytesLeft) return reject(`Include size limit exceeded: ${target}`);
        bytesLeft -= info.size;
        source = await file.readFile("utf8");
      } finally { await file.close(); }
    } catch {
      return reject(`Cannot read include: ${target}`);
    }
    let lines = physicalLines(source);
    if (lines.at(-1)?.text === "") lines.pop();
    const selector = ["lines", "tags", "tag"].find(key => Object.hasOwn(options, key));
    if (selector) {
      const spec = options[selector];
      lines = selector === "lines" ? lineSelection(lines, spec) : spec.trim() ? tagSelection(lines, spec) : [];
      if (!lines.length) return reject(`Include selector ${selector}=${spec} matched no lines: ${target}`);
    }
    // Strip the common margin before checking for headings and nested
    // directives. Apply any requested positive margin to the final text.
    const indent = /^\d+$/.test(options.indent) ? Number(options.indent) : undefined;
    if (indent !== undefined) stripMargin(lines);
    const level = options.leveloffset;
    if (/^[+-]?\d+$/.test(level)) offset = (/^[+-]/.test(level) ? offset : 0) + Number(level);
    includedFiles.add(canonical);
    visitedStack.add(canonical);
    try {
      const start = output.length;
      await expand(lines, canonical, depth + 1, offset, literal);
      if (!indent) return;
      const added = indent * (output.length - start);
      if (indent > 1024 || added > bytesLeft) {
        output.length = lineMap.length = start;
        return reject(`Include indentation limit exceeded: ${target}`);
      }
      bytesLeft -= added;
      const prefix = " ".repeat(indent);
      for (let i = start; i < output.length; i++) output[i] = output[i].trim() ? prefix + output[i] : "";
    } finally { visitedStack.delete(canonical); }
  }

  async function expand(lines: SourceLine[], from: string, depth: number, offset: number, literal: boolean) {
    const conditions: boolean[] = [];
    for (const line of activeLines(lines, attributes, conditions, literal, depth ? undefined : inactiveLines, warnings, from)) {
      if (line.include) {
        await expandInclude(line.text, line.sourceLine, from, depth, offset, line.literal);
        continue;
      }
      const text = offset && !line.literal ? line.text.replace(/^={1,6}(?=\s)/,
        marks => "=".repeat(Math.max(1, Math.min(6, marks.length + offset)))) : line.text;
      emit(text, from, line.sourceLine);
    }
    if (conditions.length) warnings.push(`${from}: Unclosed conditional (missing endif)`);
    return conditions.at(-1) ?? true;
  }

  const active = await expand(physicalLines(input.source), filePath, 0, 0, false);
  return { expandedSource: output.join("\n"), includedFiles: [...includedFiles], inactiveLines, warnings, requiredIncludeErrors,
    lineMap, hasExpandedIncludes: includedFiles.size > 0, active, attributes: { ...attributes }, antoraComponents: components };
}

export type PreprocessResult = Awaited<ReturnType<typeof preprocessAsciiDoc>>;
