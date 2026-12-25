import { parseHTML } from "linkedom";

interface DomAttr {
  name: string;
  value: string;
}

interface DomNode {
  nodeType: number;
  parentNode: DomNode | null;
  childNodes: ArrayLike<DomNode>;
  firstChild: DomNode | null;
  textContent: string | null;
  removeChild(child: DomNode): DomNode;
  insertBefore(newNode: DomNode, refNode: DomNode | null): DomNode;
}

interface DomElement extends DomNode {
  tagName: string;
  attributes: ArrayLike<DomAttr>;
  innerHTML: string;
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
  hasAttribute(name: string): boolean;
}

const STRIP_ENTIRE_TAGS = new Set([
  "script",
  "style",
  "noscript",
  "object",
  "embed",
  "applet",
  "form",
  "input",
  "button",
  "textarea",
  "select",
  "option",
  "base",
  "meta",
  "link",
  "title",
  "head",
  "svg",
  "math",
]);

const ALLOWED_TAGS = new Set([
  "a",
  "abbr",
  "article",
  "aside",
  "audio",
  "b",
  "blockquote",
  "br",
  "caption",
  "cite",
  "code",
  "col",
  "colgroup",
  "dd",
  "del",
  "details",
  "dfn",
  "div",
  "dl",
  "dt",
  "em",
  "figcaption",
  "figure",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "hr",
  "i",
  "iframe",
  "img",
  "ins",
  "kbd",
  "li",
  "mark",
  "ol",
  "p",
  "picture",
  "pre",
  "q",
  "s",
  "samp",
  "section",
  "small",
  "source",
  "span",
  "strong",
  "sub",
  "summary",
  "sup",
  "table",
  "tbody",
  "td",
  "tfoot",
  "th",
  "thead",
  "time",
  "tr",
  "u",
  "ul",
  "video",
]);

const ALLOWED_ATTRS_BY_TAG: Record<string, Set<string>> = {
  "*": new Set(["title", "lang", "dir"]),
  a: new Set(["href", "title", "rel", "target"]),
  img: new Set(["src", "alt", "title", "width", "height", "loading"]),
  iframe: new Set(["src", "title", "width", "height", "allowfullscreen", "loading"]),
  audio: new Set(["src", "controls", "preload"]),
  video: new Set(["src", "poster", "controls", "preload", "width", "height"]),
  source: new Set(["src", "type"]),
  time: new Set(["datetime"]),
  td: new Set(["colspan", "rowspan"]),
  th: new Set(["colspan", "rowspan", "scope"]),
  ol: new Set(["start", "type"]),
};

const ALLOWLISTED_IFRAME_HOSTS = new Set([
  "www.youtube.com",
  "youtube.com",
  "www.youtube-nocookie.com",
  "youtube-nocookie.com",
  "player.vimeo.com",
]);

function isSafeHttpUrl(raw: string, baseUrl?: string | null): string | null {
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }
  // Reject control characters or whitespace-obfuscated schemes like "java\tscript:"
  // biome-ignore lint/suspicious/noControlCharactersInRegex: intentional check to strip/reject control chars in URLs
  const cleaned = trimmed.replace(/[\u0000-\u001f\u007f]/g, "");
  try {
    const resolved = baseUrl ? new URL(cleaned, baseUrl) : new URL(cleaned);
    if (resolved.protocol === "http:" || resolved.protocol === "https:") {
      return resolved.toString();
    }
    if (resolved.protocol === "mailto:") {
      return resolved.toString();
    }
    return null;
  } catch {
    return null;
  }
}

