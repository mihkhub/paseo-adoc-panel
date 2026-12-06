Renders AsciiDoc files (.adoc, .asciidoc, .asc) with Paseo's own Markdown renderer: the file is converted to Markdown with downdoc, then rendered through Paseo's Markdown component on web, iOS and Android.

Known limits: downdoc covers common AsciiDoc syntax (titles, sections, lists, tables, admonitions, fenced blocks, images, xrefs) but drops includes and some advanced constructs; documents using include:: or heavy macro sets will show the raw or partially converted text.
