export function escapeHtml(value: string): string {
  return value.replace(
    /[&<>"']/g,
    (char) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
      })[char]!,
  );
}

const ALLOWED_TAGS = new Set([
  "a",
  "b",
  "blockquote",
  "br",
  "code",
  "em",
  "i",
  "img",
  "li",
  "ol",
  "p",
  "pre",
  "s",
  "span",
  "strong",
  "u",
  "ul",
]);

const VOID_TAGS = new Set(["br", "img"]);

/** Elements whose content is discarded together with the tags. */
const DROP_CONTENT_TAGS = new Set([
  "iframe",
  "math",
  "noembed",
  "noframes",
  "noscript",
  "object",
  "plaintext",
  "script",
  "style",
  "svg",
  "template",
  "textarea",
  "title",
  "xmp",
]);

function safeHttpUrl(value: string): string | null {
  const trimmed = value.trim();
  if (trimmed === "" || trimmed.length > 2_048) return null;
  for (let i = 0; i < trimmed.length; i++) {
    const code = trimmed.charCodeAt(i);
    if (code <= 0x20 || code === 0x7f) return null;
  }
  return /^https?:\/\//i.test(trimmed) ? trimmed : null;
}

function isWhitespace(char: string): boolean {
  return /\s/.test(char);
}

/**
 * Allowlist sanitizer for federated HTML.
 *
 * Remote instances supply `content` / `summary` as HTML. Only a small set of
 * structural tags and http(s) links/images are kept; every attribute other
 * than a validated `href` / `src` / `alt` is dropped, and raw markup
 * delimiters in text are escaped. Scriptable elements are removed with their
 * contents. The function is intentionally deterministic and dependency-free
 * so it can run at ingest as well as at the API boundary.
 */
