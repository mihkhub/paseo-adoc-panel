import { lstat, readFile } from "node:fs/promises";
import { basename, dirname, relative, resolve } from "node:path";
import { parseAsciiDoc, resolveAttributes, type AsciiDocDocument } from "../shared/asciidoc-ast.ts";
import type { AntoraComponentSummary, AntoraContext, Diagnostic, WorkspaceFileEntry, WorkspaceSymbol } from "../shared/contracts.ts";
import { componentLocation, discoverAntoraComponents, playbookAttributes, scanWorkspace } from "./config-antora.ts";

export interface WorkspaceIndexResult {
  files: WorkspaceFileEntry[];
  symbols: WorkspaceSymbol[];
  diagnostics: Diagnostic[];
  antoraComponents: AntoraComponentSummary[];
  playbooks: string[];
  todos: WorkspaceSymbol[];
  indexedAt: string;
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
  }) => Diagnostic[] | Promise<Diagnostic[]>;
}

async function readDocument(filePath: string) {
  const info = await lstat(filePath).catch(() => undefined);
  if (!info?.isFile()) return;
  // Keep oversized documents visible without constructing an unbounded AST.
  const source = info.size <= 4 * 1024 * 1024 && !/\.ya?ml$/i.test(filePath)
    ? await readFile(filePath, "utf8").catch(() => undefined) : undefined;
  return { filePath, source, sizeBytes: info.size };
}

export async function indexWorkspaceAsciiDoc(workspacePath: string, options: IndexOptions = {}): Promise<WorkspaceIndexResult> {
  workspacePath = resolve(workspacePath);
  const scan = await scanWorkspace(workspacePath);
  const { components, playbooks } = await discoverAntoraComponents(workspacePath, scan);
  const byRoot = new Map(components.map(component => [component.rootDir, component]));
  const defaults = await playbookAttributes(playbooks);
  const query = options.query?.trim().toLowerCase() ?? "";
  const matches = (text?: string) => !query || !!text?.toLowerCase().includes(query);
  const files: WorkspaceFileEntry[] = [];
  const symbols: WorkspaceSymbol[] = [];
  const todos: WorkspaceSymbol[] = [];
  const diagnostics: Diagnostic[] = [];
  const pageAliases: Record<string, string> = Object.create(null);

  // Bound outstanding reads and release each AST before parsing the next file.
  for (let start = 0; start < scan.files.length; start += 8) {
    const batch = await Promise.all(scan.files.slice(start, start + 8).map(readDocument));
    for (const entry of batch) {
      if (!entry) continue;
      const { filePath, sizeBytes, source } = entry;
      const relativePath = relative(workspacePath, filePath);
      let dir = dirname(filePath);
      while (!byRoot.has(dir) && dir !== workspacePath && dir !== dirname(dir)) dir = dirname(dir);
      const component = byRoot.get(dir);
      const { moduleName, family } = component ? componentLocation(filePath, component) : {};
      const attributes = component ? { ...defaults, ...component.attributes } : {};
      const customAttributes = options.customAttributes ?? {};
      const doc = source === undefined ? undefined : parseAsciiDoc(source, { ...attributes, ...customAttributes });
      const title = doc?.header?.title ?? basename(filePath);
      const aliases = doc?.attributes["page-aliases"]
        ? resolveAttributes(doc.attributes["page-aliases"], doc.attributes).split(",").map(name => name.trim()).filter(Boolean) : [];
      for (const alias of aliases) pageAliases[alias] = filePath;
      const fileMatches = matches(relativePath) || matches(title) || aliases.some(matches);
      let diagnosticCount = 0;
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
        if (fileMatches && options.includeDiagnostics && options.runDiagnosticsFn) {
          const issues = await options.runDiagnosticsFn(doc, doc.source, {
            filePath, workspacePath, disabledInspections: options.disabledInspections ?? [], customAttributes,
            antoraComponents: components,
            antoraContext: {
              isAntora: !!component, componentName: component?.name, componentVersion: component?.version,
              componentTitle: component?.title, rootDir: component?.rootDir, moduleName, family, attributes,
            },
          });
          diagnosticCount = issues.length;
          for (const issue of issues) diagnostics.push({ ...issue, filePath: issue.filePath ?? filePath });
        }
      }
      if (fileMatches) files.push({
        filePath, relativePath, title, sizeBytes, isAntora: !!component, componentName: component?.name,
        moduleName, sectionCount: doc?.sections.length ?? 0, diagnosticCount,
      });
    }
  }
  return { files, symbols, diagnostics, todos, pageAliases: { ...pageAliases }, antoraComponents: components, playbooks, indexedAt: new Date().toISOString() };
}
