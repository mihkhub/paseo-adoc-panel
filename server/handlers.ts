import type { RpcInput, RpcOutput } from "@getpaseo/plugin";
import type { PluginSettings } from "@getpaseo/plugin/server";
import { isUtf8 } from "node:buffer";
import { constants } from "node:fs";
import { lstat, open, readFile, realpath, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, relative, resolve, sep } from "node:path";
import {
  buildOutline, parseAntoraResourceId, parseAsciiDoc, resolveAttributes, type AsciiDocDocument,
} from "../shared/asciidoc-ast.ts";
import { INSPECTION_CATALOG, runInspections } from "../shared/asciidoc-inspections.ts";
import { convertMarkdownToAsciiDoc, renderAsciiDocHtml, renderAsciiDocToMarkdown } from "../shared/asciidoc-renderer.ts";
import {
  AsciiDocSettingsSchema, SafeModeSchema, type AntoraComponentSummary, type AntoraContext, type AsciiDocSettings,
  type asciidocConvertMarkdownRpc, type asciidocExportRpc, type asciidocIndexWorkspaceRpc,
  type asciidocRefactorIncludeRpc, type asciidocRenderPreviewRpc, type asciidocResolveTargetRpc, type asciidocRunSnippetRpc,
} from "../shared/contracts.ts";
import {
  buildAntoraContext, discoverAntoraComponents, findAntoraRoot, isWithin, loadAsciidoctorConfigChain,
  mapBounded, readWarning, resolveAntoraTarget, type AntoraDiscovery,
} from "./config-antora.ts";
import { ensureConfinedOutputParent, exportAsciiDoc, runCodeSnippet } from "./exporter.ts";
import { indexWorkspaceAsciiDoc, pageAliasNames } from "./indexer.ts";
import { evaluatePrefixConditionals, preprocessAsciiDoc, type PreprocessResult } from "./preprocessor.ts";

type SettingsHandle = Pick<PluginSettings<typeof AsciiDocSettingsSchema>, "read">;
type PreviewInput = RpcInput<typeof asciidocRenderPreviewRpc>;
type TargetInput = RpcInput<typeof asciidocResolveTargetRpc>;
type FileContext = Pick<PreviewInput, "filePath" | "workspacePath">;

async function settingsFor(handle?: SettingsHandle, override?: PreviewInput["settingsOverride"]) {
  const state = await handle?.read();
  const stored = state?.status === "ready" ? state.values : AsciiDocSettingsSchema.parse(
    state?.status === "invalid" ? { safeMode: "secure" } : {},
  );
  if (!override) return stored;
  // Draft preferences may tighten, but cannot relax, host permissions.
  const modes = SafeModeSchema.options;
  return {
    ...stored, ...override,
    customAttributes: { ...stored.customAttributes, ...override.customAttributes },
    safeMode: override.safeMode && modes.indexOf(override.safeMode) > modes.indexOf(stored.safeMode)
      ? override.safeMode : stored.safeMode,
    enableCodeExecution: stored.enableCodeExecution && override.enableCodeExecution !== false,
  };
}

function paths(input: FileContext) {
  if (!input.filePath.trim()) throw new Error("A document path is required");
  const filePath = resolve(input.workspacePath ?? ".", input.filePath);
  const workspacePath = resolve(input.workspacePath ?? dirname(filePath));
  if (!isWithin(workspacePath, filePath)) throw new Error("Document is outside the workspace");
  return { filePath, workspacePath };
}

type Location = ReturnType<typeof paths>;

async function localFile(workspacePath: string, path: string) {
  if (!isWithin(workspacePath, path)) return;
  const canonical = await realpath(path).catch(() => undefined);
  if (!canonical || !isWithin(await realpath(workspacePath), canonical)) return;
  if ((await lstat(canonical).catch(() => undefined))?.isFile()) return canonical;
}

// Preview resources have already passed workspace and realpath checks. Refuse
// special files or a swapped symlink and bound reads even if the file grows.
async function readPreviewResource(path: string, limit: number) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(() => undefined);
  if (!file) return;
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size > limit) return;
    const bytes = Buffer.alloc(info.size);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset);
      if (!bytesRead) return;
      offset += bytesRead;
    }
    return bytes;
  } catch {
    return undefined;
  } finally { await file.close(); }
}

const imageTypes = new Map(Object.entries({
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".svg": "image/svg+xml",
}));

