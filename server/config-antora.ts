import { lstat, readFile, readdir, realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { parseAntoraResourceId, parseAsciiDoc, resolveAttributes } from "../shared/asciidoc-ast.ts";
import type { AntoraComponentSummary, AntoraContext } from "../shared/contracts.ts";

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
async function configSource(path: string, root?: string) {
  if (root) {
    const dir = await realpath(dirname(path)).catch(() => undefined);
    if (!dir || !isWithin(root, dir)) return;
  }
  const info = await lstat(path).catch(() => undefined);
  if (!info?.isFile() || info.size > 2 * 1024 * 1024) return;
  return readFile(path, "utf8").catch(() => undefined);
}

export async function loadAsciidoctorConfigChain(filePath: string, workspacePath?: string) {
  const root = workspacePath ? await realpath(workspacePath) : undefined;
  const configFiles: string[] = [];
  const snippets: string[] = [];
  const attributes: Record<string, string> = Object.create(null);
  for (const dir of [...ancestors(filePath, workspacePath)].reverse()) {
    for (const name of [".asciidoctorconfig", ".asciidoctorconfig.adoc"]) {
      const path = join(dir, name);
      if (path === resolve(filePath)) continue;
      const source = await configSource(path, root);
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
  return { configFiles, prependedSource: snippets.join("\n"), attributes: { ...attributes } };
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
      const parsed = value ? scalar(value) : nested && depth < 32 ? block(next.indent, depth + 1) : null;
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
  for (let i = 0; i < dirs.length && files.length < 2000; i++) {
    const entries = await readdir(dirs[i], { withFileTypes: true }).catch(error => {
      if (!i) throw error;
      return [];
    });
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
  return { files, descriptors, playbooks };
}

async function directory(path: string) {
  return (await lstat(path).catch(() => undefined))?.isDirectory() ?? false;
}

async function componentAt(path: string, root?: string): Promise<AntoraComponentSummary | undefined> {
  const source = await configSource(path, root);
  const rootDir = dirname(path);
  const modulesDir = join(rootDir, "modules");
  if (source === undefined || !await directory(modulesDir)) return;
  const descriptor = parseMinimalYaml(source);
  const entries = await readdir(modulesDir, { withFileTypes: true }).catch(() => []);
  // Component versions are identifiers: preserve e.g. 1.0 rather than 1.
  const version = typeof descriptor.version === "number" ? /^version:\s*([\d.]+)\s*(?:#.*)?$/m.exec(source)?.[1] : undefined;
  return {
    name: String(descriptor.name ?? basename(rootDir)), version: version ?? String(descriptor.version ?? ""),
    title: descriptor.title == null ? undefined : String(descriptor.title), rootDir, antoraYmlPath: path,
    modules: entries.filter(entry => entry.isDirectory()).map(entry => entry.name).sort(),
    attributes: yamlAttributes(descriptor),
  };
}

export async function discoverAntoraComponents(workspacePath: string, scan?: Awaited<ReturnType<typeof scanWorkspace>>) {
  const { descriptors, playbooks } = scan ?? await scanWorkspace(workspacePath);
  const components: AntoraComponentSummary[] = [];
  for (const path of descriptors) {
    const component = await componentAt(path);
    if (component) components.push(component);
  }
  return { components, playbooks };
}

export async function playbookAttributes(playbooks: string[]) {
  let attributes: Record<string, string> = {};
  for (const path of playbooks) {
    const source = await configSource(path);
    if (source !== undefined) attributes = { ...attributes, ...yamlAttributes(parseMinimalYaml(source)) };
  }
  return attributes;
}

const families = ["pages", "partials", "examples", "images", "attachments"];

export function componentLocation(filePath: string, component: AntoraComponentSummary) {
  const [modules, module, family] = relative(component.rootDir, filePath).split(sep);
  const moduleName = modules === "modules" && component.modules.includes(module) ? module : undefined;
  return { moduleName, family: moduleName && families.includes(family) ? family : undefined };
}

export async function detectAntoraContext(filePath: string, workspacePath?: string): Promise<AntoraContext> {
  const root = workspacePath ? await realpath(workspacePath) : undefined;
  for (const dir of ancestors(filePath, workspacePath)) {
    const component = await componentAt(join(dir, "antora.yml"), root);
    if (!component) continue;
    const { moduleName, family } = componentLocation(filePath, component);
    const { playbooks } = await scanWorkspace(workspacePath ?? dir);
    const attributes = { ...await playbookAttributes(playbooks), ...component.attributes };
    attributes["page-component-name"] = component.name;
    attributes["page-component-version"] = component.version;
    if (component.title) attributes["page-component-title"] = component.title;
    if (moduleName) {
      attributes["page-module"] = moduleName;
      for (const name of families.slice(1)) {
        const path = join(dir, "modules", moduleName, name);
        if (await directory(path)) attributes[`${name}dir`] = path;
      }
    }
    return {
      isAntora: true, rootDir: dir, componentName: component.name, componentVersion: component.version,
      componentTitle: component.title, moduleName, family, playbookPath: playbooks[0], attributes,
    };
  }
  return { isAntora: false, attributes: {} };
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
  const current = available.filter(c => isWithin(c.rootDir, fromFile)).sort((a, b) => b.rootDir.length - a.rootDir.length)[0];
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
