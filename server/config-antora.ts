import { lstat, readFile, readdir, realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { parseAntoraResourceId, parseAsciiDoc, resolveAttributes } from "../shared/asciidoc-ast.ts";
import type { AntoraComponentSummary, AntoraContext } from "../shared/contracts.ts";

export async function mapBounded<T, R>(items: readonly T[], limit = 16, fn: (item: T, index: number) => Promise<R> | R): Promise<R[]> {
  if (!Number.isSafeInteger(limit) || limit < 1) throw new RangeError("Expected a positive concurrency limit");
  const results = new Array<R>(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index], index);
    }
  }
  await Promise.all(Array.from({ length: Math.min(items.length, limit) }, worker));
  return results;
}

export function readWarning(path: string, error: unknown) {
  const code = (error as NodeJS.ErrnoException).code;
  if (code === "ENOENT" || code === "ENOTDIR") return;
  return `${path}: ${code ?? "read failed"}: ${error instanceof Error ? error.message : String(error)}`;
}

async function optional<T>(path: string, warnings: string[], read: () => Promise<T>) {
  try { return await read(); } catch (error) {
    const warning = readWarning(path, error);
    if (warning) warnings.push(warning);
  }
}

export function isWithin(root: string, path: string): boolean {
  const rel = relative(root, path);
  return !isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`);
}

function* ancestors(filePath: string, workspacePath?: string) {
  let dir = dirname(resolve(filePath));
  const root = workspacePath && resolve(workspacePath);
  if (root && !isWithin(root, dir)) return;
  while (true) {
    yield dir;
    if (dir === root || dir === dirname(dir)) break;
    dir = dirname(dir);
  }
}

// Config files are read implicitly, even in secure mode. Never follow a
// symlink to a config, or walk a directory symlink out of the workspace.
export type ConfigSources = Map<string, Promise<string | undefined>>;

export function configSource(path: string, warnings: string[], root?: string, sources?: ConfigSources) {
  const cached = sources?.get(path);
  if (cached) return cached;
  const source = optional(path, warnings, async () => {
    if (root && !isWithin(root, await realpath(dirname(path)))) return;
    const info = await lstat(path);
    if (!info.isFile()) return;
    if (info.size > 2 * 1024 * 1024) throw new Error("Configuration exceeds 2 MiB");
    return readFile(path, "utf8");
  });
  sources?.set(path, source);
  return source;
}

export async function loadAsciidoctorConfigChain(filePath: string, workspacePath?: string, sources?: ConfigSources) {
  const warnings: string[] = [];
  const root = workspacePath ? await optional(workspacePath, warnings, () => realpath(workspacePath)) : undefined;
  const configFiles: string[] = [];
  const snippets: string[] = [];
  const attributes: Record<string, string> = Object.create(null);
  for (const dir of [...ancestors(filePath, workspacePath)].reverse()) {
    for (const name of [".asciidoctorconfig", ".asciidoctorconfig.adoc"]) {
      const path = join(dir, name);
      if (path === resolve(filePath) || workspacePath && !root) continue;
      const source = await configSource(path, warnings, root, sources);
      if (source === undefined) continue;
      configFiles.push(path);
      snippets.push(`:asciidoctorconfigdir: ${dir}\n${source.trimEnd()}\n`);
      attributes.asciidoctorconfigdir = dir;
      for (const entry of parseAsciiDoc(source).attributeEntries) {
        if (entry.unset) delete attributes[entry.name];
        else attributes[entry.name] = resolveAttributes(entry.value, attributes);
      }
    }
  }
  return { configFiles, prependedSource: snippets.join("\n"), attributes: { ...attributes }, warnings };
}

type YamlMap = Record<string, unknown>;

// Find separators outside quotes and flow collections. A '#' embedded in a
// URL, or the colon in https://, is part of a plain scalar.
function separator(text: string, token: string) {
  let quote = "";
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (quote === '"' && c === "\\") i++;
      else if (quote === "'" && c === "'" && text[i + 1] === "'") i++;
      else if (c === quote) quote = "";
    } else if ((c === '"' || c === "'") && (!i || /[\s[:,{]/.test(text[i - 1]))) quote = c;
    else if (c === "[" || c === "{") depth++;
    else if (c === "]" || c === "}") depth--;
    else if (!depth && c === token) {
      if (c === "#" && i && !/\s/.test(text[i - 1])) continue;
      if (c === ":" && text[i + 1] && !/\s/.test(text[i + 1])) continue;
      return i;
    }
  }
  return -1;
}

function scalar(value: string, depth = 0): unknown {
  if (value.startsWith("'") && value.endsWith("'")) return value.slice(1, -1).replaceAll("''", "'");
  if (value.startsWith('"') && value.endsWith('"')) {
    try { return JSON.parse(value); } catch { return value.slice(1, -1); }
  }
  if (/^(null|~)$/i.test(value)) return null;
  if (/^(true|false)$/i.test(value)) return value.toLowerCase() === "true";
  if (/^[+-]?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(value)) return Number(value);
  const list = value.startsWith("[") && value.endsWith("]");
  if (depth >= 32 || !(list || value.startsWith("{") && value.endsWith("}"))) return value;
  let rest = value.slice(1, -1).trim();
  const items: unknown[] = [];
  const map: YamlMap = {};
  while (rest) {
    const comma = separator(rest, ",");
    const item = (comma < 0 ? rest : rest.slice(0, comma)).trim();
    if (list) items.push(scalar(item, depth + 1));
    else {
      const colon = separator(item, ":");
      const key = String(scalar(item.slice(0, colon).trim(), depth + 1));
      if (colon > 0 && key !== "__proto__") map[key] = scalar(item.slice(colon + 1).trim(), depth + 1);
    }
    rest = comma < 0 ? "" : rest.slice(comma + 1).trimStart();
  }
  return list ? items : map;
}

/** Descriptor/playbook subset only: no tags, aliases or executable types. */
export function parseMinimalYaml(content: string): YamlMap {
  const lines: { indent: number; text: string }[] = [];
  for (const raw of content.replace(/^\uFEFF/, "").split(/\r?\n/)) {
    const comment = separator(raw, "#");
    const text = (comment < 0 ? raw : raw.slice(0, comment)).trim();
    if (text && text !== "---" && text !== "...") lines.push({ indent: raw.length - raw.trimStart().length, text });
  }
  let pos = 0;
  function block(indent: number, depth: number): YamlMap | unknown[] {
    const items: unknown[] = [];
    const map: YamlMap = {};
    const list = /^-(?:\s|$)/.test(lines[pos].text);
    while (pos < lines.length && lines[pos].indent >= indent) {
      const row = lines[pos];
      if (row.indent > indent) { pos++; continue; }
      if (list !== /^-(?:\s|$)/.test(row.text)) break;
      let key = "";
      let value: string;
      if (list) {
        value = row.text.slice(1).trimStart();
        // Treat "- url: ..." as a dash followed by an indented mapping.
        if (depth < 32 && separator(value, ":") > 0) {
          lines[pos] = { indent: indent + row.text.length - value.length, text: value };
          items.push(block(lines[pos].indent, depth + 1));
          continue;
        }
      } else {
        const colon = separator(row.text, ":");
        if (colon <= 0) { pos++; continue; }
        key = String(scalar(row.text.slice(0, colon).trim()));
        value = row.text.slice(colon + 1).trim();
      }
      const next = lines[++pos];
      const nested = next && (next.indent > indent || !list && next.indent === indent && /^-(?:\s|$)/.test(next.text));
      // Antora versions are identifiers, not numbers (1.0 and 1 differ).
      const parsed = value ? key === "version" && /^[+-]?\d/.test(value) ? value : scalar(value)
        : nested && depth < 32 ? block(next.indent, depth + 1) : null;
      if (list) items.push(parsed);
      else if (key !== "__proto__") map[key] = parsed;
    }
    return list ? items : map;
  }
  const result = lines.length ? block(lines[0].indent, 0) : {};
  return Array.isArray(result) ? {} : result;
}

function asMap(value: unknown): YamlMap {
  return value && typeof value === "object" && !Array.isArray(value) ? value as YamlMap : {};
}

function yamlAttributes(data: YamlMap) {
  const attributes = asMap(asMap(data.asciidoc).attributes);
  return Object.fromEntries(Object.entries(attributes).filter(([, v]) => v === null || typeof v !== "object")
    .map(([key, v]) => [key, String(v ?? "")]));
}

const ignored = new Set([".git", "node_modules", "dist", "build", ".cache", "target", ".paseo"]);
const playbookName = /^antora-playbook.*\.ya?ml$/i;
const documentName = /(?:\.(?:adoc|asciidoc|ad|asc)|^\.asciidoctorconfig)$/i;

// One bounded traversal for the index and both kinds of Antora metadata.
export async function scanWorkspace(workspacePath: string) {
  const dirs = [resolve(workspacePath)];
  const files: string[] = [];
  const descriptors: string[] = [];
  const playbooks: string[] = [];
  const modules = new Map<string, string[]>();
  const warnings: string[] = [];
  for (let i = 0; i < dirs.length && files.length < 2000; i++) {
    const entries = await optional(dirs[i], warnings, () => readdir(dirs[i], { withFileTypes: true })) ?? [];
    if (basename(dirs[i]) === "modules") {
      modules.set(dirname(dirs[i]), entries.filter(entry => entry.isDirectory()).map(entry => entry.name).sort());
    }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const path = join(dirs[i], entry.name);
      if (entry.isDirectory() && !ignored.has(entry.name) && dirs.length < 10000) dirs.push(path);
      if (!entry.isFile()) continue;
      if (entry.name === "antora.yml") descriptors.push(path);
      else if (playbookName.test(entry.name)) playbooks.push(path);
      else if (!documentName.test(entry.name)) continue;
      files.push(path);
      if (files.length >= 2000) break;
    }
  }
  return { files, descriptors, playbooks, directories: new Set(dirs), modules, warnings };
}

async function componentAt(path: string, warnings: string[], modules?: string[]): Promise<AntoraComponentSummary | undefined> {
  const source = await configSource(path, warnings);
  if (source === undefined || !modules) return;
  const rootDir = dirname(path);
  const descriptor = parseMinimalYaml(source);
  return {
    name: String(descriptor.name ?? basename(rootDir)), version: String(descriptor.version ?? ""),
    title: descriptor.title == null ? undefined : String(descriptor.title), rootDir, antoraYmlPath: path,
    modules, attributes: yamlAttributes(descriptor),
  };
}

export async function discoverAntoraComponents(workspacePath: string, scan?: Awaited<ReturnType<typeof scanWorkspace>>) {
  const { descriptors, playbooks, files, directories, modules, warnings: scanWarnings } = scan ?? await scanWorkspace(workspacePath);
  const warnings = [...scanWarnings];
  const found = await mapBounded(descriptors, 16, path => componentAt(path, warnings, modules.get(dirname(path))));
  const components = found.filter(component => component !== undefined);
  const byRoot = new Map(components.map(component => [component.rootDir, component]));
  const defaults = await playbookAttributes(playbooks, warnings);
  return { components, byRoot, playbooks, files, directories, defaults, warnings };
}

export type AntoraDiscovery = Awaited<ReturnType<typeof discoverAntoraComponents>>;

export async function playbookAttributes(playbooks: string[], warnings: string[] = []) {
  const attributes: Record<string, string> = Object.create(null);
  const sources = await mapBounded(playbooks, 16, path => configSource(path, warnings));
  for (const source of sources) {
    if (source !== undefined) Object.assign(attributes, yamlAttributes(parseMinimalYaml(source)));
  }
  return attributes;
}

const families = ["pages", "partials", "examples", "images", "attachments"];

export function componentLocation(filePath: string, component: AntoraComponentSummary) {
  const [modules, module, family] = relative(component.rootDir, filePath).split(sep);
  const moduleName = modules === "modules" && component.modules.includes(module) ? module : undefined;
  return { moduleName, family: moduleName && families.includes(family) ? family : undefined };
}

// Avoid scanning ordinary workspaces on each preview.
export async function findAntoraRoot(filePath: string, workspacePath?: string, warnings: string[] = []) {
  for (const dir of ancestors(filePath, workspacePath)) {
    const path = join(dir, "antora.yml");
    if ((await optional(path, warnings, () => lstat(path)))?.isFile()) return workspacePath ?? dir;
  }
}

export async function buildAntoraContext(filePath: string, workspacePath?: string, discovery?: AntoraDiscovery | null): Promise<AntoraContext> {
  const plain = { isAntora: false, attributes: {} };
  if (discovery === null) return plain;
  if (!discovery) {
    const root = await findAntoraRoot(filePath, workspacePath);
    if (!root) return plain;
    discovery = await discoverAntoraComponents(root);
  }
  const { byRoot, playbooks, defaults, directories } = discovery;
  let component: AntoraComponentSummary | undefined;
  for (const dir of ancestors(filePath, workspacePath)) {
    component = byRoot.get(dir);
    if (component) break;
  }
  if (!component) return plain;
  const { moduleName, family } = componentLocation(filePath, component);
  const attributes = { ...defaults, ...component.attributes };
  attributes["page-component-name"] = component.name;
  attributes["page-component-version"] = component.version;
  if (component.title) attributes["page-component-title"] = component.title;
  if (moduleName) {
    attributes["page-module"] = moduleName;
    for (const name of families.slice(1)) {
      const path = join(component.rootDir, "modules", moduleName, name);
      if (directories.has(path)) attributes[`${name}dir`] = path;
    }
  }
  return {
    isAntora: true, rootDir: component.rootDir, componentName: component.name, componentVersion: component.version,
    componentTitle: component.title, moduleName, family, playbookPath: playbooks[0], attributes,
  };
}

export function detectAntoraContext(filePath: string, workspacePath?: string) {
  return buildAntoraContext(filePath, workspacePath);
}

function containingComponent(components: AntoraComponentSummary[], filePath: string) {
  let best: AntoraComponentSummary | undefined;
  for (const component of components) {
    if ((!best || component.rootDir.length > best.rootDir.length) && isWithin(component.rootDir, filePath)) best = component;
  }
  return best;
}

export async function resolveAntoraTarget(target: string, fromFile: string, workspacePath: string,
  components?: AntoraComponentSummary[]): Promise<{ resolvedPath?: string; anchorId?: string; reason?: string }> {
  const root = await realpath(workspacePath);
  if (target.startsWith("#")) {
    const path = await realpath(fromFile).catch(() => undefined);
    return path && isWithin(root, path) ? { resolvedPath: path, anchorId: target.slice(1) } : { reason: "No local document" };
  }
  const id = parseAntoraResourceId(target);
  if (!id) return { reason: `Invalid Antora resource: ${target}` };
  const available = components ?? (await discoverAntoraComponents(workspacePath)).components;
  const current = containingComponent(available, fromFile);
  const here = current && componentLocation(fromFile, current);
  const name = id.component ?? current?.name;
  const module = id.module ?? here?.moduleName ?? "ROOT";
  const family = id.family ? `${id.family}s` : here?.family ?? "pages";
  const matches = available.filter(c => c.name === name && (!id.version || id.version === c.version) && c.modules.includes(module));
  matches.sort((a, b) => Number(b === current) - Number(a === current) || b.version.localeCompare(a.version, "en", { numeric: true }));
  for (const component of matches) {
    const base = join(component.rootDir, "modules", module, family);
    const candidates = [resolve(base, id.path)];
    if (component === current && !id.family && !id.module && !id.component) candidates.unshift(resolve(dirname(fromFile), id.path));
    for (const path of new Set(candidates)) {
      if (!isWithin(base, path) || !isWithin(workspacePath, path)) continue;
      const canonical = await realpath(path).catch(() => undefined);
      if (canonical && isWithin(root, canonical) && (await lstat(canonical).catch(() => undefined))?.isFile()) {
        return { resolvedPath: canonical, anchorId: id.fragment };
      }
    }
  }
  return { reason: `Antora resource not found: ${target}` };
}
