# paseo-adoc-panel

A [Paseo](https://paseo.sh) plugin that renders AsciiDoc files (`.adoc`, `.asciidoc`, `.asc`)
with Paseo's own Markdown presentation: the file is read through Paseo's file capability,
converted to Markdown with [downdoc](https://github.com/opendevise/downdoc), and rendered
through Paseo's `<Markdown>` component from `@getpaseo/plugin/client/ui` — the same theme,
selection and link handling used by chat and the built-in Markdown panel. Like the built-in
Markdown panel, the file panel toggles between a **Preview** of the converted Markdown and the
raw **Source** (the AsciiDoc as-is). The choice persists on the tab.

## Install

```sh
paseo plugin add git:mihkhub/paseo-adoc-panel
```

Open an `.adoc` file in Paseo's Files panel and choose **AsciiDoc — paseo-adoc-panel**
("Don't ask me again" remembers it for this extension).

Requirements: Paseo `>= 0.19.2` (client + daemon). Client code only;no server or network dependencies.

## Known limits

`downdoc` covers common AsciiDoc syntax (headings, lists, tables, admonitions, image macros,
fenced blocks, links, xrefs) but drops `include::` directives and some advanced constructs.
Documents using includes or heavy macro sets will show partially converted text.
See OVERVIEW.md and downdoc's README for the full supported-syntax list.

## Layout

- `paseo-plugin.json` — identity, version requirement, `npm ci` build step for git installs
- `package.json` / `package-lock.json` — pinned `downdoc` runtime dependency; host libraries are dev-only
- `index.client.tsx` — registers the `adoc`/`asciidoc`/`asc` file panel
- `client/adoc-panel.tsx` — reads the file, converts, renders; Preview/Source toggle
- `index.server.ts` — empty server entry (no-op)
