import { parseAsciiDoc, parseMacroAttrList, replayAttributesToLine, resolveAttributes, selectListingDelimiter } from "./asciidoc-ast.ts";
import type { AsciiDocDocument, BlockNode, SectionNode, TableModel } from "./asciidoc-ast.ts";
import type { AntoraContext } from "./contracts.ts";

export interface HtmlRenderOptions {
  themeMode?: "light" | "dark";
  previewTheme?: "auto" | "light" | "dark" | "antora";
  themeColors?: Record<string, string>;
  zoomPercent?: number;
  enableCodeExecution?: boolean;
  antoraContext?: AntoraContext;
  standalone?: boolean;
  lineMap?: ReadonlyArray<{ renderedLine: number; sourceFile: string; sourceLine: number }>;
}

const entities: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
function escape(text: string): string {
  return text.replace(/[&<>"']/g, ch => entities[ch]);
}

const MAX_RENDER_CHARS = 512_000;
const MAX_XREF_LABEL_CHARS = 256;
const TRUNCATED = "Output truncated.";

// Source URLs cannot select a custom scheme. Only the preview renderer may
// construct an xref: link, with a validated target for the host resolver.
function safeUrl(url: string, image = false): boolean {
  if (!url || /[\x00-\x1f\x7f\\]/.test(url) || url.startsWith("//")) return false;
  if (/^https?:\/\//i.test(url) || (!image && /^mailto:/i.test(url))) return true;
  return !/^[^/?#]*:/.test(url) && !/&#|&(?:colon|tab|newline);/i.test(url);
}

function destination(url: string): string {
  return url.replace(/[\s()<>"`]/g, c => encodeURIComponent(c).replace("(", "%28").replace(")", "%29"));
}

function passThrough(raw: string): string {
  // Reconstruct only inert formatting tags. No source attributes, namespaces,
  // comments, or partially matched tag fragments can enter the HTML parser.
  const text = raw.replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, "");
  let result = "", cursor = 0;
  for (const tag of text.matchAll(/<(\/?)([a-z][\w:-]*)(?:\s[^<>]*)?\/?>/gi)) {
    result += escape(text.slice(cursor, tag.index));
    const name = tag[2].toLowerCase();
    if (/^(?:b|strong|i|em|u|s|del|ins|mark|sub|sup|code|kbd|samp|small|span|br|wbr)$/.test(name)) {
      result += `<${tag[1]}${name}>`;
    }
    cursor = tag.index + tag[0].length;
  }
  return result + escape(text.slice(cursor));
}

function styles(options: HtmlRenderOptions): string {
  const theme = options.previewTheme && options.previewTheme !== "auto" ? options.previewTheme : options.themeMode;
  const dark = theme === "dark", antora = theme === "antora";
  const zoom = Number.isFinite(options.zoomPercent) ? Math.min(200, Math.max(50, options.zoomPercent!)) : 100;
  function color(key: string, light: string, night: string): string {
    const value = options.themeColors?.[key]?.trim();
    return value && /^(?:#[\da-f]{3,8}|[a-z]+|(?:rgba?|hsla?|oklch)\([\d.,% +\-/]+\))$/i.test(value)
      ? value : dark ? night : light;
  }
  return `:root{color-scheme:${dark ? "dark" : "light"};font-size:${zoom}%;
--bg:${color("background", "#fff", "#171a20")};--fg:${color("foreground", "#252b34", "#e2e8f0")};
--panel:${color("raised", "#f6f8fa", "#232832")};--rule:${color("border", "#d9dee6", "#404955")};
--muted:${color("mutedForeground", "#606a78", "#abb7c8")};--accent:${color("accent", antora ? "#1565c0" : "#075db6", "#87c4ff")};
--keyword:${dark ? "#e2a6ff" : "#7c329c"};--string:${dark ? "#8adbb6" : "#137350"}}
*{box-sizing:border-box}body{background:var(--bg);color:var(--fg);font:1rem/1.62 system-ui,sans-serif;margin:0;overflow-wrap:anywhere}
main{max-width:62rem;padding:1rem clamp(1rem,4vw,3rem) 4rem;margin:auto}h1,h2,h3,h4,h5,h6{line-height:1.25;margin:1.4em 0 .6em;letter-spacing:-.02em;font-weight:${antora ? 500 : 650}}
h1{font-size:2.1rem;margin-top:.5em}h2{font-size:1.6rem;border-bottom:1px solid var(--rule);padding-bottom:.3em}h3{font-size:1.3rem}h4,h5,h6{font-size:1.1rem}
a{color:var(--accent);text-decoration:none}a:hover,.underline{text-decoration:underline}.anchor{margin-left:.4em;opacity:.25}.anchor:focus,:hover>.anchor{opacity:1}
.meta,.caption,figcaption,.crumbs{color:var(--muted);font-size:.92rem}.caption,figcaption{font-style:italic}.crumbs{border-bottom:3px solid var(--accent);padding:.5rem 0}
nav,details,.example,.sidebar,.tabs{padding:1rem;border:1px solid var(--rule);border-radius:.45rem;margin:1rem 0}nav,.sidebar{background:var(--panel)}nav a{display:block}summary,button{cursor:pointer}summary,dt{font-weight:600}
figure,blockquote{margin:1rem 0}blockquote{padding-left:1rem;color:var(--muted);border-left:.25rem solid var(--rule)}.verse{white-space:pre-wrap}hr{border:0;border-top:1px solid var(--rule)}.page-break{break-after:page}
img{max-width:100%;height:auto;vertical-align:middle}ul,ol{padding-left:1.55rem}.task{list-style:none}input{accent-color:var(--accent)}.line-through{text-decoration:line-through}.math{font:italic 1.08em Georgia,serif;white-space:pre-wrap}
code,kbd,pre{font: .9em/1.55 ui-monospace,monospace}code,kbd,.btn,button{background:var(--panel);color:inherit;padding:.12em .35em;border-radius:.3em}button,kbd,.btn{border:1px solid var(--rule)}button{font:inherit;padding:.2rem .6rem}button:hover,button:focus-visible,[aria-selected=true]{color:var(--accent);border-color:currentColor}
pre{margin:0;overflow:auto;padding:1rem;background:var(--panel)}pre code{font-size:inherit;padding:0}.listing,.diagram{border:1px solid var(--rule);border-radius:.45rem;overflow:hidden;margin:1rem 0}.toolbar,[role=tablist]{display:flex;align-items:center;gap:.5rem;flex-wrap:wrap;padding:.5rem .8rem;border-bottom:1px solid var(--rule);font-size:.85rem}.toolbar span{margin-right:auto;color:var(--muted)}
.tok-keyword{color:var(--keyword)}.tok-number,.tok-tag{color:var(--accent)}.tok-string{color:var(--string)}.tok-comment{color:var(--muted);font-style:italic}.callout{border-radius:1em;background:var(--fg);color:var(--bg);padding:.1em .35em}
.admonition{--badge:#267ac7;border-left:.3rem solid var(--badge);padding:.8rem 1rem;background:var(--panel);margin:1rem 0}.TIP{--badge:#148354}.IMPORTANT{--badge:#8357ba}.WARNING{--badge:#ad6000}.CAUTION{--badge:#c43e40}.badge{display:inline-block;color:white;background:var(--badge);font-size:.8rem;padding:.12rem .55rem;border-radius:.25rem}.admonition p{margin:.4rem 0}
.scroll{overflow-x:auto}table{width:100%;border-collapse:collapse;margin:1rem 0}th,td{padding:.45rem .7rem;border:1px solid var(--rule);vertical-align:top}th,tfoot,tr:nth-child(even){background:var(--panel)}tfoot{font-weight:600}.footnotes{border-top:1px solid var(--rule);margin-top:2rem;font-size:.9rem}
@media print{.toolbar button,.anchor,[role=tablist]{display:none}[role=tabpanel]{display:block!important}pre{white-space:pre-wrap}}`;
}

// Static frame payload: document content is never interpolated into JS. Each
// tab group owns its selection in the frame (HtmlFrame has no web storage).
const bridge = `<script>
(() => {
  const send = message => window.parent.postMessage(message, '*');
  const lines = Array.from(document.querySelectorAll('[data-source-line]'));
  function select(tab) {
    const group = tab.parentElement.parentElement;
    for (const item of tab.parentElement.children) item.setAttribute('aria-selected', String(item === tab));
    for (const panel of group.children) if (panel.hasAttribute('data-panel')) panel.hidden = panel.dataset.panel !== tab.dataset.tab;
  }
  window.addEventListener('message', event => {
    const msg = event.data;
    if (msg?.type !== 'scrollToLine' || !Number.isFinite(msg.line)) return;
    let best, distance = Infinity;
    for (const el of lines) {
      if (msg.file && el.dataset.sourceFile && el.dataset.sourceFile !== msg.file) continue;
      const delta = Math.abs(Number(el.dataset.sourceLine) - msg.line);
      if (delta < distance) { best = el; distance = delta; if (!delta) break; }
    }
    for (let node = best; node; node = node.parentElement) {
      if (node.matches('details')) node.open = true;
      if (node.matches('[data-panel][hidden]')) select(node.parentElement.firstElementChild.children[Number(node.dataset.panel)]);
    }
    best?.scrollIntoView({behavior:'smooth', block:'center'});
  });
  document.addEventListener('click', event => {
    const el = event.target;
    const a = el.closest('a');
    if (a) {
      event.preventDefault();
      const href = a.dataset.xrefTarget || a.getAttribute('href');
      const kind = a.dataset.linkKind || (href.startsWith('#') ? 'anchor' : 'external');
      if (href.startsWith('#')) document.getElementById(href.slice(1))?.scrollIntoView({behavior:'smooth'});
      send({type:'navigateLink', href, kind});
      return;
    }
    const tab = el.closest('[data-tab]');
    if (tab) { select(tab); return; }
    const button = el.closest('[data-action]');
    if (button) {
      const block = button.closest('[data-language]');
      const code = block.querySelector('pre code').textContent;
      if (button.dataset.action === 'copy') send({type:'copyCode', code});
      else send({type:'runCode', language:block.dataset.language, code, line:Number(block.dataset.sourceLine)});
      return;
    }
    if (el.closest('button,summary,input,select,textarea,label,[role=tablist]')) return;
    const block = el.closest('[data-source-line]');
    if (block) send(block.dataset.sourceFile ? {type:'lineClick', line:Number(block.dataset.sourceLine), file:block.dataset.sourceFile} : {type:'lineClick', line:Number(block.dataset.sourceLine)});
  });
  document.addEventListener('auxclick', event => { if (event.target.closest('a')) event.preventDefault(); });
  send({type:'ready'});
})();
</script>`;

const keywords = new Set(`abstract as async await bool boolean break case catch char class const continue crate def default defer delete do done double elif else end enum export extends false fi final finally float fn for from func function go if implements import in instanceof int interface lambda let long match mod mut new nil none null of package pass private protected pub public raise range return self static string struct super switch this then throw throws trait true try type typeof undefined use var void while with yield select insert into update set delete create drop table join on where group by order asc desc having distinct values limit and or not is like union begin echo local exit`.split(" "));
const diagrams = new Set(["plantuml", "mermaid", "graphviz", "ditaa", "kroki"]);
const executable = new Set(["bash", "sh", "js", "javascript", "ts", "typescript", "python", "py", "ruby", "rb", "go"]);
const icons = new Map(Object.entries({
  heart: "♥", star: "★", check: "✓", times: "✕", warning: "⚠", info: "ⓘ", "info-circle": "ⓘ", "arrow-right": "→", lightbulb: "💡",
}));

function highlight(code: string, lang: string): string {
  const hash = /^(?:py|python3?|bash|sh|ya?ml)$/.test(lang);
  const markup = /^(?:html|xml)$/.test(lang);
  const comment = markup ? "<!--[\\s\\S]*?(?:-->|$)" : hash ? "#[^\\n]*" : lang === "sql" ? "--[^\\n]*" : "//[^\\n]*";
  const special = markup ? /<\/?[a-zA-Z][\w:.-]*|\/?>/.source : /^(?:asciidoc|adoc)$/.test(lang)
    ? /^=+ .+|^:[\w-]+:/.source : lang === "css" ? /(?<![\w-])[.#]?[\w-]+(?=\s*[:{])/.source : /\b\w+(?=\()/.source;
  const tokens = new RegExp(`(${comment}|/\\*[\\s\\S]*?(?:\\*/|(?![\\s\\S])))|(${special})|` +
    /("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`)|(\b\d+(?:\.\d+)?\b)|(<\d+>(?=\s*$))|([\w$]+)/.source, "gm");
  let result = "", cursor = 0;
  for (const match of code.matchAll(tokens)) {
    const kind = match[1] ? "comment" : match[2] ? "tag" : match[3] ? "string" : match[4] ? "number" : match[5] ? "callout"
      : keywords.has(match[0].toLowerCase()) || (/^ya?ml$/.test(lang) && code[match.index + match[0].length] === ":") ? "keyword" : "";
    if (!kind) continue;
    const token = escape(match[0]);
    const content = kind === "comment" ? token.replace(/&lt;\d+&gt;(?=[ \t]*$)/gm, '<span class="callout">$&</span>') : token;
    result += escape(code.slice(cursor, match.index)) + `<span class="${kind === "callout" ? kind : `tok-${kind}`}">${content}</span>`;
    cursor = match.index + match[0].length;
  }
  return result + escape(code.slice(cursor));
}

function fenced(code: string, language: string): string {
  let size = 3;
  for (const match of code.matchAll(/^`+/gm)) size = Math.max(size, match[0].length + 1);
  const fence = "`".repeat(size);
  return `${fence}${language}\n${code}\n${fence}`;
}

function columnStyles(table: TableModel): { align: string; width: number }[] {
  const columns: { align: string; width: number }[] = [];
  // Never allocate based on untrusted repeat counts alone.
  let limit = 0;
  for (const row of table.rows) limit = Math.max(limit, row.cells.length);
  for (const spec of (table.cols ?? "").split(",")) {
    const repeat = /^\s*(\d+)\*/.exec(spec);
    const value = spec.slice(repeat?.[0].length ?? 0).trim();
    const align = value.startsWith("^") ? "center" : value.startsWith(">") ? "right" : "left";
    const width = Math.min(10000, Number(/\d+/.exec(value)?.[0]) || 1);
    const count = /^\d+$/.test(table.cols ?? "") ? limit : Number(repeat?.[1] ?? 1);
    for (let n = 0; n < count && columns.length < limit; n++) columns.push({ align, width });
  }
  while (columns.length < limit) columns.push({ align: "left", width: 1 });
  return columns;
}

function tabs(block: BlockNode): { label: string; body: string; line: number }[] {
  const items: { label: string; body: string; line: number }[] = [];
  const lines = block.content.split("\n");
  let fence = "";
  for (let i = 0; i < lines.length; i++) {
    const text = lines[i];
    if (!fence && /^(?:--|-{4,}|\.{4,}|\+{4,}|_{4,}|\*{4,})$/.test(text)) fence = text;
    else if (text === fence) fence = "";
    const label = !fence && (/^(.+?)::(?:\s+(.*)|$)/.exec(text) ?? /^\.([^\s.].*)$/.exec(text));
    if (label) items.push({ label: label[1], body: label[2] ?? "", line: i + 1 });
    else if (items.length) {
      const item = items.at(-1)!;
      item.body += "\n" + (!fence && text === "+" ? "" : text);
    }
  }
  return items;
}

// Consume markup from source, never from already-rendered HTML or Markdown.
// Constrained single delimiters require word boundaries; doubles work mid-word.
const inlineToken = /\\([\\*_`#~^+\[\]<>])|\+\+\+([\s\S]*?)\+\+\+|\[\[([^,\[\]\s]+)(?:,[^\[\]]*)?\]\]|<<([^<>,]+)(?:,([^<>]*))?>>|\b(xref|link|image|anchor|kbd|btn|menu|icon|footnote|stem|latexmath|asciimath|pass):([^\s<>\[\]]*)\[((?:\\.|[^\\\[\]])*)\]|\b((?:https?:\/\/|mailto:)[^\s<>\[\]"]+)(?:\[((?:\\.|[^\\\[\]])*)\])?|(?:\[\.([\w.-]+)\])?(?:(?<double>\*\*|__|``|##)([^\n]+?)\k<double>|(?<![\p{L}\p{N}_])(?<single>[*_`#])(?=\S)([^\n]*?\S)\k<single>(?![\p{L}\p{N}_]))|(?<script>[~^])([^\s~^]+)\k<script>| \+\n/gu;

class Renderer {
  readonly doc: AsciiDocDocument;
  readonly html: boolean;
  readonly options: HtmlRenderOptions;
  readonly refs = new Map<string, string>();
  readonly notes: { body: string; line: number }[] = [];
  readonly noteIds = new Map<string, number>();
  private budget: number;
  private remainingLabels = 64_000;
  private renderedToc = false;
  private readonly lineMap = new Map<number, { sourceLine: number; sourceFile: string }>();
  attributes: Record<string, string>;
  private advance: (line: number) => void;
  private readonly sectionTitles = new Map<SectionNode, string>();

  constructor(doc: AsciiDocDocument, html: boolean, options: HtmlRenderOptions = {}) {
    this.doc = doc;
    this.html = html;
    this.options = options;
    this.budget = doc.source.length + 1_048_576;
    for (const entry of options.lineMap ?? []) this.lineMap.set(entry.renderedLine, entry);
    // Seed both forward-only cursors with the same external values, even if
    // a later document entry has replaced or unset them.
    this.attributes = replayAttributesToLine(doc, 0);
    if (doc.header) {
      this.attributes.doctitle = doc.header.title;
      for (const key of ["author", "email", "revnumber", "revdate", "revremark"] as const) {
        if (doc.header[key] !== undefined) this.attributes[key] = doc.header[key];
      }
    }
    // The TOC and forward xrefs need section labels before the body is rendered.
    if (doc.sections.some(s => s.title.includes("{"))) {
      const attrs = Object.assign(Object.create(null), this.attributes);
      const advance = this.attributeCursor(doc, attrs);
      for (const s of doc.sections) {
        if (!s.title.includes("{")) continue;
        advance(s.line);
        this.sectionTitles.set(s, this.expand(s.title, attrs));
      }
    }
    this.advance = this.attributeCursor(doc, this.attributes);
    for (const a of doc.anchors) this.refs.set(a.id, a.reftext || a.id);
    for (const s of doc.sections) if (s.id) this.refs.set(s.id, s.reftext || this.sectionTitles.get(s) || s.title);
  }

  private source(line: number): string {
    const entry = this.lineMap.get(line);
    const file = entry?.sourceFile ? ` data-source-file="${escape(entry.sourceFile)}"` : "";
    return `data-source-line="${entry?.sourceLine ?? line}"${file}`;
  }

  private xrefLabel(target: string): string {
    const id = target.replace(/^#/, "");
    const label = this.refs.get(id);
    if (!label) return target;
    if (label.length > MAX_XREF_LABEL_CHARS || label.length > this.remainingLabels) {
      return id.length < MAX_XREF_LABEL_CHARS ? `#${id}` : "#…";
    }
    this.remainingLabels -= label.length;
    return label;
  }

  private attributeCursor(doc: AsciiDocDocument, attributes: Record<string, string>) {
    let index = 0;
    const advance = (line: number) => {
      while (doc.attributeEntries[index]?.line <= line) {
        const entry = doc.attributeEntries[index++];
        if (entry.unset) delete attributes[entry.name];
        else attributes[entry.name] = this.expand(entry.value, attributes);
      }
    };
    advance(Math.min(doc.sections[0]?.line ?? Infinity, doc.blocks[0]?.line ?? Infinity) - 1);
    return advance;
  }

  expand(text: string, attributes = this.attributes): string {
    if (!text.includes("{") || this.budget <= 0) return text;
    const expanded = resolveAttributes(text, attributes);
    this.budget -= Math.max(0, expanded.length - text.length);
    return this.budget < 0 ? text : expanded;
  }

  text(value: string): string {
    return this.html ? escape(value) : value.replace(/[<>]/g, ch => entities[ch]);
  }

  link(target: string, label: string, xref = false): string {
    target = target.trim();
    const href = xref && !target.startsWith("#") && this.refs.has(target) ? `#${target}` : target;
    const safe = safeUrl(href);
    const coordinate = xref && /^[\w.@-]+:[\w.:@$#/-]+$/.test(target) && !/^(?:javascript|vbscript|data|file|blob):/i.test(target);
    if (!safe && !coordinate) return label === this.text(target) ? "" : label;
    if (!this.html) return safe ? `[${label}](${destination(href)})` : label;
    const kind = href.startsWith("#") ? "anchor" : xref ? "xref" : "external";
    if (kind === "xref") {
      const value = escape(target);
      return `<a href="xref:${value}" data-link-kind="xref" data-xref-target="${value}">${label}</a>`;
    }
    return `<a href="${escape(href)}" data-link-kind="${kind}">${label}</a>`;
  }

  image(target: string, raw: string, line: number, block?: BlockNode): string {
    const { positional, named } = parseMacroAttrList(raw);
    let alt = named.alt ?? positional[0] ?? block?.attributes.alt ?? "";
    let width = named.width ?? positional[1] ?? block?.attributes.width;
    if (block) {
      alt = this.expand(alt);
      if (width) width = this.expand(width);
    }
    let url = target.trim();
    const dir = this.attributes.imagesdir;
    if (dir && !/^(?:\/|[\w+.-]+:)/.test(url)) url = dir.replace(/\/$/, "") + "/" + url;
    if (!safeUrl(url, true)) return this.text(alt);
    if (!this.html) return `![${this.text(alt).replace(/\]/g, "\\]")}](${destination(url)})`;
    const size = width && /^\d{1,5}%?$/.test(width) ? ` width="${width}"` : "";
    return `<img ${this.source(line)} src="${escape(url)}" alt="${escape(alt)}"${size} loading="lazy">`;
  }

  inline(value: string, line: number, depth = 0): string {
    if (depth >= 10) return this.text(value);
    const text = depth ? value : this.expand(value);
    const nested = (part: string) => this.inline(part, line, depth + 1);
    let result = "", cursor = 0, newline = text.indexOf("\n");
    for (const m of text.matchAll(inlineToken)) {
      if (result.length > MAX_RENDER_CHARS) return result; // discarded as a whole by blocks()
      while (newline >= 0 && newline < m.index) {
        line++;
        newline = text.indexOf("\n", newline + 1);
      }
      result += this.text(text.slice(cursor, m.index));
      cursor = m.index + m[0].length;
      const [, literal, pass, anchor, angle, ref, macro, target, body, url, title, roles, double, wide, single, narrow, script, sub] = m;
      if (literal) result += this.text(literal);
      else if (pass !== undefined || macro === "pass") result += this.html ? passThrough(pass ?? body) : this.text(pass ?? body);
      else if (anchor || macro === "anchor") result += this.html ? `<span id="${escape(anchor || target)}"></span>` : "";
      else if (angle || macro === "xref") {
        const id = (angle || target).trim();
        const label = ref || body;
        result += this.link(id, label ? nested(label) : this.text(this.xrefLabel(id)), true);
      } else if (url || macro === "link") {
        let href = url && title === undefined ? url.replace(/[.,;:!?]+$/, "") : url || target;
        if (url && title === undefined && href.endsWith(")") && !href.includes("(")) href = href.slice(0, -1);
        const label = title || body;
        result += this.link(href, label ? nested(label.replace(/\\\]/g, "]")) : this.text(href.replace(/^mailto:/, "")));
        if (url) result += this.text(url.slice(href.length));
      } else if (macro === "image") {
        result += this.image(target, body, line);
      } else if (macro === "footnote") {
        let n = target ? this.noteIds.get(target) : undefined;
        if (!n) {
          n = this.notes.push({ body: "", line });
          if (target) this.noteIds.set(target, n);
          this.notes[n - 1].body = nested(body);
        }
        result += this.html ? `<sup class="footnote"><a href="#fn-${n}">${n}</a></sup>` : `[^${n}]`;
      } else if (macro === "icon") {
        const symbol = this.text(icons.get(target) ?? target);
        result += this.html ? `<span class="icon" role="img" aria-label="${escape(target)}">${symbol}</span>` : symbol;
      } else if (macro) {
        const content = macro === "menu" ? [target, ...body.split(">").map(s => s.trim())].join(" › ") : body;
        const kind = /^(stem|asciimath|latexmath)$/.test(macro) ? "math" : macro;
        const tag = kind === "kbd" ? "kbd" : "span";
        result += this.html ? `<${tag} class="${kind}">${escape(content)}</${tag}>` : this.text(content);
      } else if (m[0] === " +\n") result += this.html ? "<br>\n" : "  \n";
      else {
        const marker = (double || single || script)[0];
        const raw = wide || narrow || sub;
        const inner = marker === "`" ? this.text(raw) : nested(raw);
        if (this.html) {
          const tag = roles ? "span" : ({ "*": "strong", _: "em", "`": "code", "#": "mark", "^": "sup", "~": "sub" } as Record<string, string>)[marker];
          result += `<${tag}${roles ? ` class="${roles.replaceAll(".", " ")}"` : ""}>${inner}</${tag}>`;
        } else {
          const mark = roles === "line-through" ? "~~" : marker === "*" ? "**" : marker === "_" ? "*" : marker === "`" ? "`" : "";
          result += mark + (marker === "`" ? raw : inner) + mark;
        }
      }
    }
    return result + this.text(text.slice(cursor));
  }

  listing(block: BlockNode, line: number, diagram: boolean): string {
    const language = (diagram ? block.style : block.language || (block.kind === "source" ? this.attributes["source-language"] : ""))?.toLowerCase() ?? "";
    const lang = /^[\w.+-]+$/.test(language) ? language : "";
    if (!this.html) return fenced(block.content, lang);
    const copy = '<button type="button" data-action="copy">Copy</button>';
    const run = this.options.enableCodeExecution && executable.has(lang) && block.kind === "source" ? '<button type="button" data-action="run">Run</button>' : "";
    const tools = this.options.standalone ? "" : copy + run;
    const bar = `<div class="toolbar"><span>${diagram ? "Diagram · " : ""}${lang}</span>${tools}</div>`;
    const code = block.kind === "literal" || diagram ? escape(block.content) : highlight(block.content, lang);
    return `<div class="${diagram ? "diagram" : "listing"}" ${this.source(line)} data-language="${lang}">${lang || tools ? bar : ""}<pre ${this.source(line)}><code class="language-${lang}">${code}</code></pre></div>`;
  }

  table(table: TableModel, offset: number): string {
    const { rows, options } = table;
    if (!rows.length) return "";
    const columns = columnStyles(table);
    const header = options.includes("header") || (!options.includes("noheader") && rows.length > 1 && rows[1].line > rows[0].endLine + 1);
    const foot = options.includes("footer") && rows.length > Number(header);
    const total = columns.reduce((n, col) => n + col.width, 0);
    const rendered = rows.map((row, index) => {
      const tag = header && !index ? "th" : "td";
      const cells = row.cells.map((cell, i) => {
        const body = this.inline(cell.text, offset + cell.line);
        if (!this.html) return body.replaceAll("|", "\\|").replaceAll("\n", " ");
        return `<${tag} ${this.source(offset + cell.line)} style="text-align:${columns[i].align}">${body}</${tag}>`;
      });
      return this.html ? `<tr ${this.source(offset + row.line)}>${cells.join("")}</tr>` : `| ${cells.join(" | ")} |`;
    });
    if (!this.html) {
      const aligns = columns.map(c => c.align === "center" ? ":---:" : c.align === "right" ? "---:" : "---");
      rendered.splice(1, 0, `| ${aligns.join(" | ")} |`);
      return rendered.join("\n");
    }
    const widths = columns.map(c => `<col style="width:${+(100 * c.width / total).toFixed(2)}%">`).join("");
    const head = header ? `<thead>${rendered.shift()}</thead>` : "";
    const footer = foot ? `<tfoot>${rendered.pop()}</tfoot>` : "";
    return `<div class="scroll"><table ${this.source(offset + table.line)}><colgroup>${widths}</colgroup>${head}<tbody>${rendered.join("")}</tbody>${footer}</table></div>`;
  }

  list(block: BlockNode, offset: number): string {
    const tag = block.kind === "olist" ? "ol" : block.kind === "dlist" ? "dl" : "ul";
    const result: string[] = [];
    let level = 0;
    for (const item of block.items ?? []) {
      const line = item.line + offset;
      const body = this.inline(item.text, line);
      const term = item.term && this.inline(item.term, line);
      const next = Math.min(level + 1, item.level, 32);
      if (!this.html) {
        const check = item.checked === undefined ? "" : item.checked ? "[x] " : "[ ] ";
        const prefix = term ? `**${term}**: ` : tag === "ol" ? "1. " : "- ";
        result.push("    ".repeat(next - 1) + prefix + check + body);
      } else if (tag === "dl") result.push(`<dt ${this.source(line)}>${term}</dt><dd ${this.source(line)}>${body}</dd>`);
      else {
        if (level >= next) result.push("</li>", `</${tag}></li>`.repeat(level - next));
        else result.push(`<${tag} ${this.source(line)}>`);
        const check = item.checked === undefined ? "" : `<input type="checkbox" disabled${item.checked ? " checked" : ""}> `;
        result.push(`<li ${this.source(line)}${check ? ' class="task"' : ""}>${check}${body}`);
      }
      level = next;
    }
    if (!this.html) return result.join("\n");
    if (tag === "dl") return `<dl ${this.source(block.line + offset)}>${result.join("")}</dl>`;
    return result.join("") + `</li></${tag}>`.repeat(level);
  }

  toc(line: number): string {
    if (!this.html || this.renderedToc) return "";
    this.renderedToc = true;
    const max = Number(this.attributes.toclevels || 3);
    const links = this.doc.sections.filter(s => s.id && s.level <= max).map(s =>
      `<a href="#${escape(s.id!)}" style="padding-left:${Math.max(0, s.level - 1)}em">${escape(this.sectionTitles.get(s) ?? s.title)}</a>`);
    return links.length ? `<nav id="toc" ${this.source(line)}><strong>${escape(this.attributes["toc-title"] ?? "Table of Contents")}</strong>${links.join("")}</nav>` : "";
  }

  nested(content: string, offset: number, depth: number): string {
    if (depth >= 10) return this.text(content);
    const doc = parseAsciiDoc(content);
    const { attributes, advance } = this;
    if (doc.attributeEntries.length) this.attributes = Object.assign(Object.create(null), attributes);
    this.advance = this.attributeCursor(doc, this.attributes);
    const body = this.blocks(doc, offset, depth + 1);
    this.attributes = attributes;
    this.advance = advance;
    return body;
  }

  blockBody(block: BlockNode, offset: number, depth: number): string {
    const { kind, content, style = "" } = block;
    const line = offset + block.line;
    const at = this.source(line);
    const inner = () => block.delimiter ? this.nested(content, line, depth) : this.inline(content, line);
    if (style === "tabs") {
      const items = tabs(block);
      if (!items.length) return inner();
      const interactive = this.html && !this.options.standalone;
      const buttons = items.map((item, i) => `<button type="button" role="tab" data-tab="${i}" aria-selected="${!i}">${escape(item.label)}</button>`);
      const panels = items.map((item, i) => {
        const body = this.nested(item.body, line + item.line - 1, depth);
        if (!this.html) return `**${this.text(item.label)}**\n\n${body}`;
        return `<div role="tabpanel" data-panel="${i}" ${this.source(line + item.line)}${interactive && i ? " hidden" : ""}>${interactive ? "" : `<strong>${escape(item.label)}</strong>`}${body}</div>`;
      });
      if (!this.html) return panels.join("\n\n");
      return `<div class="tabs" ${at}>${interactive ? `<div role="tablist">${buttons.join("")}</div>` : ""}${panels.join("")}</div>`;
    }
    if (diagrams.has(style) || ["listing", "literal", "source"].includes(kind)) return this.listing(block, line, diagrams.has(style));
    if (kind === "table" && block.table) return this.table(block.table, offset);
    if (block.items) return this.list(block, offset);
    if (kind === "image") {
      const raw = content.slice(content.indexOf("[") + 1, content.lastIndexOf("]"));
      const image = this.image(this.expand(block.target ?? ""), raw, line, block);
      return this.html ? `<figure ${at}>${image}</figure>` : image;
    }
    if (kind === "toc") return this.toc(line);
    if (kind === "thematic-break" || kind === "page-break") return this.html ? `<hr ${at} class="${kind}">` : "---";
    if (kind === "passthrough") return this.html ? `<div ${at}>${passThrough(content)}</div>` : this.text(content);
    if (kind === "admonition" || /^(NOTE|TIP|IMPORTANT|WARNING|CAUTION)$/.test(style)) {
      const badge = escape(style || "NOTE");
      const body = inner();
      if (!this.html) return `> **${badge}:** ${body.replaceAll("\n", "\n> ")}`;
      return `<aside class="admonition ${badge}" ${at}><strong class="badge">${badge}</strong>${block.delimiter ? body : `<p ${at}>${body}</p>`}</aside>`;
    }
    if (kind === "quote" || kind === "verse" || style === "quote") {
      const body = kind === "verse" ? this.inline(content, line) : inner();
      const author = block.positional.slice(1).join(", ");
      if (!this.html) return `> ${body.replaceAll("\n", "\n> ")}${author ? `\n> — ${this.text(author)}` : ""}`;
      return `<blockquote class="${kind}" ${at}>${body}${author ? `<footer>— ${escape(author)}</footer>` : ""}</blockquote>`;
    }
    if (kind === "example" || kind === "sidebar" || kind === "open") {
      const body = inner();
      return this.html ? `<div class="${kind}" ${at}>${body}</div>` : body;
    }
    const body = this.inline(content, line);
    return this.html ? `<p ${at}>${body}</p>` : body;
  }

  block(block: BlockNode, offset: number, depth: number): string {
    if (["comment", "ifdef", "ifndef", "ifeval", "endif"].includes(block.kind)) return "";
    this.advance(block.line);
    const line = block.line + offset;
    const title = block.title ? this.inline(block.title, block.metadataLine ? offset + block.metadataLine : line) : "";
    const body = this.blockBody(block, offset, depth);
    if (!this.html) return title ? `**${title}**\n\n${body}` : body;
    const id = block.anchorId ? ` id="${escape(block.anchorId)}"` : "";
    if (block.options.includes("collapsible")) {
      return `<details ${this.source(line)}${id}${block.options.includes("open") ? " open" : ""}><summary>${title || "Details"}</summary>${body}</details>`;
    }
    if (!title && !id && !block.roles.length) return body;
    return `<div ${this.source(line)}${id} class="${escape(block.roles.join(" "))}">${title ? `<div class="caption">${title}</div>` : ""}${body}</div>`;
  }

  heading(section: SectionNode, offset: number): string {
    this.advance(section.line);
    const line = offset + section.line;
    const title = this.inline(section.title, line);
    const level = Math.min(6, section.level + 1);
    if (!this.html) return `${"#".repeat(level)} ${title}`;
    const id = section.id && escape(section.id);
    const anchor = id ? `<a class="anchor" href="#${id}" aria-label="Permalink">#</a>` : "";
    return `<h${level} ${this.source(line)}${id ? ` id="${id}"` : ""}>${title}${anchor}</h${level}>`;
  }

  blocks(doc: AsciiDocDocument, offset = 0, depth = 0, limit = MAX_RENDER_CHARS): string {
    const out: string[] = [];
    const separator = this.html ? "\n" : "\n\n";
    const notice = this.html ? `<p>${TRUNCATED}</p>` : TRUNCATED;
    let remaining = limit - notice.length - separator.length;
    // Only append complete blocks, never slice HTML, entities or Markdown.
    function append(value: string) {
      if (!value || remaining < 0) return;
      remaining -= value.length + (out.length ? separator.length : 0);
      out.push(remaining < 0 ? notice : value);
    }
    const h = doc.header;
    if (h && !Object.hasOwn(this.attributes, "notitle")) {
      const title = this.inline(h.title, h.line + offset);
      if (this.html) {
        const meta = [h.author, h.email, h.revision].filter(Boolean).map(v => escape(v!)).join(" · ");
        const at = this.source(h.line + offset);
        append(`<header ${at}><h1 ${at}>${title}</h1>${meta ? `<div class="meta">${meta}</div>` : ""}</header>`);
      } else append(`# ${title}`);
    }
    if (!depth && Object.hasOwn(this.attributes, "toc") && !doc.blocks.some(b => b.kind === "toc")) {
      append(this.toc(doc.attributeEntries.find(a => a.name === "toc")?.line ?? 1));
    }
    let index = 0;
    for (const block of doc.blocks) {
      while (remaining >= 0 && doc.sections[index]?.line < block.line) append(this.heading(doc.sections[index++], offset));
      if (remaining < 0) break;
      append(this.block(block, offset, depth));
    }
    while (remaining >= 0 && index < doc.sections.length) append(this.heading(doc.sections[index++], offset));
    if (remaining >= 0 && !depth && this.notes.length) {
      const notes = this.notes.map(({ body, line }, i) => this.html ? `<li id="fn-${i + 1}" ${this.source(line)}>${body}</li>` : `[^${i + 1}]: ${body}`);
      const at = this.source(this.notes[0].line);
      append(this.html ? `<section class="footnotes" ${at}><ol ${at}>${notes.join("")}</ol></section>` : notes.join("\n"));
    }
    return out.join(separator);
  }
}

export function renderAsciiDocHtml(doc: AsciiDocDocument, options: HtmlRenderOptions = {}): string {
  const renderer = new Renderer(doc, true, options);
  const antora = options.antoraContext;
  const path = antora?.isAntora ? [antora.componentTitle || antora.componentName, antora.componentVersion, antora.moduleName].filter(Boolean).join(" / ") : "";
  const title = escape(renderer.expand(doc.header?.title || "AsciiDoc"));
  const lang = escape(renderer.attributes.lang || "en");
  const head = `<!DOCTYPE html>\n<html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title><style>${styles(options)}</style></head><body><main>${path ? `<div class="crumbs">${escape(path)}</div>` : ""}`;
  const tail = `</main>${options.standalone ? "" : bridge}</body></html>`;
  const limit = options.standalone ? Number.POSITIVE_INFINITY : MAX_RENDER_CHARS - head.length - tail.length;
  if (!options.standalone && limit < TRUNCATED.length + 8) return `<!DOCTYPE html><html><body><main><p>${TRUNCATED}</p>${tail}`;
  return head + renderer.blocks(doc, 0, 0, limit) + tail;
}

export function renderAsciiDocToMarkdown(doc: AsciiDocDocument): string {
  return new Renderer(doc, false).blocks(doc);
}

// Markdown refactoring operates on source lines, not HTML. Protect literal
// spans and destinations before translating emphasis, including inside cells.
const markdownToken = /\\[\\*_`~\[\]!]|(?<ticks>`+)(.+?)\k<ticks>|(!?)\[((?:\\.|[^\\\[\]])*)\]\((<[^>]*>|(?:[^()\s]|\([^()]*\))+)(?:[ \t]+"[^"\n]*")?\)|(?<strong>\*\*|__|~~)(?=\S)(.*?\S)\k<strong>|(?<![\w*_])(?<em>[*_])(?=\S)(.*?\S)\k<em>(?![\w*_])/g;

function markdownInline(text: string, fragments: Set<string>, wholeLine = false, depth = 0): string {
  if (depth >= 10) return text;
  const nested = (part: string) => markdownInline(part, fragments, false, depth + 1);
  const line = wholeLine ? text.trim() : "";
  let blockImage = false;
  const converted = text.replace(markdownToken, (raw, ticks, code, image, label, url, strong, bold, em, italic) => {
    if (ticks) return "`" + code + "`";
    if (url) {
      const target = url.replace(/^<|>$/g, "").replaceAll(" ", "%20");
      const title = nested(label);
      if (image) {
        blockImage = raw === line;
        const alt = /[,\]"]|^[\w.-]+\s*=/.test(title) ? `"${title.replaceAll('"', '""')}"` : title;
        return `${blockImage ? "image::" : "image:"}${target}[${alt}]`;
      }
      if (target.startsWith("#")) {
        fragments.add(target.slice(1));
        return `<<${target.slice(1)},${title}>>`;
      }
      return `${/^(?:https?:\/\/|mailto:)/i.test(target) ? "" : "link:"}${target}[${title}]`;
    }
    if (strong === "~~") return `[.line-through]#${nested(bold)}#`;
    if (strong) return `*${nested(bold)}*`;
    if (em) return `_${nested(italic)}_`;
    return raw;
  });
  return blockImage ? converted.trim() : converted;
}

function markdownCells(line: string): string[] {
  const cells = line.trim().split(/(?<!\\)\|/);
  if (cells[0] === "") cells.shift();
  if (cells.at(-1) === "") cells.pop();
  return cells.map(cell => cell.trim());
}

function delimiter(char: string, body: string[]): string {
  let fence = char.repeat(4);
  for (const line of body) {
    const candidate = line.trimEnd();
    if (candidate.length >= fence.length && candidate === char.repeat(candidate.length)) fence = candidate + char;
  }
  return fence;
}

function markdownBlocks(lines: string[], warnings: string[], fragments = new Set<string>(), depth = 0): string[] {
  const out: string[] = [];
  const headings = new Map<string, number>();
  const nextSuffix = new Map<string, number>();
  const indents: number[] = [];
  const rule = /^ {0,3}(?:(?:-\s*){3,}|(?:\*\s*){3,}|(?:_\s*){3,})$/;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const next = lines[i + 1] ?? "";
    const fence = /^ {0,3}(`{3,}|~{3,})\s*([\w+.-]*)/.exec(line);
    if (fence) {
      const start = i;
      const close = new RegExp(`^ {0,3}${fence[1][0]}{${fence[1].length},}\\s*$`);
      while (++i < lines.length && !close.test(lines[i])) { /* retain raw body */ }
      if (i === lines.length) warnings.push(`Unclosed code fence at line ${start + 1}; inserted closing delimiter.`);
      const body = lines.slice(start + 1, i);
      const marker = selectListingDelimiter(body.join("\n"));
      out.push(fence[2] ? `[source,${fence[2]}]` : "[source]", marker);
      for (const value of body) out.push(value);
      out.push(marker);
      continue;
    }
    if (/^ {0,3}>/.test(line) && depth < 12) {
      const quoted: string[] = [];
      while (i < lines.length && /^ {0,3}>/.test(lines[i])) quoted.push(lines[i++].replace(/^ {0,3}> ?/, ""));
      i--;
      const alert = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*$/i.exec(quoted[0]);
      if (alert) quoted.shift();
      const body = markdownBlocks(quoted, warnings, fragments, depth + 1);
      const marker = delimiter(alert ? "=" : "_", body);
      out.push(alert ? `[${alert[1].toUpperCase()}]` : "[quote]", marker);
      for (const value of body) out.push(value);
      out.push(marker);
      continue;
    }
    const heading = /^ {0,3}(#{1,6})(?:\s+(.+?)|)\s*$/.exec(line);
    const list = /^(\s*)([-+*]|\d+[.)])\s+(?:\[([ xX])\]\s+)?(.*)$/.exec(line);
    const setext = !heading && !list && line.trim() && !rule.test(line) && /^ {0,3}(=+|-+)\s*$/.exec(next);
    if (heading || setext) {
      const level = heading ? heading[1].length : next.trimStart().startsWith("=") ? 1 : 2;
      const title = heading ? (heading[2] ?? "").replace(/\s+#+$/, "") : line.trim();
      if (setext) i++;
      const slug = title.toLowerCase().replace(/[^\p{L}\p{M}\p{N}_ -]/gu, "").replaceAll(" ", "-");
      if (slug) {
        let id = slug, suffix = nextSuffix.get(slug) ?? 1;
        while (headings.has(id)) id = `${slug}-${suffix++}`;
        nextSuffix.set(slug, suffix);
        headings.set(id, out.length);
      }
      out.push(`${"=".repeat(level)} ${markdownInline(title, fragments)}`);
      // The line immediately after a document title is parsed as an author.
      if (level === 1 && lines[i + 1]?.trim() && !/^#{1,6}\s/.test(lines[i + 1])) out.push("");
      continue;
    }
    if (line.includes("|") && next.includes("|")) {
      const align = markdownCells(next);
      const head = markdownCells(line);
      if (align.length && align.length === head.length && align.every(s => /^:?-+:?$/.test(s))) {
        const cols = align.map(s => s.endsWith(":") ? s.startsWith(":") ? "^1" : ">1" : "1");
        const row = (cells: string[]) => "|" + cells.map(cell => markdownInline(cell, fragments)).join(" |");
        out.push(`[cols="${cols.join(",")}",options="header"]`, "|===", row(head));
        i++;
        while (lines[i + 1]?.includes("|")) out.push(row(markdownCells(lines[++i])));
        out.push("|===");
        continue;
      }
    }
    if (rule.test(line)) { out.push("'''"); continue; }
    if (list) {
      const indent = list[1].replaceAll("\t", "    ").length;
      while (indents.length && indents.at(-1)! > indent) indents.pop();
      if (indents.at(-1) !== indent) indents.push(indent);
      const marker = (/^\d/.test(list[2]) ? "." : "*").repeat(indents.length);
      const check = list[3] === undefined ? "" : list[3] === " " ? "[ ] " : "[*] ";
      out.push(`${marker} ${check}${markdownInline(list[4], fragments)}`);
      continue;
    }
    if (line.trim()) indents.length = 0;
    out.push(markdownInline(line, fragments, true));
  }
  // Resolve forward and backward links without touching fenced or inline code.
  for (const [slug, index] of headings) {
    if (fragments.has(slug)) out[index] = `[#${slug}]\n${out[index]}`;
  }
  return out;
}

export function convertMarkdownToAsciiDoc(markdown: string): { asciidoc: string; warnings: string[] } {
  const warnings: string[] = [];
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  return { asciidoc: markdownBlocks(lines, warnings).join("\n"), warnings };
}