async function inlinePreviewImages(html: string, context: ResourceContext) {
  // The renderer has already applied the imagesdir in effect at each macro.
  const resources = { ...context, attributes: {} };
  const cache = new Map<string, string | undefined>();
  let remaining = 16 * 1024 * 1024;
  let cursor = 0;
  const output: string[] = [];
  for (const match of html.matchAll(/<img\b[^<>]*?\ssrc="([^"]+)"/g)) {
    const src = match[1];
    if (!remaining) break;
    if (/^(?:\/\/|[\w+.-]+:)/.test(src)) continue;
    let path = src.replaceAll("&quot;", '"').replaceAll("&#39;", "'")
      .replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");
    try { path = decodeURIComponent(path.split(/[?#]/, 1)[0]); } catch { continue; }
    if (/[\0\\:]/.test(path)) continue;
    const mime = imageTypes.get(extname(path).toLowerCase());
    if (!mime) continue;
    let uri = cache.get(path);
    if (!cache.has(path)) {
      cache.set(path, undefined);
      // imagesdir can prefix an Antora family coordinate in rendered HTML.
      const target = context.antoraContext.isAntora ? path.replace(/^.*\/(image\$)/, "$1") : path;
      const local = await resourcePath(resources, "image", target);
      if (!local || imageTypes.get(extname(local).toLowerCase()) !== mime) continue;
      const prefix = `data:${mime};base64,`;
      const limit = Math.min(2 * 1024 * 1024, 3 * Math.floor((remaining - prefix.length) / 4));
      const info = await lstat(local).catch(error => {
        const warning = readWarning(local, error);
        if (warning) context.warnings?.push(warning);
      });
      if (!info?.isFile() || info.size > limit) continue;
      const bytes = await readPreviewResource(local, limit);
      if (!bytes) continue;
      uri = prefix + bytes.toString("base64");
      cache.set(path, uri);
    }
    if (!uri || uri.length > remaining) continue;
    remaining -= uri.length;
    const end = match.index + match[0].length - 1;
    output.push(html.slice(cursor, end - src.length), uri);
    cursor = end;
  }
  return cursor ? output.join("") + html.slice(cursor) : html;
}

export async function readWorkspaceFile(input: FileContext, signal?: AbortSignal) {
  const { filePath, workspacePath } = paths(input);
  const path = await localFile(workspacePath, filePath);
  if (!path) throw new Error(`Not a regular file inside the workspace: ${filePath}`);
  return readFile(path, { encoding: "utf8", signal });
}

interface PreviewWorkspace {
  root: string;
  mtime: number;
  expires: number;
  discovery: Promise<AntoraDiscovery>;
  aliases?: Promise<Record<string, string>>;
}

// Share in-flight work as well as results. The short TTL bounds staleness for
// edits inside nested directories that don't touch the workspace's mtime.
const workspaces = new Map<string, PreviewWorkspace>();

async function previewWorkspace(workspacePath: string, root: string, warnings: string[]) {
  const info = await lstat(workspacePath).catch(error => {
    const warning = readWarning(workspacePath, error);
    if (warning) warnings.push(warning);
  });
  if (!info) return;
  const mtime = info.mtimeMs;
  const now = performance.now();
  const cached = workspaces.get(workspacePath);
  if (cached && cached.root === root && cached.mtime === mtime && cached.expires > now) return cached;
  const entry: PreviewWorkspace = { root, mtime, expires: now + 3000, discovery: discoverAntoraComponents(root) };
  workspaces.delete(workspacePath);
  if (workspaces.size >= 8) workspaces.delete(workspaces.keys().next().value!);
  workspaces.set(workspacePath, entry);
  return entry;
}

async function documentContext(input: FileContext, settings: AsciiDocSettings, cache = false) {
  const location = paths(input);
  const warnings: string[] = [];
  const [config, root] = await Promise.all([
    loadAsciidoctorConfigChain(location.filePath, input.workspacePath),
    findAntoraRoot(location.filePath, input.workspacePath ? location.workspacePath : undefined, warnings),
  ]);
  const workspace = root && cache ? await previewWorkspace(location.workspacePath, root, warnings) : undefined;
  const discovery = root ? await (workspace?.discovery ?? discoverAntoraComponents(root)) : undefined;
  const antoraContext = await buildAntoraContext(location.filePath, root, discovery ?? null);
  warnings.push(...config.warnings, ...(discovery?.warnings ?? []));
  const attributes = { ...antoraContext.attributes, ...config.attributes, ...settings.customAttributes };
  return { ...location, configFiles: config.configFiles, antoraContext, attributes, safeMode: settings.safeMode,
    antoraComponents: discovery?.components, warnings, workspace, discovery };
}

async function prepare(input: FileContext & { source: string }, settings: AsciiDocSettings, cache = false) {
  const context = await documentContext(input, settings, cache);
  const expanded = await preprocessAsciiDoc({ ...context, source: input.source });
  context.antoraComponents = expanded.antoraComponents;
  const rendered = parseAsciiDoc(expanded.expandedSource, context.attributes);
  // The preprocessor resolves chained attribute references in declaration order.
  Object.assign(rendered.attributes, expanded.attributes);
  return { context, expanded, rendered };
}

// Read alias declarations lazily, only on the first unresolved Antora xref.
async function previewAliases(workspacePath: string, discovery: AntoraDiscovery) {
  const files = discovery.files.filter(path => /\.(?:adoc|asciidoc|asc|ad)$/i.test(path) && isWithin(workspacePath, path));
  const names = await mapBounded(files, 16, async path => {
    const local = await localFile(workspacePath, path);
    const source = local && (await readPreviewResource(local, 4 * 1024 * 1024))?.toString("utf8");
    if (!source || !/:page-aliases:/i.test(source)) return [];
    const context = await buildAntoraContext(path, workspacePath, discovery);
    return pageAliasNames(parseAsciiDoc(source, context.attributes).attributes);
  });
  const aliases: Record<string, string> = Object.create(null);
  names.forEach((list, i) => { for (const alias of list) aliases[alias] = files[i]; });
  return aliases;
}

function aliasLookup(context: ResourceContext) {
  const cache: Pick<PreviewWorkspace, "aliases"> = context.workspace ?? {};
  return async (name: string) => {
    let pages = context.pageAliases;
    if (!pages && context.discovery) {
      cache.aliases ??= previewAliases(context.workspacePath, context.discovery);
      pages = await cache.aliases;
    }
    if (!pages) return;
    if (Object.hasOwn(pages, name)) return pages[name];
    if (!extname(name) && Object.hasOwn(pages, `${name}.adoc`)) return pages[`${name}.adoc`];
  };
}

type ResourceContext = Location & {
  attributes: Record<string, string>;
  antoraContext: AntoraContext;
  antoraComponents?: AntoraComponentSummary[];
  workspace?: PreviewWorkspace;
  discovery?: AntoraDiscovery;
  pageAliases?: Record<string, string>;
  fileAnchors?: Map<string, Set<string>>;
  warnings?: string[];
};

async function resourcePath(context: ResourceContext, kind: TargetInput["kind"], target: string) {
  const { filePath, workspacePath, antoraContext, attributes } = context;
  const resource = parseAntoraResourceId(target);
  const coordinate = resource && (resource.family || resource.module || resource.component || resource.version);
  const candidates = [target];
  if (kind === "xref" && !extname(target)) candidates.push(`${target}.adoc`);
  for (const candidate of candidates) {
    if (!coordinate) {
      const base = kind === "image" ? attributes.imagesdir ?? "" : "";
      const path = resolve(dirname(filePath), base, candidate);
      if (context.fileAnchors?.has(path)) return path;
      const local = await localFile(workspacePath, path);
      if (local) return local;
    }
    if (coordinate || (antoraContext.isAntora && resource)) {
      const name = kind === "image" && resource && !resource.family
        ? `${candidate.slice(0, -resource.path.length)}image$${resource.path}` : candidate;
      context.antoraComponents ??= (await discoverAntoraComponents(workspacePath)).components;
      const result = await resolveAntoraTarget(name, filePath, workspacePath, context.antoraComponents);
      if (result.resolvedPath) return result.resolvedPath;
    }
  }
}

const inspectionIds = INSPECTION_CATALOG.map(rule => rule.id);

async function inspect(doc: AsciiDocDocument, context: ResourceContext, settings: AsciiDocSettings,
  preview?: { rendered: AsciiDocDocument; expanded: PreprocessResult }, allRules = false) {
  const lookup = aliasLookup(context);
  if (!settings.enableInspections && !allRules) return [];
  const { filePath, workspacePath, antoraContext } = context;
  const inactiveLines = new Set(preview?.expanded.inactiveLines);
  const includedAttributes: Record<string, string> = {};
  if (preview?.expanded.hasExpandedIncludes) {
    const map = preview.expanded.lineMap;
    for (const entry of preview.rendered.attributeEntries) {
      const origin = map[entry.line - 1];
      if (origin && origin.sourceFile !== filePath) {
        if (entry.unset) delete includedAttributes[entry.name];
        else includedAttributes[entry.name] = entry.value;
      }
    }
  }
  const externalAttributes = { ...context.attributes, ...includedAttributes };
  const attrsAt = (line: number): Record<string, string> => {
    const state = { ...externalAttributes };
    for (const entry of doc.attributeEntries) {
      if (entry.line > line) break;
      if (inactiveLines.has(entry.line)) continue;
      if (entry.unset) delete state[entry.name];
      else state[entry.name] = entry.value;
    }
    return state;
  };
  const references = new Map<string, { resolved: string; kind: TargetInput["kind"]; attrs: Record<string, string> }>();
  const addRef = (raw: string, kind: TargetInput["kind"], line: number) => {
    const attrs = attrsAt(line);
    const resolved = resolveAttributes(raw, attrs);
    const key = `${kind}\0${resolved}`;
    if (!references.has(key)) references.set(key, { resolved, kind, attrs });
  };
  for (const macro of doc.macros) {
    if (inactiveLines.has(macro.line)) continue;
    if (macro.name === "image" || macro.name === "include") addRef(macro.target, macro.name, macro.line);
  }
  const knownAnchors = new Set((preview?.rendered ?? doc).anchors.map(anchor => anchor.id));
  for (const xref of doc.xrefs) {
    if (!inactiveLines.has(xref.line) && !xref.target.startsWith("#") && !knownAnchors.has(xref.target)) {
      addRef(xref.target, "xref", xref.line);
    }
  }
  const files = new Set<string>();
  const fileAnchors = new Map<string, Set<string>>([[filePath, knownAnchors]]);
  const aliases = new Map<string, string>();
  const resources = { ...context, attributes: externalAttributes };
  // Check only actual references: the document index deliberately excludes
  // images, source snippets and other non-AsciiDoc resources.
  for (const { resolved, kind, attrs } of references.values()) {
    const [target, fragment] = resolved.split("#", 2);
    const checkFragment = (preview || context.fileAnchors) && kind === "xref" && fragment && !fileAnchors.has(target);
    if (!target || (!checkFragment && files.has(target)) || /^(?:\w+:\/\/|mailto:|data:|\/\/)/i.test(target)) continue;
    if (kind === "xref" && !antoraContext.isAntora && !/[/:$.]/.test(target)) continue;
    const path = await resourcePath({ ...resources, attributes: attrs }, kind, target);
    if (path) {
      files.add(target);
      if (!checkFragment || !/\.(?:adoc|asciidoc|asc|ad)$/i.test(path)) continue;
      let ids = context.fileAnchors?.get(path) ?? fileAnchors.get(path);
      if (!ids && !context.fileAnchors) {
        const bytes = await readPreviewResource(path, 4 * 1024 * 1024);
        if (!bytes) continue;
        const config = await loadAsciidoctorConfigChain(path, workspacePath);
        context.warnings?.push(...config.warnings);
        const component = await buildAntoraContext(path, workspacePath, context.discovery);
        const other = parseAsciiDoc(bytes.toString("utf8"), { ...component.attributes, ...config.attributes, ...settings.customAttributes });
        ids = new Set(other.anchors.map(anchor => anchor.id));
        fileAnchors.set(path, ids);
      }
      if (ids) fileAnchors.set(target, ids);
    } else if (antoraContext.isAntora && kind === "xref") {
      const canonical = await lookup(target);
      if (canonical) aliases.set(target, relative(dirname(filePath), canonical).split(sep).join("/"));
    }
  }
  const inspectionContext = {
    filePath, antoraContext, antoraComponents: resources.antoraComponents, pageAliases: aliases,
    knownAnchors, workspaceFiles: files, fileAnchors, inactiveLines,
    externalAttributes, configAttributes: context.attributes,
    customAttributes: preview ? externalAttributes : settings.customAttributes,
    disabledInspections: allRules ? [] : settings.disabledInspections,
    enabledInspections: inspectionIds,
  };
  return runInspections(doc, doc.source, inspectionContext);
}

export async function handleRenderPreview(input: PreviewInput, handle?: SettingsHandle): Promise<RpcOutput<typeof asciidocRenderPreviewRpc>> {
  const start = performance.now();
  const settings = await settingsFor(handle, input.settingsOverride);
  const { context, expanded, rendered } = await prepare(input, settings, true);
  // Quick fixes and outline navigation must address the original buffer, not
  // lines inserted by includes or removed by conditional preprocessing.
  const original = rendered.source === input.source ? rendered : parseAsciiDoc(input.source, context.attributes);
  const diagnostics = await inspect(original, context, settings, { rendered, expanded });
  const html = renderAsciiDocHtml(rendered, {
    themeMode: input.themeMode, themeColors: input.themeColors, previewTheme: settings.previewTheme,
    zoomPercent: settings.zoomPercent, enableCodeExecution: settings.enableCodeExecution, antoraContext: context.antoraContext,
    lineMap: expanded.lineMap,
  });
  return {
    html: settings.safeMode === "secure" ? html : await inlinePreviewImages(html, context),
    markdown: renderAsciiDocToMarkdown(rendered), outline: buildOutline(original), diagnostics,
    attributes: rendered.attributes, antoraContext: context.antoraContext, includedFiles: expanded.includedFiles,
    configFiles: context.configFiles, preprocessorWarnings: [...context.warnings, ...expanded.warnings],
    lineMap: expanded.lineMap, hasExpandedIncludes: expanded.hasExpandedIncludes, renderMs: performance.now() - start,
  };
}

export async function analyzeAgentFile(input: FileContext, inspections: boolean, handle: SettingsHandle, signal: AbortSignal) {
  const [settings, source] = await Promise.all([settingsFor(handle), readWorkspaceFile(input, signal)]);
  const context = await documentContext(input, settings);
  const doc = parseAsciiDoc(source, context.attributes);
  if (!inspections) return { outline: buildOutline(doc), attributes: doc.attributes, antoraContext: context.antoraContext };
  const diagnostics = await inspect(doc, context, settings, undefined, true);
  return { diagnostics };
}

export async function handleIndexWorkspace(input: RpcInput<typeof asciidocIndexWorkspaceRpc>, handle?: SettingsHandle): Promise<RpcOutput<typeof asciidocIndexWorkspaceRpc>> {
  const settings = await settingsFor(handle);
  workspaces.delete(resolve(input.workspacePath));
  const { pageAliases, ...result } = await indexWorkspaceAsciiDoc(input.workspacePath, {
    query: input.query, includeDiagnostics: settings.enableInspections && input.includeDiagnostics !== false,
    disabledInspections: settings.disabledInspections, customAttributes: settings.customAttributes,
    runDiagnosticsFn(doc, _source, context) {
      return inspect(doc, { ...context, attributes: doc.externalAttributes }, settings);
    },
  });
  return result;
}

export async function handleExport(input: RpcInput<typeof asciidocExportRpc>, handle?: SettingsHandle): Promise<RpcOutput<typeof asciidocExportRpc>> {
  const settings = await settingsFor(handle);
  const source = input.source ?? await readWorkspaceFile(input);
  const { context, expanded, rendered } = await prepare({ ...input, source }, settings);
  if (context.warnings.length) return { ok: false, format: input.format, backendUsed: "none", message: context.warnings.join("\n") };
  const html = renderAsciiDocHtml(rendered, { standalone: true, antoraContext: context.antoraContext });
  return exportAsciiDoc({ ...input, filePath: context.filePath, workspacePath: context.workspacePath,
    source: expanded.expandedSource, html, requiredIncludeErrors: expanded.requiredIncludeErrors });
}

// Never recurse through an unchecked directory symlink, follow a destination
// symlink or truncate an existing document (including a hard link).
async function createFile(workspace: string, target: string, content: string) {
  const output = await ensureConfinedOutputParent(workspace, target);
  await writeFile(output, content, { flag: "wx" });
  workspaces.delete(workspace);
}

export async function handleConvertMarkdown(input: RpcInput<typeof asciidocConvertMarkdownRpc>): Promise<RpcOutput<typeof asciidocConvertMarkdownRpc>> {
  const filePath = input.filePath && resolve(input.filePath);
  let source = input.source;
  if (source === undefined) {
    if (!filePath || !/\.(?:md|markdown)$/i.test(filePath)) throw new Error("Provide Markdown source or a .md file");
    source = await readWorkspaceFile({ filePath });
  }
  const result = convertMarkdownToAsciiDoc(source);
  if (!input.writeFile) return result;
  const name = input.outputPath ?? (filePath && `${basename(filePath, extname(filePath))}.adoc`);
  if (!name) throw new Error("A path is required to save the conversion");
  const base = filePath ? dirname(filePath) : process.cwd();
  const outputPath = resolve(base, name);
  if (!/\.adoc$/i.test(outputPath) || outputPath === filePath) throw new Error("Choose a new .adoc output file");
  await createFile(base, outputPath, result.asciidoc);
  return { ...result, outputPath };
}

export async function handleRefactorInclude(input: RpcInput<typeof asciidocRefactorIncludeRpc>, handle?: SettingsHandle): Promise<RpcOutput<typeof asciidocRefactorIncludeRpc>> {
  const { filePath, workspacePath } = paths(input);
  const { source, startLine, endLine } = input;
  // Keep the original terminators on untouched and extracted lines, even for
  // a draft with mixed LF and CRLF endings.
  const lines = source.split(/(?<=\n)|(?<=\r)(?!\n)/);
  if (/[\r\n]$/.test(source)) lines.push("");
  if (startLine < 1 || endLine < startLine || endLine > lines.length) throw new RangeError("Invalid include line range");
  const index = startLine - 1;
  const terminator = (line: string) => line.match(/(?:\r\n?|\n)$/)?.[0] ?? "";
  if (input.mode === "extract") {
    const target = input.targetRelativePath?.trim();
    if (!target || isAbsolute(target) || /[\[\]{}\r\n\0\\:]/.test(target)) throw new Error("Choose a relative include path");
    const targetFilePath = resolve(dirname(filePath), target);
    if (targetFilePath === filePath) throw new Error("Cannot extract into the source document");
    const name = relative(dirname(filePath), targetFilePath).split(sep).join("/");
    const ending = terminator(lines[endLine - 1] || lines[endLine - 2] || "");
    const extracted = lines.splice(index, endLine - index, `include::${name}[]${ending}`);
    await createFile(workspacePath, targetFilePath, extracted.join(""));
    return { updatedSource: lines.join(""), targetFilePath, message: `Extracted ${name}` };
  }
  const context = await documentContext(input, await settingsFor(handle));
  if (context.warnings.length) throw new Error(context.warnings[0]);
  const before = lines.slice(0, index).join("");
  const line = lines[index].replace(/[\r\n]+$/, "");
  const directive = parseAsciiDoc(before + line).includes.find(entry => entry.line === startLine);
  if (!directive) throw new Error(`No include directive on line ${startLine}`);
  // Never relax confinement for destructive operations. Earlier includes can
  // themselves assign attributes, so expand that prefix when necessary.
  const safeMode = context.safeMode === "unsafe" ? "safe" : context.safeMode;
  const prior = before.includes("include::") ? await preprocessAsciiDoc({ ...context, safeMode, source: before }) : undefined;
  if (prior?.requiredIncludeErrors.length) throw new Error(prior.requiredIncludeErrors[0]);
  const prefix = prior ?? evaluatePrefixConditionals(before, index, context.attributes);
  if (!prefix.active) throw new Error(`Include on line ${startLine} is inactive`);
  const expanded = await preprocessAsciiDoc({
    ...context, safeMode, attributes: prefix.attributes, source: line,
    // The prefix already applied (and may have unset) the intrinsic attributes.
    antoraContext: { ...context.antoraContext, attributes: {} },
  });
  const targetFilePath = expanded.includedFiles[0];
  if (expanded.warnings.length || !targetFilePath) throw new Error(expanded.warnings[0] ?? "Include could not be expanded");
  const end = terminator(lines[index]);
  const eol = end || source.match(/\r\n?|\n/)?.[0] || "\n";
  if (input.deleteIncludedFile === true) {
    const root = await realpath(workspacePath);
    const target = resolveAttributes(directive.target.trim(), prefix.attributes);
    const expected = resolve(root, relative(workspacePath, dirname(filePath)), target);
    if (!isWithin(root, targetFilePath) || expected !== targetFilePath || !(await lstat(targetFilePath)).isFile()) {
      throw new Error("Cannot delete an indirect include or a file outside the workspace");
    }
    if (["lines", "tag", "tags"].some(key => Object.hasOwn(directive.attributes, key))) {
      throw new Error("Cannot delete a partially selected include");
    }
    const bytes = await readPreviewResource(targetFilePath, 16 * 1024 * 1024);
    const original = bytes && isUtf8(bytes) ? bytes.toString("utf8") : undefined;
    if (original === undefined || original.replace(/\r\n?/g, "\n").replace(/\n$/, "") !== expanded.expandedSource) {
      throw new Error("Cannot delete a changed or lossy include");
    }
    // Preserve the complete physical source, including mixed or final EOLs.
    lines[index] = original + (terminator(original) ? "" : end);
  } else lines[index] = expanded.expandedSource.replaceAll("\n", eol) + end;
  const updatedSource = lines.join("");
  if (input.deleteIncludedFile === true) {
    await unlink(targetFilePath);
    workspaces.delete(workspacePath);
  }
  return { updatedSource, targetFilePath, message: `Inlined ${directive.target}` };
}

export async function handleRunSnippet(input: RpcInput<typeof asciidocRunSnippetRpc>, handle?: SettingsHandle): Promise<RpcOutput<typeof asciidocRunSnippetRpc>> {
  const settings = await settingsFor(handle);
  if (settings.enableCodeExecution !== true) return {
    ok: false, exitCode: null, stdout: "", stderr: "", durationMs: 0, error: "Code execution is disabled in AsciiDoc settings",
  };
  return runCodeSnippet({ ...input, ...paths(input), enableCodeExecution: true });
}

function externalUrl(target: string) {
  return /^(?:https?:\/\/|mailto:)/i.test(target) && URL.canParse(target);
}

export async function handleResolveTarget(input: TargetInput, handle?: SettingsHandle): Promise<RpcOutput<typeof asciidocResolveTargetRpc>> {
  const settings = await settingsFor(handle);
  const value = input.target.trim();
  const macro = /^(xref|include|image|link)::?(.*)$/.exec(value);
  const raw = macro?.[1] === input.kind ? macro[2].replace(/\[.*\]$/, "") : value;
  if (!raw || /[\0-\x1f]/.test(raw)) return { resolved: false, reason: "Invalid target" };
  if (externalUrl(raw)) return { resolved: true, externalUrl: raw };
  if (input.kind === "include" && settings.safeMode === "secure") return { resolved: false, reason: "Includes are disabled in secure mode" };
  const context = await documentContext(input, settings);
  const { filePath, workspacePath } = context;
  const current = await localFile(workspacePath, filePath);
  const doc = current ? parseAsciiDoc(await readFile(current, "utf8"), context.attributes) : undefined;
  const attributes = doc?.attributes ?? context.attributes;
  const target = resolveAttributes(raw, attributes);
  if (externalUrl(target)) return { resolved: true, externalUrl: target };
  const hash = target.indexOf("#");
  const path = hash < 0 ? target : target.slice(0, hash);
  let anchorId = hash < 0 ? undefined : target.slice(hash + 1);
  const local = !path || (input.kind === "xref" && hash < 0 && doc?.anchors.some(anchor => anchor.id === path));
  if (local && path) anchorId = path;
  let targetPath = local ? current : await resourcePath({ ...context, attributes }, input.kind, path);
  if (!targetPath && context.antoraContext.isAntora && input.kind === "xref" && path) {
    const alias = await aliasLookup(context)(path);
    if (alias) targetPath = await localFile(workspacePath, alias);
  }
  if (!targetPath) return { resolved: false, reason: `Target not found in workspace: ${target}` };
  if (!anchorId) return { resolved: true, targetPath, line: 1 };
  const destination = targetPath === current ? doc : parseAsciiDoc(await readFile(targetPath, "utf8"),
    (await documentContext({ filePath: targetPath, workspacePath }, settings)).attributes);
  const anchor = destination?.anchors.find(item => item.id === anchorId);
  if (!anchor) return { resolved: false, targetPath, anchorId, reason: `Anchor not found: ${anchorId}` };
  return { resolved: true, targetPath, line: anchor.line, anchorId };
}
