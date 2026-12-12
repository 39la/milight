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
