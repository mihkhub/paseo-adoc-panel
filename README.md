# Paseo AsciiDoc

Edit AsciiDoc beside a live preview, check references and formatting, search a documentation workspace, and export a draft. This is a pure TypeScript implementation of workflows from the [JetBrains AsciiDoc plugin](https://plugins.jetbrains.com/plugin/7391-asciidoc), not a wrapper around IntelliJ or Asciidoctor. See the [feature matrix](docs/JETBRAINS_FEATURE_MATRIX.md) for the implementation and differences by feature.

## Install from a checkout

Use a Paseo daemon **>=0.22.0** and app **>0.19.2**, as specified in [paseo-plugin.json](paseo-plugin.json). Run the following from the repository root on the daemon machine. Use Node.js 24 and npm for development. The plugin has no external runtime npm dependencies; Paseo supplies the SDK, React, React Native and Zod.

Paseo plugins are trusted, unsandboxed code. Review the source and enable plugins under **Settings → Plugins** on the intended host only if you trust it. The daemon can access files, processes, credentials and network services on that machine.

```sh
npm ci
npm run typecheck
npm test
paseo plugin install "$PWD"
paseo plugin ls
```

Check that `adoc-panel` is running. Open a `.adoc`, `.asciidoc`, `.ad` or `.asc` file, or `.asciidoctorconfig`, in Paseo's file browser and choose **AsciiDoc**. A local installation uses this checkout directly. After editing plugin code, typecheck it and run `paseo plugin reload adoc-panel`. Use `paseo plugin logs adoc-panel` to diagnose load failures.

## Edit and preview a document

Try this in a new `.adoc` file:

```asciidoc
= Release notes
:toc:
:product: Atlas

== Changes

NOTE: {product} now supports offline editing.

* [x] Update the guide
* [ ] Review the examples

See <<_changes>>.
```

- **Draft and save.** Edit the numbered source in **Split** or **Editor**. Save writes through Paseo's file capability. If the disk copy changes, **Save anyway** overwrites it and **Discard & reload** replaces your draft. If the file was deleted, use **Copy draft** before closing the tab.
- **Preview.** The panel renders locally while waiting for the daemon, which receives the draft after a 280 ms pause. The daemon adds project configuration, includes and workspace checks. If the request fails, the local preview remains available without that project context. HTML supports a table of contents, sections, links, images, lists, callouts, admonitions, tables, footnotes, collapsible blocks, tabs and highlighted listings. Markdown is the fallback if the HTML frame is unavailable and lacks the frame's interactive controls. Diagrams display source; math macros display text.
- **Layout.** The tab remembers layout, outline and diagnostics visibility, and zoom. Narrow layouts stack the split panes and hide the outline by default. Select the zoom percentage to reset HTML zoom to 100%. Click a preview block to jump to its source line. Includes and conditional blocks can shift line positions in the expanded preview.
- **Structure and search.** Use the outline and breadcrumbs to navigate the current source. Open **AsciiDoc Explorer** in the workspace or Explorer area. Switch between **Files**, **Symbols**, **Diagnostics**, **Antora** and **TODOs**, filter the displayed entries, and select a result to open it. Tabs show live item counts, and the active tab and filter query persist in tab state. **Refresh** rescans saved files, not drafts. Symbols include sections, anchors and attributes; TODOs include FIXME comments. The filter is not a full-text search of every paragraph.
- **Editing tools.** Toggle bold, italic, monospace, highlight, strike-through or heading level, or create a link. Choose **Insert** for context-sensitive completions: try `{` for attributes, `<<` for anchors or `[source,` for languages. Live templates include source blocks, admonitions, tables, sidebars, quotes, tabs, diagrams and front matter. Format, Tools and Refactor menus show native Paseo shortcut badges. The panel status bar and Explorer footer pin an interactive version pill (tap to copy runtime info) and a quick **Settings** action.
- **Reformat.** Normalize heading gaps, list spacing, trailing whitespace and the final newline. Sentence splitting is heuristic. Review the draft before saving; the formatter preserves verbatim block content rather than reflowing code.
- **Tables.** Choose **Table** to create a table (up to 1,000,000 cells) or convert rectangular CSV, TSV or Markdown table text. Place the cursor on a cell to insert, delete or move rows and columns. Use source editing for spans, nested tables, multiline cells, custom separators or directives inside a table. Header and footer rows cannot be moved or deleted.
- **Intentions and refactoring.** Choose **Refactor & Format** to convert an inline admonition to a block, give a section an explicit ID or switch image `alt`, `width` and `height` between positional and named attributes. **Extract Include** writes selected lines immediately to a new file relative to the document. **Inline Include** expands the directive at the cursor and keeps the included file. Both operations stay inside the workspace. Save the parent draft separately.

## Keyboard shortcuts

`Mod` means **⌘** on macOS and **Ctrl** on Windows/Linux. `Alt` is **Option** on macOS. These are the defaults in [index.client.tsx](index.client.tsx); check **Settings → Shortcuts** for active bindings or conflicts. Search for **AsciiDoc** in the Command Center (`Mod+K`) for the same actions.

| Action | Default | Scope |
| --- | --- | --- |
| Bold | `Mod+B` | Editor |
| Italic | `Mod+I` | Editor |
| Monospace | `Mod+Shift+M` | Editor |
| Highlight | `Mod+Shift+H` | Editor |
| Strikethrough | `Mod+Shift+X` | Editor |
| Cycle heading | `Mod+Alt+H` | Editor |
| Insert link | `Mod+Alt+K` | Editor |
| Reformat document | `Mod+Alt+L` | Editor |
| Save | `Mod+S` | Editor |
| Editor only | `Mod+Alt+1` | Editor |
| Split editor and preview | `Mod+Alt+2` | Editor |
| Preview only | `Mod+Alt+3` | Editor |
| Toggle outline | `Mod+Alt+O` | Editor |
| Toggle diagnostics | `Mod+Alt+D` | Editor |
| Open AsciiDoc Explorer | `Mod+Alt+Shift+E` | Workspace |
| Convert Markdown → AsciiDoc | `Mod+Alt+Shift+M` | Workspace |
| AsciiDoc settings | `Mod+Alt+Shift+A` | Global |

In a workspace composer, `/asciidoc` or `/asciidoc index` opens the explorer, `/asciidoc settings` opens preferences and `/asciidoc convert <path>` opens conversion with the Markdown path filled in. These commands act in Paseo, not in an agent conversation.

## Settings

Open **Settings → Plugins → AsciiDoc**. The `asciidoc-settings` document is stored per host, not per repository. A header card at the top shows `Paseo AsciiDoc v0.3.1`, the plugin ID and host/platform info, with one-tap **Copy info** and a **Changelog** link. Inspections are grouped into collapsible categories with active rule counts, rule search and **All**, **Errors only** and **None** presets. Add custom attributes as `:key: value` and choose **Apply** (use **Edit** to revise an existing entry). **Reset** asks for confirmation before replacing host preferences. The defaults and accepted values come from [shared/contracts.ts](shared/contracts.ts).

| Setting | Default | Meaning |
| --- | --- | --- |
| `defaultLayout` | `split` | `split`, `preview` or `editor` |
| `splitDirection` | `vertical` | `vertical` or `horizontal` |
| `previewPosition` | `right` | `right` or `left`; left puts the preview above the editor in a horizontal split |
| `previewRenderer` | `html` | `html` or `markdown` |
| `previewTheme` | `auto` | HTML theme: `auto`, `light`, `dark` or `antora` |
| `zoomPercent` | `100` | HTML zoom, 50–200% (10-point steps in settings) |
| `softWrap` | `true` | Wrap long source lines |
| `showStructureOutline` | `true` | Show document structure by default |
| `syncScroll` | `true` | Sync the HTML preview to the cursor, not pixel-for-pixel scrolling |
| `safeMode` | `safe` | Include policy: `unsafe`, `safe`, `server` or `secure` |
| `customAttributes` | `{}` | Map of attribute names to string values |
| `oneSentencePerLine` | `true` | Split prose sentences during reformatting |
| `blankLinesAfterHeader` | `1` | Integer from 0 to 3 for header and section spacing |
| `enableInspections` | `true` | Run document inspections |
| `disabledInspections` | `[]` | Rule IDs to skip |
| `enableCodeExecution` | `false` | Allow the daemon to run supported code snippets |

## Inspections and fixes

Open **Diagnostics** to see preprocessing warnings and source issues. Select an issue to jump to its line. **Apply Quick Fix** changes the draft when a replacement is available. **Suppress line** and **Suppress file** insert comments.

The catalog has **19 rules**, not 19 automatic fixes. Some require project data. `AsciiDocDescriptionExists` is off by default in the catalog: clearing the disabled list alone does not opt it in. The `asciidoc_inspect` agent tool explicitly requests all 19. The [matrix](docs/JETBRAINS_FEATURE_MATRIX.md#inspections-and-suppressions) lists severity, conditions and replacements for each rule.

| Checks | Inspection IDs |
| --- | --- |
| Headings, breaks and listings | `AsciiDocHeadingStyle`, `AsciiDocPageBreak`, `AsciiDocHorizontalRule`, `AsciiDocListingStyle` |
| Attributes and descriptions | `AsciiDocAttributeContinuation`, `AsciiDocAttributeShouldBeDefined`, `AsciiDocDescriptionLength`, `AsciiDocDescriptionExists` |
| Anchors and resolution | `AsciiDocAnchorWithoutId`, `AsciiDocReferencePattern`, `AsciiDocLinkResolve`, `AsciiDocUnresolvedAntoraModule` |
| Cross-references | `AsciiDocXrefWithFileExtension`, `AsciiDocXrefWithNaturalCrossReference`, `AsciiDocXrefToPageAlias`, `AsciiDocInterDocumentShorthandXref` |
| Macro syntax and passthroughs | `AsciiDocBlockMacroShouldBeInlineMacro`, `AsciiDocInlineMacroShouldBeBlockOrPreprocessorMacro`, `AsciiDocObsoletePassthrough` |

For example, a Markdown heading can be fixed by replacing `##` with `==`. To keep an intentional exception, put a suppression immediately above the line. Put whole-file suppressions at the beginning. Each ID is quoted; separate multiple IDs with commas.

```asciidoc
// suppress inspection "AsciiDocLinkResolve" for whole file
= Generated guide

// suppress inspection "AsciiDocAttributeShouldBeDefined", "AsciiDocReferencePattern"
[[{generated-id}]]
== Overview
```

## Project configuration and includes

The daemon looks for `.asciidoctorconfig` and then `.asciidoctorconfig.adoc` at each level from the workspace root down to the document directory. It uses attribute declarations, not arbitrary config body text. Nearer definitions can override earlier ones. `{asciidoctorconfigdir}` identifies the directory of the config being processed. Preview starts with Antora attributes, overlays config attributes and then host custom attributes. Source declarations are processed in document order. For example, a shared config can contain:

```asciidoc
:product: Atlas
:examplesdir: {asciidoctorconfigdir}/examples
```

Use `include::{examplesdir}/demo.ts[tag=setup]` in a source block to show just the tagged region. Includes support `lines`, `tag`/`tags`, `indent`, `leveloffset` and `opts=optional`; `lines` takes precedence over tags. Conditional processing supports `ifdef`, `ifndef`, simple `ifeval` comparisons and `endif`.

- `safe` and `server` restrict local includes to the workspace, including resolved symlink targets. `secure` disables includes, **not** config and Antora metadata reads. `unsafe` allows ordinary local includes outside the workspace. These are plugin policies, not an operating-system sandbox. URL includes are not fetched.
- Expansion checks for cycles and defaults to a depth of 16, 2,048 include requests and a 16 MiB budget for file bytes and added indentation. Filters run after the file is read. Missing optional targets can be skipped; blocked includes produce warnings.
- For Antora, the daemon looks for `antora.yml` next to a `modules` directory and discovers `antora-playbook*.yml` and `.yaml` playbooks. It reads scalar `asciidoc.attributes` values and recognizes `pages`, `partials`, `examples`, `images` and `attachments`. Examples: `include::partial$notice.adoc[]` and `xref:ROOT:overview.adoc#setup[Setup]`. Resolution uses local components, versions and modules. The YAML reader is a subset, not a full Antora build or remote repository fetcher.
- Scanning stops at 2,000 matching files (including descriptors and playbooks) or the 10,000-directory traversal bound. It skips `.git`, `node_modules`, `dist`, `build`, `.cache`, `target` and `.paseo`. Documents over 4 MiB remain listed without symbol parsing. Config and Antora metadata reads skip symlinks and files over 2 MiB.

## Convert and export

In **AsciiDoc Explorer**, choose **Convert Markdown → AsciiDoc**. Use **File** for a `.md` or `.markdown` path, or **Paste** for text. Select **Preview conversion**, review any warnings, then **Copy** or **Save .adoc**. The default output is a sibling with the same basename, or `pasted.adoc` in the workspace for pasted text. The converter creates a new file; it will not overwrite an existing one.

Conversion handles common headings, emphasis, links, images, lists, checkboxes, quotes, alerts, fenced code and pipe tables. The reverse conversion powers Markdown preview; the two conversions are not lossless inverses.

Choose **Export** to export the current draft, or **Copy HTML** to copy markup to the clipboard. Use **HTML** for a standalone document without the preview bridge. File export defaults to a sibling with the source basename and the requested extension. The daemon writes inside the workspace and can replace an existing output file, but rejects the source document as the destination. Put optional tools on the **daemon's** `PATH`, not just on the device displaying the preview.

| Format | Backend and result |
| --- | --- |
| HTML | Built-in `paseo-ts-html5` writes standalone HTML with inline styles. It omits the preview script and does not bundle referenced images. |
| PDF | Tries `asciidoctor-pdf` in secure mode, then Pandoc if the first executable is absent. Pandoc may need a PDF engine. If neither executable is installed, open the resulting `.print.html` in a browser and choose **Print → Save as PDF**. |
| DOCX | Pandoc converts rendered HTML to DOCX. Without `pandoc`, export reports an error. |

Tool detection uses a 5-second version check. Conversion has a 30-second timeout. A tool that is present but fails reports an error rather than silently switching backends.

## Run code only in trusted workspaces

Snippet execution is off by default. Enabling `enableCodeExecution` lets snippets run with the daemon account's permissions, independently of include safe mode. A snippet can read or change files, start processes or use the network. In the HTML preview, choose **Run** on a supported source block, review the code, then confirm with **Run on host**.

The daemon writes a temporary source file and invokes `bash` (`bash`, `sh`), `node` (`javascript`, `js`, `typescript`, `ts`), `python3` (`python`, `py`), `ruby` (`ruby`, `rb`) or `go run` (`go`). Install the appropriate runtime on that host; TypeScript needs a Node version that supports `.ts` execution. The default timeout is 10 seconds, clamped to 1–30 seconds when overridden. Returned stdout and stderr together are capped at 64 KiB. These limits do not isolate the process.

## Agent tools and data access

`index.server.ts` uses `agent.open.before` to offer three read-only tools when the session supports them and the tool is not disabled:

- `asciidoc_inspect` checks a saved file with all 19 rules, independent of host inspection switches. Source suppressions still apply.
- `asciidoc_outline` returns the outline, attributes and Antora context for a saved file.
- `asciidoc_convert_markdown` converts Markdown text or a file to AsciiDoc without saving it.

Agent file paths must be inside the agent's working directory. When tools are invoked, inputs and results can reach the agent provider, including converted content, paths, attributes and diagnostic replacements. Do not put secrets in shared attributes. Preview and export use the selected daemon, not these agent tools. Opening links or viewing documents with remote images can contact external destinations.

## Development

| Boundary | Responsibilities |
| --- | --- |
| `shared/` | `shared/asciidoc-ast.ts` parses snapshots and builds outlines. `shared/asciidoc-editing.ts`, `shared/asciidoc-inspections.ts` and `shared/asciidoc-renderer.ts` implement transformations, diagnostics and rendering. `shared/contracts.ts` defines settings and Zod-validated RPCs. No Node, React or DOM imports. |
| `index.server.ts` and `server/` | Settings, agent tools, RPC handlers (`server/handlers.ts`), local metadata discovery (`server/config-antora.ts`), include processing (`server/preprocessor.ts`), search (`server/indexer.ts`), export and snippet processes (`server/exporter.ts`). No client or React imports. |
| `index.client.tsx` and `client/` | Paseo registrations, draft editor (`client/adoc-panel.tsx`), workspace search and conversion (`client/explorer-panel.tsx`), preferences (`client/settings-screen.tsx`) and React Native UI helpers (`client/ui-helpers.ts`). No server or Node imports. Web-only code belongs in `client/web.ts` behind a `Platform.OS === "web"` guard. |

The client sends draft text and context to the selected daemon. The server returns structured data rather than writing the open document on every keystroke. The seven wire names are:

| RPC | Purpose |
| --- | --- |
| `asciidoc.render-preview` | Render source to HTML and Markdown; return outline, diagnostics, attributes, Antora context, config and include paths, warnings and render time. |
| `asciidoc.index-workspace` | Search files, symbols and TODOs; return components, playbooks, optional diagnostics and index time. |
| `asciidoc.resolve-target` | Resolve `xref`, `include`, `image` or `link` targets to local coordinates, an external URL or an explanation. |
| `asciidoc.refactor-include` | Extract or inline a range; return updated parent source and target path. |
| `asciidoc.convert-markdown` | Convert source or a file, optionally write output, and report warnings. |
| `asciidoc.export` | Request `html`, `pdf` or `docx`; check `ok`, `backendUsed`, `outputPath` and `message` for the actual result. |
| `asciidoc.run-snippet` | Run an allowed language when enabled; return exit status, output, elapsed time and any error. |

Use explicit `.ts` and `.tsx` extensions for relative imports. [tsconfig.json](tsconfig.json) enables `allowImportingTsExtensions`; [tsconfig.client.json](tsconfig.client.json) checks the client separately without Node types. Keep `dependencies` empty in [package.json](package.json); host packages are development dependencies only.

```sh
npm run typecheck  # Both TypeScript configurations, no emitted files
npm test           # Node 24 native TypeScript: node --test tests/*.test.ts
```

For a manual check, edit the sample above, switch renderers, follow a section link, introduce a Markdown heading and apply its fix. Save, refresh the workspace index and export HTML. Verify both narrow and wide layouts, and check that the preview offers no Run control with execution disabled.

### Versioning and releases

The plugin version is shown at runtime in Paseo under **Settings → Plugins → AsciiDoc** (top header card), in **AsciiDoc Explorer**, and in the **AsciiDoc** file panel status bar. The Explorer footer and panel status bar show it as an interactive pinned pill; tap it to copy runtime version and host info.

The version has a single source of truth synchronized across [package.json](package.json) (`version`), [package-lock.json](package-lock.json), [shared/contracts.ts](shared/contracts.ts) (`PLUGIN_VERSION` and `PLUGIN_ID`), [paseo-plugin.json](paseo-plugin.json) (`id`) and [CHANGELOG.md](CHANGELOG.md). `tests/plugin-version.test.ts` verifies that these stay in sync.

To release a new version:

1. Bump the version in `package.json`, `package-lock.json`, [shared/contracts.ts](shared/contracts.ts) and [CHANGELOG.md](CHANGELOG.md).
2. Run `npm run typecheck && npm test`.
3. Commit the changes and create the tag `v<version>`.
