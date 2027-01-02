import { defineRpc, defineSettings } from "@getpaseo/plugin";
import { z } from "zod";
import type { OutlineNode } from "./asciidoc-ast.ts";

export type { OutlineNode };
/** Plugin identifier; must match package.json "name" and paseo-plugin.json "id". */
export const PLUGIN_ID = "adoc-panel";
/** Plugin version; must stay in sync with package.json "version". */
export const PLUGIN_VERSION = "0.3.2";
export const PLUGIN_VERSION_LABEL = `v${PLUGIN_VERSION}`;
export const PLUGIN_DISPLAY_NAME = "Paseo AsciiDoc";
export const PLUGIN_REPOSITORY_URL = "https://github.com/mihkhub/paseo-adoc-panel";
export const ASCIIDOC_SETTINGS_ID = "asciidoc-settings";
export const ASCIIDOC_FILE_PANEL_ID = "asciidoc";
export const ASCIIDOC_EXPLORER_PANEL_ID = "asciidoc-explorer";
export const ASCIIDOC_FILE_EXTENSIONS = ["adoc", "asciidoc", "ad", "asc"] as const;
export const ASCIIDOC_FILENAMES = [".asciidoctorconfig"] as const;

export const SafeModeSchema = z.enum(["unsafe", "safe", "server", "secure"]);
export const LayoutModeSchema = z.enum(["split", "preview", "editor"]);
export const SplitDirectionSchema = z.enum(["vertical", "horizontal"]);
export const PreviewPositionSchema = z.enum(["right", "left"]);
export const PreviewRendererSchema = z.enum(["html", "markdown"]);
export const PreviewThemeSchema = z.enum(["auto", "light", "dark", "antora"]);
export type SafeMode = z.infer<typeof SafeModeSchema>;
export type LayoutMode = z.infer<typeof LayoutModeSchema>;
export type SplitDirection = z.infer<typeof SplitDirectionSchema>;
export type PreviewPosition = z.infer<typeof PreviewPositionSchema>;
export type PreviewRenderer = z.infer<typeof PreviewRendererSchema>;
export type PreviewTheme = z.infer<typeof PreviewThemeSchema>;

const stringMap = z.record(z.string(), z.string());
export const AsciiDocSettingsSchema = z.object({
  defaultLayout: LayoutModeSchema.default("split"),
  splitDirection: SplitDirectionSchema.default("vertical"),
  previewPosition: PreviewPositionSchema.default("right"),
  previewRenderer: PreviewRendererSchema.default("html"),
  safeMode: SafeModeSchema.default("safe"),
  previewTheme: PreviewThemeSchema.default("auto"),
  zoomPercent: z.number().min(50).max(200).default(100),
  softWrap: z.boolean().default(true),
  oneSentencePerLine: z.boolean().default(true),
  blankLinesAfterHeader: z.int().min(0).max(3).default(1),
  enableInspections: z.boolean().default(true),
  disabledInspections: z.array(z.string()).default([]),
  enableCodeExecution: z.boolean().default(false),
  customAttributes: stringMap.default({}),
  showStructureOutline: z.boolean().default(true),
  syncScroll: z.boolean().default(true),
});
export type AsciiDocSettings = z.infer<typeof AsciiDocSettingsSchema>;
export const asciidocSettings = defineSettings({
  id: ASCIIDOC_SETTINGS_ID,
  scope: "host",
  version: 1,
  schema: AsciiDocSettingsSchema,
});

// Zod 4 applies field defaults even inside .partial(). A preview override must
// leave unspecified host settings intact, including security preferences.
const settingsFields = AsciiDocSettingsSchema.shape;
const settingsOverride = z.object(Object.fromEntries(
  Object.entries(settingsFields).map(([key, field]) => [key, field.removeDefault()]),
) as { [K in keyof AsciiDocSettings]: ReturnType<(typeof settingsFields)[K]["removeDefault"]> }).partial();

export const OutlineNodeSchema: z.ZodType<OutlineNode> = z.object({
  id: z.string(),
  title: z.string(),
  kind: z.enum(["section", "block", "image", "include", "anchor"]),
  level: z.int().nonnegative(),
  line: z.int().positive(),
  endLine: z.int().positive(),
  anchorId: z.string().optional(),
  blockStyle: z.string().optional(),
  target: z.string().optional(),
  children: z.array(z.lazy(() => OutlineNodeSchema)),
});

export const QuickFixSchema = z.object({
  title: z.string(),
  startLine: z.int().positive(),
  startCol: z.int().nonnegative(),
  endLine: z.int().positive(),
  endCol: z.int().nonnegative(),
  replacement: z.string(),
});
export type QuickFix = z.infer<typeof QuickFixSchema>;

export const DiagnosticSchema = z.object({
  ruleId: z.string(),
  severity: z.enum(["error", "warning", "weak_warning", "info"]),
  message: z.string(),
  line: z.int().positive(),
  column: z.int().nonnegative(),
  endColumn: z.int().nonnegative(),
  filePath: z.string().optional(),
  quickFixes: z.array(QuickFixSchema),
  suppressed: z.boolean().optional(),
});
export type Diagnostic = z.infer<typeof DiagnosticSchema>;

export const AntoraContextSchema = z.object({
  isAntora: z.boolean(),
  componentName: z.string().optional(),
  componentVersion: z.string().optional(),
  componentTitle: z.string().optional(),
  moduleName: z.string().optional(),
  family: z.string().optional(),
  rootDir: z.string().optional(),
  playbookPath: z.string().optional(),
  attributes: stringMap,
});
export type AntoraContext = z.infer<typeof AntoraContextSchema>;

