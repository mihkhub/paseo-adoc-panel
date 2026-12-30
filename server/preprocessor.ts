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

function lineSelection(lines: string[], spec: string) {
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

function tagSelection(lines: string[], spec: string) {
  const names = spec.split(/[;,]/).map(item => item.trim()).filter(Boolean);
  const positive = new Set(names.filter(name => !name.startsWith("!")));
  const negative = new Set(names.filter(name => name.startsWith("!")).map(name => name.slice(1)));
  const active = new Map<string, number>();
  let wanted = 0;
  let excluded = 0;
  return lines.filter(line => {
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

function stripMargin(lines: string[]) {
  let common = Infinity;
  for (const line of lines) {
    const first = line.search(/\S/);
    if (first >= 0) common = Math.min(first, common);
  }
  return lines.map(line => line.slice(common));
}

export async function preprocessAsciiDoc(input: PreprocessInput) {
  const attributes: Record<string, string> = Object.create(null);
  for (const [key, value] of Object.entries({ ...input.antoraContext?.attributes, ...input.attributes })) {
    attributes[key.toLowerCase()] = value;
  }
  const warnings: string[] = [];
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

  async function expandInclude(line: string, from: string, depth: number, offset: number, literal: boolean): Promise<string[]> {
    const reject = (message: string) => {
      warnings.push(`${from}: ${message}`);
      return [`// ${line}`];
    };
    if (input.safeMode === "secure") return reject(`Include disabled in secure mode: ${line}`);
    if (depth >= maxDepth) return reject(`Maximum include depth (${maxDepth}) exceeded: ${line}`);
    if (--requestsLeft < 0) return reject("Include count limit exceeded");
    const directive = parseAsciiDoc(line).includes[0];
    if (!directive) return [line];
    const target = resolveAttributes(directive.target.trim(), attributes);
    const options = directive.attributes;
    for (const key of Object.keys(options)) options[key] = resolveAttributes(options[key], attributes);
    const optional = directive.options.includes("optional") || /(?:^|[,;\s])optional(?:$|[,;\s])/.test(options.opts ?? "");
    const missing = () => optional ? [] : reject(`Include not found: ${target}`);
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
    let lines = source.replace(/\r\n?/g, "\n").split("\n");
    if (lines.at(-1) === "") lines.pop();
    if (options.lines) lines = lineSelection(lines, options.lines);
    else if (options.tags || options.tag) lines = tagSelection(lines, options.tags || options.tag);
    // Strip the common margin before checking for headings and nested
    // directives. Apply any requested positive margin to the final text.
    const indent = /^\d+$/.test(options.indent) ? Number(options.indent) : undefined;
    if (indent !== undefined) lines = stripMargin(lines);
    const level = options.leveloffset;
    if (/^[+-]?\d+$/.test(level)) offset = (/^[+-]/.test(level) ? offset : 0) + Number(level);
    includedFiles.add(canonical);
    visitedStack.add(canonical);
    try {
      const expanded = await expand(lines, canonical, depth + 1, offset, literal);
      if (!indent) return expanded;
      if (indent > 1024 || indent * expanded.length > bytesLeft) return reject(`Include indentation limit exceeded: ${target}`);
      bytesLeft -= indent * expanded.length;
      const prefix = " ".repeat(indent);
      return expanded.map(line => line.trim() ? prefix + line : "");
    } finally { visitedStack.delete(canonical); }
  }

  async function expand(lines: string[], from: string, depth: number, offset: number, literal: boolean) {
    const output: string[] = [];
    const conditions: boolean[] = [];
    let delimiter = "";
    for (let i = 0; i < lines.length; i++) {
      let line = lines[i];
      const active = conditions.at(-1) ?? true;
      if (active && delimiter.startsWith("/")) {
        if (line.trimEnd() === delimiter) delimiter = "";
        output.push(line);
        continue;
      }
      if (/^endif::[^[]*\[\]\s*$/.test(line)) {
        if (!conditions.length) warnings.push(`${from}: Unmatched endif`);
        else conditions.pop();
        continue;
      }
      const conditional = /^(ifdef|ifndef)::([^[]+)\[(.*)\]\s*$/.exec(line);
      const comparison = /^ifeval::\[(.*?)\](?:\[(.*)\])?\s*$/.exec(line);
      if (conditional || comparison) {
        const enabled = active && (conditional
          ? testAttributes(conditional[2], attributes) === (conditional[1] === "ifdef")
          : evaluate(resolveAttributes(comparison![1], attributes)));
        const inline = conditional?.[3] ?? comparison?.[2];
        if (!depth && (!active || (inline && !enabled))) inactiveLines.push(i + 1);
        if (!inline) { conditions.push(enabled); continue; }
        if (!enabled) continue;
        line = inline;
      } else if (!active) {
        if (!depth) inactiveLines.push(i + 1);
        continue;
      }
      if (/^(?:\/{4,}|-{4,}|\.{4,}|\+{4,})\s*$/.test(line)) {
        if (!delimiter) delimiter = line.trimEnd();
        else if (delimiter === line.trimEnd()) delimiter = "";
      }
      if (line.startsWith("include::")) {
        const included = await expandInclude(line, from, depth, offset, literal || !!delimiter);
        for (const item of included) output.push(item);
        continue;
      }
      if (!literal && !delimiter) {
        if (line.startsWith(":")) {
          const entry = parseAsciiDoc(line).attributeEntries[0];
          if (entry?.unset) delete attributes[entry.name];
          else if (entry) {
            // Keep physical source lines, normalizing legacy ' +' so the AST
            // and renderer consume the same value as the preprocessor.
            const parts: string[] = [];
            let value = entry.value;
            while (i + 1 < lines.length && / [\\+]$/.test(value)) {
              parts.push(value.slice(0, -2));
              output.push(line.slice(0, -1) + "\\");
              line = lines[++i];
              value = line.trimStart();
            }
            parts.push(value);
            attributes[entry.name] = resolveAttributes(parts.join(" "), attributes);
          }
        }
        if (offset) line = line.replace(/^={1,6}(?=\s)/, marks => "=".repeat(Math.max(1, Math.min(6, marks.length + offset))));
      }
      output.push(line);
    }
    if (conditions.length) warnings.push(`${from}: Unclosed conditional (missing endif)`);
    return output;
  }

  const expanded = await expand(input.source.replace(/\r\n?/g, "\n").split("\n"), filePath, 0, 0, false);
  return { expandedSource: expanded.join("\n"), includedFiles: [...includedFiles], inactiveLines, warnings,
    attributes: { ...attributes }, antoraComponents: components };
}

export type PreprocessResult = Awaited<ReturnType<typeof preprocessAsciiDoc>>;