export function sanitizeRemoteHtml(html: string): string {
  const out: string[] = [];
  const appendText = (text: string) => {
    if (text === "") return;
    out.push(text.replace(/</g, "&lt;").replace(/>/g, "&gt;"));
  };
  const len = html.length;
  let i = 0;

  while (i < len) {
    const lt = html.indexOf("<", i);
    if (lt === -1) {
      appendText(html.slice(i));
      break;
    }
    appendText(html.slice(i, lt));

    if (html.startsWith("<!--", lt)) {
      const end = html.indexOf("-->", lt + 4);
      if (end === -1) break;
      i = end + 3;
      continue;
    }
    if (html.startsWith("<![CDATA[", lt)) {
      const end = html.indexOf("]]>", lt + 9);
      if (end === -1) break;
      i = end + 3;
      continue;
    }
    if (html[lt + 1] === "!" || html[lt + 1] === "?") {
      const end = html.indexOf(">", lt + 2);
      if (end === -1) break;
      i = end + 1;
      continue;
    }

    if (html[lt + 1] === "/") {
      let j = lt + 2;
      while (j < len && isWhitespace(html[j]!)) j++;
      const nameStart = j;
      while (j < len && /[A-Za-z0-9:-]/.test(html[j]!)) j++;
      const name = html.slice(nameStart, j).toLowerCase();
      while (j < len && isWhitespace(html[j]!)) j++;
      if (name !== "" && html[j] === ">") {
        if (ALLOWED_TAGS.has(name) && !VOID_TAGS.has(name)) {
          out.push(`</${name}>`);
        }
        i = j + 1;
        continue;
      }
      out.push("&lt;");
      i = lt + 1;
      continue;
    }

    let j = lt + 1;
    if (!/[A-Za-z]/.test(html[j] ?? "")) {
      out.push("&lt;");
      i = lt + 1;
      continue;
    }
    const nameStart = j;
    while (j < len && /[A-Za-z0-9:-]/.test(html[j]!)) j++;
    const name = html.slice(nameStart, j).toLowerCase();

    let selfClosing = false;
    let closed = false;
    let malformed = false;
    const attrs: Array<{ name: string; value: string | null }> = [];
    while (j < len) {
      while (j < len && isWhitespace(html[j]!)) j++;
      if (j >= len) {
        malformed = true;
        break;
      }
      const ch = html[j]!;
      if (ch === ">") {
        j++;
        closed = true;
        break;
      }
      if (ch === "/") {
        if (html[j + 1] === ">") {
          selfClosing = true;
          j += 2;
          closed = true;
          break;
        }
        j++;
        continue;
      }
      const attrStart = j;
      while (j < len && !/[\s=/>]/.test(html[j]!)) j++;
      const attrName = html.slice(attrStart, j).toLowerCase();
      if (attrName === "") {
        j++;
        continue;
      }
      while (j < len && isWhitespace(html[j]!)) j++;
      let value: string | null = null;
      if (html[j] === "=") {
        j++;
        while (j < len && isWhitespace(html[j]!)) j++;
        const quote = html[j];
        if (quote === '"' || quote === "'") {
          j++;
          const valueStart = j;
          while (j < len && html[j] !== quote) j++;
          if (j >= len) {
            malformed = true;
            break;
          }
          value = html.slice(valueStart, j);
          j++;
        } else {
          const valueStart = j;
          while (j < len && !/[\s>]/.test(html[j]!)) j++;
          value = html.slice(valueStart, j);
        }
      }
      attrs.push({ name: attrName, value });
    }
    if (malformed || !closed) {
      out.push("&lt;");
      i = lt + 1;
      continue;
    }
    i = j;

    if (DROP_CONTENT_TAGS.has(name)) {
      if (!selfClosing) {
        const closePattern = new RegExp(`</${name}\\s*>`, "i");
        const rest = html.slice(i);
        const match = closePattern.exec(rest);
        i = match == null ? len : i + match.index + match[0].length;
      }
      continue;
    }
    if (!ALLOWED_TAGS.has(name)) continue;

    if (name === "a") {
      const rawHref = attrs.find((attr) => attr.name === "href")?.value;
      const href = rawHref == null ? null : safeHttpUrl(rawHref);
      out.push(
        href == null
          ? "<a>"
          : `<a href="${escapeHtml(href)}" rel="nofollow noopener noreferrer">`,
      );
      continue;
    }
    if (name === "img") {
      const rawSrc = attrs.find((attr) => attr.name === "src")?.value;
      const src = rawSrc == null ? null : safeHttpUrl(rawSrc);
      const alt = attrs.find((attr) => attr.name === "alt")?.value ?? null;
      if (src == null && alt == null) continue;
      let tag = "<img";
      if (src != null) tag += ` src="${escapeHtml(src)}"`;
      if (alt != null) tag += ` alt="${escapeHtml(alt)}"`;
      out.push(`${tag}>`);
      continue;
    }
    if (VOID_TAGS.has(name)) {
      out.push(`<${name}>`);
      continue;
    }
    out.push(`<${name}>`);
    if (selfClosing) out.push(`</${name}>`);
  }

  return out.join("");
}

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  "#39": "'",
  nbsp: " ",
};

function decodeEntities(value: string): string {
  return value.replace(/&(#?\w+);/g, (match, name: string) => {
    return ENTITIES[name] ?? match;
  });
}

/**
 * Best-effort HTML to plain text for compatibility APIs that want a `text`
 * field. The canonical representation stays `content_html`; this only removes
 * the tags and paragraph breaks that our own renderer emits.
 */
export function htmlToText(html: string): string {
  return decodeEntities(
    html
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/p>\s*<p>/gi, "\n\n")
      .replace(/<[^>]+>/g, ""),
  ).trim();
}

/**
 * Converts federated HTML into Misskey's plain-text/MFM vocabulary.
 *
 * Custom emoji are carried as `<img alt=":name:">`; links and mentions keep
 * their MFM representation so remote notes do not lose them.
 */
export function htmlToMfm(html: string): string {
  return decodeEntities(
    html
      .replace(/<img[^>]*alt="(:[^"]+:)"[^>]*>/gi, "$1")
      .replace(
        /<a[^>]*href="([^"]*)"[^>]*>(.*?)<\/a>/gi,
        (_match, href: string, text: string) =>
          text.startsWith("@") ? text : `[${text}](${href})`,
      )
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/p>\s*<p>/gi, "\n\n")
      .replace(/<[^>]+>/g, ""),
  ).trim();
}