export const WorkspaceSymbolSchema = z.object({
  kind: z.enum(["section", "anchor", "attribute", "todo"]),
  name: z.string(),
  detail: z.string().optional(),
  filePath: z.string(),
  line: z.int().positive(),
});
export type WorkspaceSymbol = z.infer<typeof WorkspaceSymbolSchema>;

export const WorkspaceFileEntrySchema = z.object({
  filePath: z.string(),
  relativePath: z.string(),
  title: z.string(),
  sizeBytes: z.int().nonnegative(),
  isAntora: z.boolean(),
  componentName: z.string().optional(),
  moduleName: z.string().optional(),
  sectionCount: z.int().nonnegative(),
  diagnosticCount: z.int().nonnegative(),
});
export type WorkspaceFileEntry = z.infer<typeof WorkspaceFileEntrySchema>;

export const AntoraComponentSummarySchema = z.object({
  name: z.string(),
  version: z.string(),
  title: z.string().optional(),
  rootDir: z.string(),
  antoraYmlPath: z.string(),
  modules: z.array(z.string()),
  attributes: stringMap,
});
export type AntoraComponentSummary = z.infer<typeof AntoraComponentSummarySchema>;

export const PreviewLineMapEntrySchema = z.object({
  renderedLine: z.number().int().min(1),
  sourceFile: z.string(),
  sourceLine: z.number().int().min(1),
});

// Paseo 0.22.4 validates wire names against /^[a-z][a-z0-9._-]*$/.
const fileContext = { filePath: z.string(), workspacePath: z.string().optional() };
export const asciidocRenderPreviewRpc = defineRpc({
  name: "asciidoc.render-preview",
  input: z.object({
    ...fileContext,
    source: z.string(),
    themeMode: z.enum(["light", "dark"]).optional(),
    themeColors: stringMap.optional(),
    settingsOverride: settingsOverride.optional(),
  }),
  output: z.object({
    html: z.string(),
    markdown: z.string(),
    outline: z.array(OutlineNodeSchema),
    diagnostics: z.array(DiagnosticSchema),
    attributes: stringMap,
    antoraContext: AntoraContextSchema,
    includedFiles: z.array(z.string()),
    configFiles: z.array(z.string()),
    preprocessorWarnings: z.array(z.string()),
    lineMap: z.array(PreviewLineMapEntrySchema).optional(),
    hasExpandedIncludes: z.boolean().optional(),
    renderMs: z.number(),
  }),
});

export const asciidocIndexWorkspaceRpc = defineRpc({
  name: "asciidoc.index-workspace",
  input: z.object({
    workspacePath: z.string(),
    query: z.string().optional(),
    includeDiagnostics: z.boolean().optional(),
  }),
  output: z.object({
    files: z.array(WorkspaceFileEntrySchema),
    symbols: z.array(WorkspaceSymbolSchema),
    diagnostics: z.array(DiagnosticSchema),
    antoraComponents: z.array(AntoraComponentSummarySchema),
    playbooks: z.array(z.string()),
    todos: z.array(WorkspaceSymbolSchema),
    indexedAt: z.string(),
    partialWarnings: z.array(z.string()).optional(),
  }),
});

export const ExportFormatSchema = z.enum(["html", "pdf", "docx"]);
export type ExportFormat = z.infer<typeof ExportFormatSchema>;
export const asciidocExportRpc = defineRpc({
  name: "asciidoc.export",
  input: z.object({
    ...fileContext,
    source: z.string().optional(),
    format: ExportFormatSchema,
    outputPath: z.string().optional(),
    previewOnly: z.boolean().optional(),
  }),
  output: z.object({
    ok: z.boolean(),
    format: ExportFormatSchema,
    outputPath: z.string().optional(),
    backendUsed: z.string(),
    htmlPreview: z.string().optional(),
    message: z.string(),
  }),
});

export const asciidocConvertMarkdownRpc = defineRpc({
  name: "asciidoc.convert-markdown",
  input: z.object({
    filePath: z.string().optional(),
    source: z.string().optional(),
    writeFile: z.boolean().optional(),
    outputPath: z.string().optional(),
  }),
  output: z.object({
    asciidoc: z.string(),
    outputPath: z.string().optional(),
    warnings: z.array(z.string()),
  }),
});

export const asciidocRefactorIncludeRpc = defineRpc({
  name: "asciidoc.refactor-include",
  input: z.object({
    ...fileContext,
    mode: z.enum(["extract", "inline"]),
    source: z.string(),
    startLine: z.int().positive(),
    endLine: z.int().positive(),
    targetRelativePath: z.string().optional(),
    deleteIncludedFile: z.boolean().optional(),
  }),
  output: z.object({ updatedSource: z.string(), targetFilePath: z.string(), message: z.string() }),
});

export const asciidocRunSnippetRpc = defineRpc({
  name: "asciidoc.run-snippet",
  input: z.object({
    ...fileContext,
    language: z.string(),
    code: z.string(),
    timeoutMs: z.number().optional(),
  }),
  output: z.object({
    ok: z.boolean(),
    exitCode: z.number().nullable(),
    stdout: z.string(),
    stderr: z.string(),
    durationMs: z.number(),
    error: z.string().optional(),
  }),
});

export const asciidocResolveTargetRpc = defineRpc({
  name: "asciidoc.resolve-target",
  input: z.object({
    ...fileContext,
    target: z.string(),
    kind: z.enum(["xref", "include", "image", "link"]),
  }),
  output: z.object({
    resolved: z.boolean(),
    targetPath: z.string().optional(),
    line: z.int().positive().optional(),
    anchorId: z.string().optional(),
    externalUrl: z.string().optional(),
    reason: z.string().optional(),
  }),
});