function isAllowlistedIframeSrc(raw: string): string | null {
  const safe = isSafeHttpUrl(raw);
  if (!safe) {
    return null;
  }
  try {
    const parsed = new URL(safe);
    if (parsed.protocol !== "https:") {
      return null;
    }
    if (!ALLOWLISTED_IFRAME_HOSTS.has(parsed.hostname.toLowerCase())) {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

function parseDimension(value: string | null): number | null {
  if (!value) {
    return null;
  }
  const match = /^\s*(\d+(?:\.\d+)?)\s*(?:px)?\s*$/i.exec(value);
  if (!match?.[1]) {
    return null;
  }
  return Number(match[1]);
}

function isTrackingPixel(el: DomElement): boolean {
  const width = parseDimension(el.getAttribute("width"));
  const height = parseDimension(el.getAttribute("height"));
  if (width !== null && height !== null && width <= 1 && height <= 1) {
    return true;
  }
  if ((width !== null && width === 0) || (height !== null && height === 0)) {
    return true;
  }

  const style = (el.getAttribute("style") ?? "").toLowerCase();
  if (
    /display\s*:\s*none/.test(style) ||
    /visibility\s*:\s*hidden/.test(style) ||
    /opacity\s*:\s*0(?:\D|$)/.test(style) ||
    /width\s*:\s*[01]px/.test(style) ||
    /height\s*:\s*[01]px/.test(style)
  ) {
    return true;
  }

  const src = (el.getAttribute("src") ?? "").toLowerCase();
  if (
    src.includes("/open?token=") ||
    src.includes("mailchimp.com/track/open") ||
    src.includes("list-manage.com/track/open") ||
    src.includes("substack.com/api/v1/email/open") ||
    src.includes("pixel.gif") ||
    src.includes("spacer.gif")
  ) {
    return true;
  }

  return false;
}

function sanitizeNode(node: DomNode, baseUrl?: string | null): void {
  const children = Array.from(node.childNodes);

  for (const child of children) {
    // Remove HTML comments (8) and processing instructions (7)
    if (child.nodeType === 8 || child.nodeType === 7) {
      child.parentNode?.removeChild(child);
      continue;
    }

    if (child.nodeType !== 1) {
      continue;
    }

    const el = child as DomElement;
    const tag = el.tagName.toLowerCase();

    if (STRIP_ENTIRE_TAGS.has(tag)) {
      el.parentNode?.removeChild(el);
      continue;
    }

    if (tag === "iframe") {
      const safeIframeSrc = isAllowlistedIframeSrc(el.getAttribute("src") ?? "");
      if (!safeIframeSrc) {
        el.parentNode?.removeChild(el);
        continue;
      }
      el.setAttribute("src", safeIframeSrc);
    }

    if (tag === "img") {
      if (isTrackingPixel(el)) {
        el.parentNode?.removeChild(el);
        continue;
      }
      const safeSrc = isSafeHttpUrl(el.getAttribute("src") ?? "", baseUrl);
      if (!safeSrc || safeSrc.startsWith("mailto:")) {
        el.parentNode?.removeChild(el);
        continue;
      }
      el.setAttribute("src", safeSrc);
      el.setAttribute("loading", "lazy");
    }

    if (!ALLOWED_TAGS.has(tag)) {
      // Unwrap unknown safe structural tags while preserving sanitized children
      sanitizeNode(el, baseUrl);
      while (el.firstChild) {
        el.parentNode?.insertBefore(el.firstChild, el);
      }
      el.parentNode?.removeChild(el);
      continue;
    }

    const globalAllowed = ALLOWED_ATTRS_BY_TAG["*"] ?? new Set<string>();
    const tagAllowed = ALLOWED_ATTRS_BY_TAG[tag] ?? new Set<string>();

    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      if (name.startsWith("on") || name === "style" || name === "srcdoc") {
        el.removeAttribute(attr.name);
        continue;
      }
      if (!globalAllowed.has(name) && !tagAllowed.has(name)) {
        el.removeAttribute(attr.name);
        continue;
      }

      if (name === "href" || name === "src" || name === "poster") {
        const safeUrl = isSafeHttpUrl(attr.value, baseUrl);
        if (!safeUrl || (name !== "href" && safeUrl.startsWith("mailto:"))) {
          el.removeAttribute(attr.name);
        } else {
          el.setAttribute(attr.name, safeUrl);
        }
      }
    }

    if (tag === "a" && el.hasAttribute("href")) {
      el.setAttribute("target", "_blank");
      el.setAttribute("rel", "noopener noreferrer");
    }

    sanitizeNode(el, baseUrl);
  }
}

export interface SanitizedHtmlResult {
  html: string;
  text: string;
}

export function sanitizeHtml(rawHtml: string, baseUrl?: string | null): SanitizedHtmlResult {
  const input = rawHtml.trim();
  if (!input) {
    return { html: "", text: "" };
  }

  const { document } = parseHTML(`<!doctype html><html><body>${input}</body></html>`);
  const body = document.body as unknown as DomElement;
  sanitizeNode(body, baseUrl);

  const html = body.innerHTML.trim();
  const text = (body.textContent ?? "").replace(/\s+/g, " ").trim();

  return { html, text };
}

export function extractPlainText(rawHtmlOrText: string): string {
  if (!rawHtmlOrText.trim()) {
    return "";
  }
  const { text } = sanitizeHtml(rawHtmlOrText);
  return text;
}
