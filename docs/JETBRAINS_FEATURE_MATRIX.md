# JetBrains AsciiDoc feature matrix

Reference: [JetBrains Marketplace 7391-asciidoc](https://plugins.jetbrains.com/plugin/7391-asciidoc), the [asciidoctor-intellij-plugin project](https://github.com/asciidoctor/asciidoctor-intellij-plugin) and its [user guide](https://intellij-asciidoc-plugin.ahus1.de/docs/users-guide/features). This compares workflows, not API or rendering compatibility. The Paseo plugin implements its own parser, transformations and renderers in TypeScript. It does not load the IntelliJ plugin, a JVM, JRuby or Asciidoctor.js.

Paths below are relative to the repository root. [The user guide](../README.md) covers setup, keys, defaults and operating limits.

## Editing and preview

| JetBrains workflow | Paseo implementation | Platform difference |
| --- | --- | --- |
| AsciiDoc file type and PSI tree | `shared/asciidoc-ast.ts` parses headers, front matter, attributes, sections, anchors, blocks, tables, macros, includes and references. `index.client.tsx` registers the file panel. | A source snapshot and line ranges replace PSI elements and IDE indexes. The document title is separate from the section hierarchy. |
| Source editor and toolbar | `client/adoc-panel.tsx` uses Paseo file access. `shared/asciidoc-editing.ts` toggles bold, italic, monospace, highlight, strike-through and heading level, and creates links. | Edits replace text and return a selection in the draft. This is not an IntelliJ language editor with injected-language services. |
| Statement completion and live templates | `client/adoc-panel.tsx` uses `getCompletions` and `LIVE_TEMPLATES` from `shared/asciidoc-editing.ts` for attributes, anchors, source languages, macros and templates. The shared `applySmartEnter` helper handles lists, source blocks and macro brackets. | The Insert menu offers explicit choices. The helper is not itself a registered Enter binding. Templates insert text, not editable IntelliJ template variables. |
| Live preview, split editor and navigation | `client/adoc-panel.tsx` starts with local rendering, then requests `asciidoc.render-preview`. `shared/asciidoc-renderer.ts` generates HTML for Paseo `HtmlFrame`, or Markdown for the host renderer. | `HtmlFrame` replaces JCEF. Cursor sync and block clicks use line markers, not a shared IDE scroll model. Expanded includes can shift positions. Markdown has no frame bridge, interactive tabs or code toolbar. |
| Table of contents, callouts, code, diagrams and math | `shared/asciidoc-renderer.ts` renders headings, TOCs, lists, tables, admonitions, footnotes, collapsible blocks, tabs and highlighted listings. | Highlighting is token-based. PlantUML, Mermaid, Graphviz, ditaa and Kroki blocks show source, not generated graphics. Math macros show text, not typeset equations. Passthrough HTML is restricted. |
| Table editor and paste | `shared/asciidoc-editing.ts` creates tables, converts rectangular CSV, TSV and Markdown tables, and implements ten row/column operations. | Structural edits target ordinary pipe tables. The editor rejects unsafe cases such as spans, nested tables, multiline cells and custom separators. It protects header/footer rows and the last row or column. |
| Reformat code | `formatAsciiDocDocument` in `shared/asciidoc-editing.ts` adjusts heading gaps, paragraph line breaks, list spacing, trailing whitespace and the final newline. | Sentence splitting is heuristic. The formatter preserves front matter and verbatim content; it is not an IntelliJ code-style profile. |
| Intentions | `shared/asciidoc-editing.ts` converts inline admonitions to blocks, assigns explicit section IDs, and switches image alt text, width and height between named and positional forms. | Cursor-local transformations, not a project-wide rename or find-usages engine. |
| Extract and inline includes | `server/handlers.ts` implements `asciidoc.refactor-include`: extract creates a new file and substitutes a directive; inline expands a directive at the starting line. | The daemon does not save the parent. Inlining is workspace-bound, even in unsafe mode. Deleting a directly included file requires an explicit request. There is no multi-file undo transaction. |

## Inspections and suppressions

The rules below are the **Paseo catalog** in `shared/asciidoc-inspections.ts`, grouped by the corresponding [JetBrains editor checks](https://intellij-asciidoc-plugin.ahus1.de/docs/users-guide/features/editor#inspections). The IDs, severities and fixes describe this port, not every version of the upstream plugin. A dash means the rule has no automatic content replacement. Warnings and errors are enabled by default unless marked otherwise.

| JetBrains check | Paseo ID | Severity | Paseo content fix or condition |
| --- | --- | --- | --- |
| Heading style | `AsciiDocHeadingStyle` | Warning | Convert Markdown or recognized underlined headings to leading equals signs. |
| Page break | `AsciiDocPageBreak` | Warning | Normalize to `<<<`. |
| Thematic break | `AsciiDocHorizontalRule` | Warning | Replace `---`, `***` or `___` with `'''` outside enclosed blocks. |
| Continued attribute | `AsciiDocAttributeContinuation` | Warning | Replace trailing ` +` with a space and backslash. |
| Source listing | `AsciiDocListingStyle` | Warning | Convert backtick fences or a source open block to `----` delimiters. |
| Empty anchor | `AsciiDocAnchorWithoutId` | Warning | — Supply an ID. |
| Reference resolution | `AsciiDocLinkResolve` | Error | — Requires the relevant anchor, file or page lookup data. |
| ID syntax | `AsciiDocReferencePattern` | Error | Replace invalid characters or prefix an invalid starting character with `_`. |
| Description length | `AsciiDocDescriptionLength` | Warning | — Flags more than 155 Unicode code points. |
| Missing page description | `AsciiDocDescriptionExists` | Warning, off | — Requires an Antora page and explicit enablement in the inspection context. |
| Antora page extension | `AsciiDocXrefWithFileExtension` | Warning | Insert `.adoc` before the fragment. |
| Natural cross-reference | `AsciiDocXrefWithNaturalCrossReference` | Warning | Substitute the section ID when the title resolves. |
| Antora page alias | `AsciiDocXrefToPageAlias` | Warning | Use the canonical target when an alias mapping is available; keep the fragment. |
| Cross-document shorthand | `AsciiDocInterDocumentShorthandXref` | Warning | Rewrite `<<file.adoc#id,label>>` as `xref:file.adoc#id[label]`. |
| Inline macro written as a block | `AsciiDocBlockMacroShouldBeInlineMacro` | Warning | Use one colon for recognized inline macros such as `xref:`. |
| Block or preprocessor macro written inline | `AsciiDocInlineMacroShouldBeBlockOrPreprocessorMacro` | Warning | Use two colons for directives such as `include::`. |
| Attribute resolution | `AsciiDocAttributeShouldBeDefined` | Warning | — Checks built-ins and supplied attribute definitions. |
| Obsolete passthrough | `AsciiDocObsoletePassthrough` | Warning | Replace `$$text$$` with `+++text+++`. |
| Antora module resolution | `AsciiDocUnresolvedAntoraModule` | Error | — Requires component/module inventory. |

`server/handlers.ts` checks the original draft for preview fixes and outline positions, even though it renders expanded source. The workspace index checks saved documents. Host switches can disable inspections, but removing an ID from `disabledInspections` does not explicitly enable a default-off rule. The separate `asciidoc_inspect` agent tool requests all 19 rules and still honors source suppressions.

`runInspections` skips suppressed diagnostics by default. As in the JetBrains editor, put `// suppress inspection "AsciiDocReferencePattern"` **immediately above** the affected line, or put `// suppress inspection "AsciiDocLinkResolve" for whole file` at the top. For several rules, separate quoted IDs with commas on one directive. Suppression helpers insert comments; they do not change the underlying issue. `applyQuickFix` uses one-based lines and zero-based UTF-16 columns with an exclusive end.

## Project support, output and tools

| JetBrains workflow | Paseo implementation | Platform difference |
| --- | --- | --- |
| Structure, breadcrumbs and symbol search | `buildOutline` and `getBreadcrumbsAtLine` in `shared/asciidoc-ast.ts` describe the current document. `server/indexer.ts` indexes files, sections, anchors, attributes, TODO/FIXME comments and optional diagnostics. `client/explorer-panel.tsx` displays five filterable tabs. | A bounded scan of saved files replaces IntelliJ project indexes. The UI filters displayed results, not arbitrary full text. Use Refresh to rescan. |
| Navigate to declaration or resource | `server/handlers.ts` implements `asciidoc.resolve-target` for xrefs, includes, images and links. `server/config-antora.ts` resolves Antora coordinates. | Results identify a path, anchor, line, external URL or unresolved reason, not a PSI reference. The resolver reads saved files rather than the open draft. |
| Antora projects | `shared/asciidoc-ast.ts` parses resource IDs. `server/config-antora.ts` discovers `antora.yml`, modules, resource families and playbooks. `server/indexer.ts` collects page aliases. | Local workspace only. The YAML subset handles common mappings, lists and scalar attributes. No remote content checkout, Antora site generation or extension loading. |
| `.asciidoctorconfig` | `server/config-antora.ts` walks ancestors from the workspace toward the document, reading `.asciidoctorconfig` then `.asciidoctorconfig.adoc` in each directory and defining `asciidoctorconfigdir`. | Reads regular config files, not symlinked files. No IDE project service or Ruby extension evaluation. |
| Includes and conditional rendering | `server/preprocessor.ts` expands local includes with `lines`, `tag`/`tags`, `indent`, `leveloffset` and optional targets. It evaluates `ifdef`, `ifndef`, simple `ifeval` comparisons and `endif`. | The plugin implements its own include policy, recursion and size limits. It does not fetch URL includes. |
| HTML export | `shared/asciidoc-renderer.ts` and `server/exporter.ts` produce standalone HTML with inline CSS. | No converter needed. The standalone document omits the frame script and code controls, and shows all tab panels. Referenced assets are not bundled. |
| PDF export | `server/exporter.ts` checks for `asciidoctor-pdf`, then `pandoc`. | Optional executables on the daemon, not bundled engines. If both are absent, the output is print-ready HTML, **not** a PDF. |
| DOCX export | `server/exporter.ts` passes rendered HTML to `pandoc`. | Pandoc is required for DOCX. No substitute file is produced if it is absent. |
| Markdown conversion | `convertMarkdownToAsciiDoc` in `shared/asciidoc-renderer.ts` handles headings, lists, quotes, alerts, code fences, tables, links, images and inline styles. `client/explorer-panel.tsx` previews pasted text or a file via `asciidoc.convert-markdown`. | Copy the result or save a new `.adoc` file. Existing files are not overwritten. Conversion is separate from the AsciiDoc-to-Markdown preview and is not a lossless round trip. |
| Run code from listings | `server/exporter.ts` maps allowed language labels to Bash, Node, Python 3, Ruby or Go. `asciidoc.run-snippet` returns output, exit status and duration. | Off by default. Runs a temporary file on the daemon, not a persistent IDE terminal. Limits on time and output do not sandbox the process. |
| Plugin preferences and keymap | `shared/contracts.ts` defines `asciidoc-settings`; `client/settings-screen.tsx` edits the host document. `index.client.tsx` registers 14 editor bindings, two workspace bindings, one global binding and `/asciidoc`. | Host settings and Paseo actions replace IntelliJ profiles, registry flags and IDE keymaps. |
| Paseo agent integration | `index.server.ts` contributes `asciidoc_inspect`, `asciidoc_outline` and `asciidoc_convert_markdown` via `agent.open.before` for compatible sessions. | A Paseo-specific entry point, not an IntelliJ action. These read-only tools can return document data to the agent provider. They do not run code or export files. |
