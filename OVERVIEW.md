# Paseo AsciiDoc

Edit AsciiDoc files with a live preview, navigate sections and references, check the source for problems and search a workspace. The plugin also converts Markdown to AsciiDoc and exports HTML, PDF and DOCX.

## How it works

Open a `.adoc`, `.asciidoc`, `.ad` or `.asc` file, or `.asciidoctorconfig`, and choose AsciiDoc. The editor parses the draft locally and sends it to the selected Paseo daemon after a pause in typing. The daemon reads project attributes, processes conditional text and local includes, and returns the preview, outline and diagnostics. Choose a split view, just the editor or just the preview. Saving the draft is separate from previewing it.

The HTML preview uses a Paseo frame. The Markdown preview uses Paseo's Markdown renderer and has fewer interactive controls. Both use a TypeScript parser, not an installed copy of IntelliJ or Asciidoctor.

## Setup

The plugin requires Paseo daemon 0.22.0 or later and an app newer than 0.19.2. It uses Paseo's desktop, web and mobile UI. No separate account, token or converter is needed for editing, preview or HTML export.

In Settings → Plugins, set the layout, HTML theme and zoom, formatter, inspections, custom attributes and include policy for the host. Code execution is off by default.

For PDF export, make `asciidoctor-pdf` or `pandoc` available on the daemon's executable search path. Pandoc may also need a PDF engine. If neither converter is installed, the plugin writes print-ready HTML instead of a PDF. DOCX requires Pandoc. Optional tools and snippet interpreters must run on the daemon's operating system.

## Capabilities, data access and limits

- The editor can reformat text, edit simple tables, apply quick fixes and suppress individual checks. The catalog has 19 rules. Some require Antora metadata or reference information. The renderer shows diagram source and math text rather than generating graphics or typesetting equations.
- AsciiDoc Explorer lists files, symbols, diagnostics, Antora projects and TODOs. The daemon reads workspace files, local includes, `.asciidoctorconfig` files, Antora component descriptors and playbooks. Search scans up to 2,000 matching files. Documents over 4 MiB are listed without indexing their contents. The plugin does not fetch remote includes or build an Antora site.
- The default safe mode limits includes to the workspace. Secure mode disables includes but still reads project configuration. Unsafe mode permits local includes outside the workspace. Include expansion defaults to 16 levels, 2,048 requests and a 16 MiB budget.
- Save, export, Markdown conversion and include refactoring can write files on the host. Extraction creates a file before the parent draft is saved. The editor keeps the included file when inlining; the refactoring API can delete it on explicit request. Export can replace an existing output. Local converters receive document content. Opening external links or loading remote images can contact their destinations.
- On agents that support tools, the plugin offers inspection, outline and Markdown conversion. When invoked, tool inputs and results can be sent to the agent provider, including source or converted text, diagnostics, paths, attributes and Antora metadata. These tools do not write files or run snippets.
- Paseo plugins are trusted code. If you enable snippet execution, code runs with the daemon account's file, process and network permissions. The include policy does not sandbox it. Run only code you trust. The default timeout is 10 seconds and returned output is limited to 64 KiB.
