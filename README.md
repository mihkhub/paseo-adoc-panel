# paseo-adoc-panel

A [Paseo](https://paseo.sh) plugin that renders AsciiDoc files (`.adoc`, `.asciidoc`, `.asc`)
with Paseo's own Markdown presentation. The file is read through Paseo's file capability,
converted to Markdown with [downdoc](https://github.com/opendevise/downdoc), and rendered
through Paseo's `<Markdown>` component from `@getpaseo/plugin/client/ui`, the same
rendering engine used for chat, plans and the built-in Markdown file panel.

## Why

Paseo renders `.md` files natively through its built-in `builtin:markdown` file panel.
AsciiDoc has no built-in panel, so text files fall back to the raw source. This plugin
fills that gap: `.adoc` opens as a rendered document while keeping the Paseo theme,
selection, links and code blocks.

## Install

```sh
paseo plugin install git:mihkhub/paseo-adoc-panel
```

(or as a directory source: `paseo plugin install /path/to/adoc-panel`)

Open an `.adoc` file in Paseo's Files panel and choose **AsciiDoc — adoc-panel**
(check "Don't ask me again" to remember the choice for this extension).

## Requirements

Paseo `>= 0.19.2` (client + daemon). Client code only; no server or network dependencies.

## Known limits

`downdoc` covers common AsciiDoc syntax (headings, lists, tables, admonitions, image macros,
fenced blocks, strikethrough, strikes, links, xrefs as Markdown links) but drops
`include::` directives and other advanced constructs. Documents using includes will
show partially converted text. See OVERVIEW.md and the `downdoc` README for the full
supported-syntax list.

## Files

- `paseo-plugin.json` — plugin identity and Paseo version requirement
- `index.client.tsx` — registers the file panel
- `client/adoc-panel.tsx` — reads the file, converts with `downdoc`, renders `<Markdown>`
- `index.server.ts` / `shared/` — empty server entry (no-op)
