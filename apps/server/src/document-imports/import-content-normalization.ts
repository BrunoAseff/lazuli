/**
 * The last pass over every imported document, whatever its format: converters (BlockNote's HTML
 * and Markdown parsers, mammoth, our PDF reader) each leave their own small defects, and the
 * document schema rejects some of them outright. One invalid link used to fail the whole import.
 *
 * - links the editor cannot open (relative paths, "#anchors", other protocols) keep their text;
 * - a link split into pieces (line wraps, style changes) becomes one link again;
 * - web addresses written as plain text become links;
 * - control characters and terminal escape codes are dropped; line endings become "\n".
 */

type Styles = Record<string, unknown>;
type Text = { type: "text"; text: string; styles: Styles };
type Link = { type: "link"; href: string; content: Text[] };
type Inline = Text | Link;

const SAFE_HREF = /^(?:https?:\/\/|mailto:)/i;
/** Terminal color codes ("ESC[31m") in saved logs: built from the code point, not a literal. */
const ANSI_ESCAPE = new RegExp(`${String.fromCharCode(27)}\\[[0-9;?]*[ -/]*[@-~]`, "g");
/** Characters that rewrite how text displays (bidi overrides): the editor cannot keep them anyway. */
const character = (code: number) => String.fromCharCode(code);
// Built from code points: written literally they would be invisible in the source itself.
const BIDI_CONTROLS = new RegExp(
  `[${character(0x202a)}-${character(0x202e)}${character(0x2066)}-${character(0x2069)}]`,
  "g",
);
/** http(s) and www addresses, up to whitespace or a character that cannot end a URL in prose. */
const BARE_URL = /\b(?:https?:\/\/|www\.)[^\s<>"'`{}|\\^]+/gi;
const MAX_HREF_LENGTH = 2_048;

export const cleanImportedText = (text: string) => {
  const unified = text.replace(/\r\n?/g, "\n").replace(ANSI_ESCAPE, "").replace(BIDI_CONTROLS, "");
  let clean = "";
  for (const character of unified) {
    const code = character.charCodeAt(0);
    // Tab and line feed are text; every other C0 control (and DEL) is a leftover of the source.
    if ((code < 32 && code !== 9 && code !== 10) || code === 127) continue;
    clean += character;
  }
  return clean;
};

const isSafeHref = (href: string) =>
  href.length <= MAX_HREF_LENGTH &&
  SAFE_HREF.test(href) &&
  !Array.from(href).some((character) => character.charCodeAt(0) < 32);

const sameStyles = (left: Styles, right: Styles) => JSON.stringify(left) === JSON.stringify(right);

/** Trailing punctuation belongs to the sentence, not to the address: "(veja https://a.b/c)." */
const trimUrl = (url: string) => {
  let open = 0;
  let close = 0;
  for (const character of url) {
    if (character === "(") open += 1;
    else if (character === ")") close += 1;
  }
  let end = url.length;
  while (end > 0) {
    const last = url[end - 1]!;
    // "_" stays: it ends real addresses ("/wiki/Foo_"), unlike prose punctuation.
    if (".,;:!?'\"*".includes(last)) end -= 1;
    // An unbalanced ")" closes the sentence's parenthesis; a balanced one is the URL's own.
    else if (last === ")" && open < close) {
      end -= 1;
      close -= 1;
    } else break;
  }
  return url.slice(0, end);
};

const linkBareUrls = (item: Text): Inline[] => {
  if (item.styles.code || !/\b(?:https?:\/\/|www\.)/i.test(item.text)) return [item];
  const pieces: Inline[] = [];
  let cursor = 0;
  for (const match of item.text.matchAll(BARE_URL)) {
    const url = trimUrl(match[0]);
    const href = url.toLowerCase().startsWith("www.") ? `https://${url}` : url;
    // "www." alone, or an address too long to be one, stays text.
    if (url.length < 8 || !isSafeHref(href)) continue;
    const start = match.index;
    if (start > cursor) pieces.push({ ...item, text: item.text.slice(cursor, start) });
    pieces.push({ type: "link", href, content: [{ ...item, text: url }] });
    cursor = start + url.length;
  }
  if (cursor < item.text.length) pieces.push({ ...item, text: item.text.slice(cursor) });
  return pieces.length ? pieces : [item];
};

const asText = (value: unknown): Text | null => {
  if (!value || typeof value !== "object") return null;
  const candidate = value as { type?: unknown; text?: unknown; styles?: unknown };
  if (candidate.type !== "text" || typeof candidate.text !== "string") return null;
  const styles =
    candidate.styles && typeof candidate.styles === "object" ? (candidate.styles as Styles) : {};
  return { type: "text", text: cleanImportedText(candidate.text), styles: { ...styles } };
};

/** Merges neighbours that read as one: same styles, or the same link with a space between. */
const mergeNeighbours = (items: Inline[]) => {
  const result: Inline[] = [];
  for (const item of items) {
    const previous = result.at(-1);
    if (item.type === "text") {
      if (!item.text) continue;
      if (previous?.type === "text" && sameStyles(previous.styles, item.styles)) {
        previous.text += item.text;
        continue;
      }
      result.push(item);
      continue;
    }
    const content = mergeNeighbours(item.content) as Text[];
    if (!content.length) continue;
    if (previous?.type === "link" && previous.href === item.href) {
      previous.content = mergeNeighbours([...previous.content, ...content]) as Text[];
      continue;
    }
    // link, " ", same link: a link that wrapped across lines in the source.
    const beforePrevious = result.at(-2);
    if (
      previous?.type === "text" &&
      /^\s+$/.test(previous.text) &&
      beforePrevious?.type === "link" &&
      beforePrevious.href === item.href
    ) {
      result.pop();
      beforePrevious.content = mergeNeighbours([
        ...beforePrevious.content,
        { ...previous, styles: { ...beforePrevious.content.at(-1)?.styles } },
        ...content,
      ]) as Text[];
      continue;
    }
    result.push({ type: "link", href: item.href, content });
  }
  return result;
};

/**
 * Inline content as the schema accepts it. `inCode` (a code block) keeps addresses as plain text:
 * a link inside code would change what the code says when copied.
 */
export const normalizeInlineContent = (value: unknown, inCode = false): Inline[] => {
  if (!Array.isArray(value)) return [];
  const items: Inline[] = [];
  for (const candidate of value) {
    const text = asText(candidate);
    if (text) {
      items.push(...(inCode ? [text] : linkBareUrls(text)));
      continue;
    }
    if (!candidate || typeof candidate !== "object") continue;
    const link = candidate as { type?: unknown; href?: unknown; content?: unknown };
    const content = (Array.isArray(link.content) ? link.content : [])
      .map(asText)
      .filter((item): item is Text => item !== null);
    const href = typeof link.href === "string" ? link.href.trim() : "";
    // A link the editor cannot follow keeps its words: losing the text would lose content.
    if (link.type === "link" && isSafeHref(href) && !inCode)
      items.push({ type: "link", href, content });
    else items.push(...content);
  }
  return mergeNeighbours(items);
};
