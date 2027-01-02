import { measuredRowCount } from "./ui-helpers.ts";

const layoutProperties = [
  "fontFamily", "fontSize", "fontWeight", "fontStyle", "fontVariant", "fontKerning", "letterSpacing",
  "wordSpacing", "lineHeight", "tabSize", "textIndent", "textTransform", "textRendering", "direction",
  "overflowWrap", "wordBreak", "paddingLeft", "paddingRight",
] as const;

export type WebComputedStyle = Partial<Record<typeof layoutProperties[number] | "paddingTop" | "paddingBottom", string>>;
export interface WebDomRect { height: number }
export interface WebDomElement {
  tagName?: string;
  clientWidth: number;
  style: Record<string, string>;
  textContent: string | null;
  parentNode?: WebDomElement | null;
  appendChild(child: WebDomElement): void;
  removeChild(child: WebDomElement): void;
  remove?(): void;
  querySelector?(selector: string): WebDomElement | null;
  getBoundingClientRect(): WebDomRect;
}
export interface WebDomDocument {
  body: WebDomElement;
  createElement(tag: string): WebDomElement;
  fonts?: { ready?: { then(onReady: () => void, onError?: () => void): unknown } };
}
export interface WebResizeObserverEntry {
  contentBoxSize?: readonly { inlineSize: number }[] | { inlineSize: number };
  contentRect?: { width: number };
}
export interface WebResizeObserver {
  observe(element: WebDomElement): void;
  disconnect(): void;
}
export interface WebDomEnv {
  document: WebDomDocument;
  getComputedStyle(element: WebDomElement): WebComputedStyle | null;
  ResizeObserver?: new (onChange: (entries?: readonly WebResizeObserverEntry[]) => void) => WebResizeObserver;
}
export type WebTextareaMetrics = { rows: number[]; lineHeight: number; paddingTop: number; paddingBottom: number };

export function getDefaultWebDomEnv(): WebDomEnv | null {
  const globals = globalThis as unknown as {
    document?: WebDomDocument;
    window?: Pick<WebDomEnv, "getComputedStyle" | "ResizeObserver">;
    ResizeObserver?: WebDomEnv["ResizeObserver"];
  };
  const { document, window } = globals;
  if (typeof document?.createElement !== "function" || !document.body || typeof window?.getComputedStyle !== "function") return null;
  return { document, getComputedStyle: window.getComputedStyle.bind(window), ResizeObserver: window.ResizeObserver ?? globals.ResizeObserver };
}

export function resolveTextareaElement(candidate: unknown): WebDomElement | null {
  function resolve(value: unknown, depth: number): WebDomElement | null {
    if (!value || typeof value !== "object") return null;
    const node = value as WebDomElement & { _node?: unknown; getNode?(): unknown; getScrollableNode?(): unknown };
    if (typeof node.tagName === "string" && node.tagName.toUpperCase() === "TEXTAREA") return node;
    const child = typeof node.querySelector === "function" ? node.querySelector("textarea") : null;
    if (child) return child;
    if (depth >= 4) return null;
    return resolve(node._node, depth + 1)
      ?? (typeof node.getNode === "function" ? resolve(node.getNode(), depth + 1) : null)
      ?? (typeof node.getScrollableNode === "function" ? resolve(node.getScrollableNode(), depth + 1) : null);
  }
  return resolve(candidate, 0);
}

function parsePx(value: string | undefined) {
  if (!value?.endsWith("px")) return null;
  const number = Number(value.slice(0, -2));
  return Number.isFinite(number) ? number : null;
}

function validWidth(width: number | undefined): width is number {
  return width !== undefined && Number.isFinite(width) && width > 0;
}

