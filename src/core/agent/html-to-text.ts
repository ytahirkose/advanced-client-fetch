const NAMED_HTML_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ndash: "\u2013",
  mdash: "\u2014",
  hellip: "\u2026",
  copy: "\u00a9",
  reg: "\u00ae",
  trade: "\u2122",
  lsquo: "\u2018",
  rsquo: "\u2019",
  ldquo: "\u201c",
  rdquo: "\u201d"
};

const SKIP_CONTENT_TAGS = new Set(["script", "style", "noscript"]);

const BLOCK_TAGS = new Set([
  "br",
  "p",
  "div",
  "li",
  "tr",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "section",
  "article",
  "header",
  "footer",
  "nav",
  "main",
  "blockquote",
  "pre",
  "hr",
  "ul",
  "ol",
  "table",
  "thead",
  "tbody",
  "td",
  "th"
]);

function decodeHtmlEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, entity: string) => {
    const lower = entity.toLowerCase();
    if (lower.startsWith("#")) {
      const cp = lower.startsWith("#x")
        ? parseInt(lower.slice(2), 16)
        : parseInt(lower.slice(1), 10);
      if (!Number.isInteger(cp) || cp < 0) return match;
      // As in HTML: NUL, surrogates and out-of-range code points become U+FFFD.
      if (cp === 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) return "\ufffd";
      return String.fromCodePoint(cp);
    }
    return Object.hasOwn(NAMED_HTML_ENTITIES, lower) ? NAMED_HTML_ENTITIES[lower]! : match;
  });
}

function findTagEnd(html: string, start: number): number {
  const len = html.length;
  let quote = 0;
  // Last non-whitespace character outside quotes: a quote only opens an attribute value right
  // after `=` (so `alt=Don't` does not swallow the rest of the document, as in browsers).
  let prev = 0;
  for (let i = start; i < len; i++) {
    const ch = html.charCodeAt(i);
    if (quote !== 0) {
      if (ch === quote) {
        quote = 0;
        prev = ch;
      }
    } else if ((ch === 34 || ch === 39) && prev === 61 /* = */) {
      quote = ch;
    } else if (ch === 62) {
      return i;
    } else if (ch !== 32 && ch !== 9 && ch !== 10 && ch !== 13 && ch !== 12) {
      prev = ch;
    }
  }
  return -1;
}

/** End of the comment whose text starts at `start`; as in browsers, also `<!-->`, `<!--->`, `--!>`. */
function findCommentEnd(html: string, start: number): number {
  if (html.startsWith(">", start)) return start + 1;
  if (html.startsWith("->", start)) return start + 2;
  COMMENT_END.lastIndex = start;
  return COMMENT_END.test(html) ? COMMENT_END.lastIndex : html.length;
}

const COMMENT_END = /--!?>/g;

/** One sticky-free, case-insensitive matcher per raw-text tag (`</script`, `</style`, ...). */
const CLOSING_RAW_TAG: Record<string, RegExp> = {
  script: /<\/script(?=[\s/>])/gi,
  style: /<\/style(?=[\s/>])/gi,
  noscript: /<\/noscript(?=[\s/>])/gi
};

function findClosingRawTag(html: string, from: number, tagName: string): number {
  // Linear: a case-insensitive search from `from` (the whole document is never lowercased again
  // for every raw-text tag, which made many `<script>` tags quadratic).
  const re = CLOSING_RAW_TAG[tagName];
  if (!re) return html.length;
  re.lastIndex = from;
  const match = re.exec(html);
  if (!match) return html.length;
  const end = html.indexOf(">", match.index + match[0].length);
  return end === -1 ? html.length : end + 1;
}

/**
 * Linear-time HTML-to-plain-text converter.
 * Strips `<script>`, `<style>`, `<noscript>`, HTML comments, and tags, decodes common
 * HTML entities in a single pass, and collapses redundant whitespace.
 */
export function stripHtmlToText(html: string): string {
  const out: string[] = [];
  const len = html.length;
  let i = 0;
  let textStart = 0;

  while (i < len) {
    if (html.charCodeAt(i) !== 60 /* < */) {
      i++;
      continue;
    }

    // HTML comment <!-- ... -->
    if (html.startsWith("<!--", i)) {
      if (i > textStart) out.push(html.slice(textStart, i));
      i = findCommentEnd(html, i + 4);
      textStart = i;
      continue;
    }

    const next = i + 1 < len ? html.charAt(i + 1) : "";
    if (!/[a-zA-Z!?/]/.test(next)) {
      i++;
      continue;
    }

    if (i > textStart) out.push(html.slice(textStart, i));

    const tagEnd = findTagEnd(html, i + 1);
    if (tagEnd === -1) {
      // Unclosed tag/declaration: drop remainder safely
      i = len;
      textStart = len;
      break;
    }

    const rawTag = html.slice(i + 1, tagEnd);
    const trimmed = rawTag.trim();
    const isClosing = trimmed.startsWith("/");
    const nameMatch = /^\/?\s*([a-zA-Z][a-zA-Z0-9:-]*)/.exec(trimmed);
    const tagName = nameMatch ? nameMatch[1]!.toLowerCase() : "";

    if (!isClosing && SKIP_CONTENT_TAGS.has(tagName)) {
      // `<script/>` is an ordinary start tag in HTML, so its content is skipped as well
      i = findClosingRawTag(html, tagEnd + 1, tagName);
      out.push(" ");
      textStart = i;
      continue;
    }

    if (BLOCK_TAGS.has(tagName)) {
      out.push("\n");
    }

    i = tagEnd + 1;
    textStart = i;
  }

  if (textStart < len) {
    out.push(html.slice(textStart));
  }

  const decoded = decodeHtmlEntities(out.join(""));
  return decoded
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t\f\v]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
