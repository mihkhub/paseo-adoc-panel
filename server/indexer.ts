import { lstat, readFile } from "node:fs/promises";
import { basename, dirname, relative, resolve } from "node:path";
import { parseAsciiDoc, resolveAttributes, type AsciiDocDocument } from "../shared/asciidoc-ast.ts";
import type { AntoraComponentSummary, AntoraContext, Diagnostic, WorkspaceFileEntry, WorkspaceSymbol } from "../shared/contracts.ts";
import {
  buildAntoraContext, configSource, discoverAntoraComponents, loadAsciidoctorConfigChain, mapBounded, readWarning,
  type ConfigSources,
} from "./config-antora.ts";

export interface WorkspaceIndexResult {
  files: WorkspaceFileEntry[];
  symbols: WorkspaceSymbol[];
  diagnostics: Diagnostic[];
  antoraComponents: AntoraComponentSummary[];
  playbooks: string[];
  todos: WorkspaceSymbol[];
  indexedAt: string;
  partialWarnings: string[];
  /** Workspace-local lookup for target resolution; not part of the RPC payload. */
  pageAliases: Record<string, string>;
}

interface IndexOptions {
  query?: string;
  includeDiagnostics?: boolean;
  disabledInspections?: string[];
  customAttributes?: Record<string, string>;
  runDiagnosticsFn?: (doc: AsciiDocDocument, source: string, context: {
    filePath: string;
    workspacePath: string;
    disabledInspections: string[];
    customAttributes: Record<string, string>;
    antoraContext: AntoraContext;
    antoraComponents: AntoraComponentSummary[];
    pageAliases: Record<string, string>;
    fileAnchors: Map<string, Set<string>>;
  }) => Diagnostic[] | Promise<Diagnostic[]>;
}

export function pageAliasNames(attributes: Record<string, string>) {
  return resolveAttributes(attributes["page-aliases"] ?? "", attributes).split(",").map(name => name.trim()).filter(Boolean);
}

export async function indexWorkspaceAsciiDoc(workspacePath: string, options: IndexOptions = {}): Promise<WorkspaceIndexResult> {
  workspacePath = resolve(workspacePath);
  const discovery = await discoverAntoraComponents(workspacePath);
  const { components, playbooks } = discovery;
  const partialWarnings = [...discovery.warnings];
  const query = options.query?.trim().toLowerCase() ?? "";
  const matches = (text?: string) => !query || !!text?.toLowerCase().includes(query);
  const files: WorkspaceFileEntry[] = [];
  const symbols: WorkspaceSymbol[] = [];
  const todos: WorkspaceSymbol[] = [];
  const diagnostics: Diagnostic[] = [];
  const pageAliases: Record<string, string> = Object.create(null);
  const fileAnchors = new Map<string, Set<string>>();
  const customAttributes = options.customAttributes ?? {};
  const configs = new Map<string, ReturnType<typeof loadAsciidoctorConfigChain>>();
  const sources: ConfigSources = new Map();
  const deferred: { doc: AsciiDocDocument; file: WorkspaceFileEntry; antoraContext: AntoraContext }[] = [];

  async function readDocument(filePath: string) {
    try {
      const info = await lstat(filePath);
      if (!info.isFile()) return;
      const sizeBytes = info.size;
      const antoraContext = await buildAntoraContext(filePath, workspacePath, discovery);
      const metadata = { filePath, sizeBytes, antoraContext };
      if (/\.ya?ml$/i.test(filePath)) return metadata;
      if (sizeBytes > 4 * 1024 * 1024) {
        partialWarnings.push(`${filePath}: document exceeds 4 MiB`);
        return metadata;
      }
      // A config is also an indexable document, but must not prepend itself.
      const configFile = /^\.asciidoctorconfig(?:\.adoc)?$/.test(basename(filePath));
      const key = configFile ? filePath : dirname(filePath);
      let chain = configs.get(key);
      if (!chain) {
        chain = loadAsciidoctorConfigChain(filePath, workspacePath, sources);
        configs.set(key, chain);
      }
      const [config, source] = await Promise.all([chain, configFile
        ? configSource(filePath, partialWarnings, undefined, sources) : readFile(filePath, "utf8")]);
      if (source === undefined) return metadata;
      const attributes = { ...antoraContext.attributes, ...config.attributes, ...customAttributes };
      return { ...metadata, doc: parseAsciiDoc(source, attributes) };
    } catch (error) {
      const warning = readWarning(filePath, error);
      if (warning) partialWarnings.push(warning);
    }
  }

  // Merge in scan order, independent of disk timing. Only retain ASTs that
  // need diagnostics; all other files still contribute aliases and anchors.
  for (let start = 0; start < discovery.files.length; start += 64) {
    const batch = await mapBounded(discovery.files.slice(start, start + 64), 16, readDocument);
    for (const entry of batch) {
      if (!entry) continue;
      const { filePath, sizeBytes, antoraContext } = entry;
      const { isAntora, componentName, moduleName } = antoraContext;
      const doc = "doc" in entry ? entry.doc : undefined;
      const relativePath = relative(workspacePath, filePath);
      const title = doc?.header?.title ?? basename(filePath);
      const aliases = doc ? pageAliasNames(doc.attributes) : [];
      for (const alias of aliases) pageAliases[alias] = filePath;
      if (doc) {
        const add = (kind: WorkspaceSymbol["kind"], name: string, line: number, detail?: string) => {
          if (!matches(name) && !matches(detail) && !matches(relativePath)) return;
          const symbol = { kind, name, line, detail, filePath };
          symbols.push(symbol);
          if (kind === "todo") todos.push(symbol);
        };
        for (const section of doc.sections) add("section", section.title, section.line, section.id);
        for (const anchor of doc.anchors) add("anchor", anchor.id, anchor.line, anchor.reftext);
        for (const attr of doc.attributeEntries) if (!attr.unset) add("attribute", attr.name, attr.line, attr.value);
        for (const todo of doc.todos) add("todo", todo.text, todo.line, todo.kind);
        if (options.includeDiagnostics) fileAnchors.set(filePath, new Set(doc.anchors.map(anchor => anchor.id)));
      }
      if (!matches(relativePath) && !matches(title) && !aliases.some(matches)) continue;
      const file = { filePath, relativePath, title, sizeBytes, isAntora, componentName, moduleName,
        sectionCount: doc?.sections.length ?? 0, diagnosticCount: 0 };
      files.push(file);
      if (doc && options.includeDiagnostics && options.runDiagnosticsFn) deferred.push({ doc, file, antoraContext });
    }
  }
  for (const config of await Promise.all(configs.values())) partialWarnings.push(...config.warnings);
  for (const { doc, file, antoraContext } of deferred) {
    const issues = await options.runDiagnosticsFn!(doc, doc.source, {
      filePath: file.filePath, workspacePath, disabledInspections: options.disabledInspections ?? [], customAttributes,
      antoraComponents: components, antoraContext, pageAliases, fileAnchors,
    });
    file.diagnosticCount = issues.length;
    for (const issue of issues) diagnostics.push({ ...issue, filePath: issue.filePath ?? file.filePath });
  }
  return { files, symbols, diagnostics, todos, pageAliases, antoraComponents: components, playbooks,
    partialWarnings: [...new Set(partialWarnings)].sort(), indexedAt: new Date().toISOString() };
}