function createMirror(document: WebDomDocument) {
  const host = document.createElement("div");
  Object.assign(host.style, {
    position: "fixed", top: "-99999px", left: "-99999px", visibility: "hidden", pointerEvents: "none",
    overflow: "hidden", borderWidth: "0px", paddingTop: "0px", paddingBottom: "0px",
    whiteSpace: "pre-wrap", wordWrap: "break-word",
  });
  const probe = document.createElement("div");
  probe.style.whiteSpace = "nowrap";
  // Preserve the single space so browsers don't collapse the probe to zero height.
  probe.style.whiteSpaceCollapse = "preserve";
  probe.textContent = " ";
  const container = document.createElement("div");
  host.appendChild(probe);
  host.appendChild(container);
  document.body.appendChild(host);
  return { host, probe, container, children: [] as WebDomElement[] };
}

export function createWebTextareaMeasurer(env: WebDomEnv | null = getDefaultWebDomEnv()) {
  let mirror: ReturnType<typeof createMirror> | undefined;
  let disposed = false;
  return {
    measure(textarea: WebDomElement, lines: readonly string[], softWrap: boolean, fallbackLineHeight: number,
      contentWidth?: number): WebTextareaMetrics | null {
      if (disposed || !env || !textarea) return null;
      const clientWidth = textarea.clientWidth;
      if (!validWidth(clientWidth)) return null;
      const computed = env.getComputedStyle(textarea);
      if (!computed) return null;
      // Computed styles are live: snapshot them before mutating the mirror.
      const layout: Record<string, string> = { boxSizing: "border-box", width: `${clientWidth}px` };
      for (const key of layoutProperties) layout[key] = computed[key] ?? "";
      // Unlike clientWidth, the observed content box excludes padding and retains fractional pixels.
      if (validWidth(contentWidth)) {
        layout.boxSizing = "content-box";
        layout.width = `${contentWidth}px`;
        layout.paddingLeft = layout.paddingRight = "0px";
      }
      const paddingTop = parsePx(computed.paddingTop) ?? 8;
      const paddingBottom = parsePx(computed.paddingBottom) ?? 8;
      const lineHeight = parsePx(layout.lineHeight) ?? fallbackLineHeight;

      // Complete all writes before reading any geometry, even on large documents.
      const { host, probe, container, children } = mirror ??= createMirror(env.document);
      Object.assign(host.style, layout);
      const count = softWrap ? lines.length : 0;
      while (children.length > count) container.removeChild(children.pop()!);
      for (let i = 0; i < count; i++) {
        if (!children[i]) {
          const child = env.document.createElement("div");
          container.appendChild(child);
          children.push(child);
        }
        const text = lines[i] || " ";
        if (children[i].textContent !== text) children[i].textContent = text;
      }

      const probeHeight = probe.getBoundingClientRect().height;
      const unitLineHeight = Number.isFinite(probeHeight) && probeHeight > 0 ? probeHeight : lineHeight;
      const rows = children.map(child => measuredRowCount(child.getBoundingClientRect().height, unitLineHeight));
      return { rows, lineHeight: unitLineHeight, paddingTop, paddingBottom };
    },
    dispose() {
      disposed = true;
      if (!mirror) return;
      const { host } = mirror;
      if (host.parentNode) host.parentNode.removeChild(host);
      else host.remove?.();
      mirror = undefined;
    },
  };
}

export function observeWebTextarea(textarea: WebDomElement, onChange: (contentWidth?: number | null) => void,
  env: WebDomEnv | null = getDefaultWebDomEnv()): () => void {
  let active = true;
  const observer = env?.ResizeObserver ? new env.ResizeObserver(([entry] = []) => {
    if (!active) return;
    const size = entry?.contentBoxSize;
    const inlineSize = size && "inlineSize" in size ? size.inlineSize : size?.[0]?.inlineSize;
    const width = validWidth(inlineSize) ? inlineSize : entry?.contentRect?.width;
    onChange(validWidth(width) ? width : null);
  }) : null;
  observer?.observe(textarea);
  const ready = env?.document.fonts?.ready;
  if (typeof ready?.then === "function") ready.then(() => { if (active) onChange(); }, () => {});
  return () => {
    active = false;
    observer?.disconnect();
  };
}
