declare module "downdoc" {
  /** Down-convert an AsciiDoc document to Markdown. */
  export default function downdoc(
    asciidoc: string,
    options?: { attributes?: Record<string, string> },
  ): string;
}
