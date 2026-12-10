import JSZip from "jszip";

import { toScript } from "./markdown-preprocessing.ts";

/**
 * Word files carry more than mammoth reads. Each gap below lost content or structure in real
 * imports, and is closed either in the XML before mammoth sees it or in mammoth's output:
 *
 * - `w:fldSimple` (a field with its result inline, e.g. a HYPERLINK) was dropped with its text;
 * - hidden text (`w:vanish`) was imported as if visible;
 * - equations (`m:oMath`) vanished; they now arrive as linear text ("x² + 1", "(a)/(b)");
 * - custom heading styles ("Titulo Secao") became plain paragraphs: a style is a heading when it
 *   declares an outline level, or when it is bold and kept with the next paragraph (how headings
 *   are made by hand); Title and Subtitle are headings too;
 * - monospace paragraphs are code, quote styles are quotes, underline and highlight are kept.
 */

const XML_ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
};
const escapeXml = (text: string) => text.replace(/[&<>"]/g, (character) => XML_ESCAPES[character]!);
const unescapeXml = (text: string) =>
  text
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_match, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_match, decimal: string) => String.fromCodePoint(Number(decimal)))
    .replace(/&amp;/g, "&");

type XmlNode = { name: string; children: XmlNode[]; text?: string };

/** A tiny reader for an equation's XML: elements and text, which is all linearizing needs. */
const parseXmlFragment = (xml: string): XmlNode => {
  const root: XmlNode = { name: "#root", children: [] };
  const stack = [root];
  for (const token of xml.matchAll(/<(\/?)([\w:]+)[^>]*?(\/?)>|([^<]+)/g)) {
    const [, closing, name, selfClosing, text] = token;
    const current = stack.at(-1)!;
    if (text !== undefined)
      current.children.push({ name: "#text", children: [], text: unescapeXml(text) });
    else if (closing) {
      if (stack.length > 1) stack.pop();
    } else {
      const node: XmlNode = { name: name!, children: [] };
      current.children.push(node);
      if (!selfClosing) stack.push(node);
    }
  }
  return root;
};

const child = (node: XmlNode, name: string) => node.children.find((item) => item.name === name);

/** Reads an equation the way it is said: "x²", "(a+b)/(c)", "√(x)", "∑(i=1)^(n)". */
const linearizeMath = (node: XmlNode): string => {
  const inner = (name: string) => {
    const part = child(node, name);
    return part ? linearizeMath(part) : "";
  };
  const group = (text: string) => (text.length > 1 && !/^\(.*\)$/.test(text) ? `(${text})` : text);
  const base = () => {
    const text = inner("m:e");
    return /^[\p{L}\p{N}]$/u.test(text) || /^\(.*\)$/.test(text) ? text : group(text);
  };
  const raised = (text: string, kind: "sup" | "sub") =>
    toScript(text, kind) ?? `${kind === "sup" ? "^" : "_"}${group(text)}`;
  switch (node.name) {
    case "#text":
      return "";
    case "m:t":
      return node.children.map((item) => item.text ?? "").join("");
    case "m:sSup":
      // A compound base is raised as a whole: ((a+b)/2)², not (a+b)/2².
      return base() + raised(inner("m:sup"), "sup");
    case "m:sSub":
      return base() + raised(inner("m:sub"), "sub");
    case "m:sSubSup":
      return base() + raised(inner("m:sub"), "sub") + raised(inner("m:sup"), "sup");
    case "m:f":
      return `${group(inner("m:num"))}/${group(inner("m:den"))}`;
    case "m:rad": {
      const degree = inner("m:deg");
      return `${degree ? raised(degree, "sup") : ""}√${group(inner("m:e"))}`;
    }
    case "m:nary": {
      const properties = child(node, "m:naryPr");
      // Without a declared operator, Word's n-ary default is the integral.
      const symbol = properties && child(properties, "m:chr") ? linearizeMath(properties) : "∫";
      return `${symbol}${inner("m:sub") ? raised(inner("m:sub"), "sub") : ""}${inner("m:sup") ? raised(inner("m:sup"), "sup") : ""} ${inner("m:e")}`;
    }
    case "m:d": {
      // Declared delimiters (|x|, [a], {b}) are kept; Word's default is parentheses.
      const properties = child(node, "m:dPr");
      const delimiter = (name: string, fallback: string) => {
        const declared = properties && child(properties, name);
        return declared ? linearizeMath(declared) : fallback;
      };
      return `${delimiter("m:begChr", "(")}${node.children
        .filter((item) => item.name === "m:e")
        .map(linearizeMath)
        .join(", ")}${delimiter("m:endChr", ")")}`;
    }
    default:
      return node.children.map(linearizeMath).join("");
  }
};

/**
 * Operator and delimiter characters live in attributes, which the fragment reader does not keep:
 * they become text inside their element. An empty value (no delimiter) stays empty.
 */
const naryOperators = (xml: string) =>
  xml.replace(
    /<m:(chr|begChr|endChr) m:val="([^"]*)"\s*\/>/g,
    (_match, name: string, symbol: string) => `<m:${name}><m:t>${symbol}</m:t></m:${name}>`,
  );

const mathAsRun = (xml: string) => {
  const text = linearizeMath(parseXmlFragment(naryOperators(xml)))
    .replace(/\s+/g, " ")
    .trim();
  return text ? `<w:r><w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r>` : "";
};

/** `w:fldSimple` as the begin/separate/end field mammoth reads (HYPERLINK becomes a link). */
const expandSimpleFields = (xml: string) =>
  xml.replace(
    /<w:fldSimple\b[^>]*?w:instr="([^"]*)"[^>]*?(?:\/>|>([\s\S]*?)<\/w:fldSimple>)/g,
    (_match, instruction: string, content = "") =>
      `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve">${instruction}</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${content}<w:r><w:fldChar w:fldCharType="end"/></w:r>`,
  );

const HIDDEN_RUN =
  /<w:r\b(?:(?!<\/w:r>)[\s\S])*?<w:vanish(?:\s+w:val="(?:true|1|on)")?\s*\/>(?:(?!<\/w:r>)[\s\S])*?<\/w:r>/g;

export const rewriteDocxBody = (xml: string) =>
  expandSimpleFields(xml)
    .replace(HIDDEN_RUN, "")
    .replace(/<m:oMathPara\b[^>]*>([\s\S]*?)<\/m:oMathPara>/g, (_match, inner: string) =>
      inner.replace(/<m:oMath\b[^>]*>[\s\S]*?<\/m:oMath>/g, mathAsRun),
    )
    .replace(/<m:oMath\b[^>]*>[\s\S]*?<\/m:oMath>/g, mathAsRun);

type ParagraphStyle = {
  basedOn?: string;
  bold?: boolean;
  custom: boolean;
  keepNext?: boolean;
  name: string;
  outlineLevel?: number;
  size?: number;
};

const parseParagraphStyles = (stylesXml: string) => {
  const styles = new Map<string, ParagraphStyle>();
  for (const match of stylesXml.matchAll(/<w:style\b([^>]*)>([\s\S]*?)<\/w:style>/g)) {
    const [, attributes, body] = match as unknown as [string, string, string];
    if (!/w:type="paragraph"/.test(attributes)) continue;
    const id = /w:styleId="([^"]+)"/.exec(attributes)?.[1];
    if (!id) continue;
    const value = (pattern: RegExp) => pattern.exec(body)?.[1];
    const flag = (tag: string) => {
      const found = new RegExp(`<w:${tag}(?:\\s+w:val="([^"]*)")?\\s*/>`).exec(body);
      return found ? !["0", "false", "off"].includes(found[1] ?? "true") : undefined;
    };
    const outline = value(/<w:outlineLvl w:val="(\d+)"/);
    const size = value(/<w:sz w:val="(\d+)"/);
    styles.set(id, {
      basedOn: value(/<w:basedOn w:val="([^"]+)"/),
      bold: flag("b"),
      custom: /w:customStyle="(?:1|true)"/.test(attributes),
      keepNext: flag("keepNext"),
      name: unescapeXml(value(/<w:name w:val="([^"]+)"/) ?? id),
      outlineLevel: outline === undefined ? undefined : Number(outline),
      size: size === undefined ? undefined : Number(size),
    });
  }
  const inherited = <K extends keyof ParagraphStyle>(id: string, key: K) => {
    const seen = new Set<string>();
    for (let current = styles.get(id); current && !seen.has(current.name); ) {
      seen.add(current.name);
      if (current[key] !== undefined) return current[key];
      current = current.basedOn ? styles.get(current.basedOn) : undefined;
    }
    return undefined;
  };
  return { styles, inherited };
};

export type DocxStyleRoles = Map<
  string,
  { kind: "heading"; level: number } | { kind: "quote" | "code" }
>;

/** What each paragraph style is, by its definition rather than by Word's built-in names. */
export const docxStyleRoles = (stylesXml: string | undefined): DocxStyleRoles => {
  const roles: DocxStyleRoles = new Map();
  if (!stylesXml) return roles;
  const { styles, inherited } = parseParagraphStyles(stylesXml);
  const handMadeHeadings: Array<{ id: string; size: number }> = [];
  for (const [id, style] of styles) {
    // mammoth already maps "heading 1"…"heading 6" itself.
    if (/^heading [1-6]$/i.test(style.name)) continue;
    if (/^(?:title|t[ií]tulo)$/i.test(style.name)) roles.set(id, { kind: "heading", level: 1 });
    else if (/^(?:subtitle|subt[ií]tulo)$/i.test(style.name))
      roles.set(id, { kind: "heading", level: 2 });
    else if (/quote|cita[cç][aã]o/i.test(style.name)) roles.set(id, { kind: "quote" });
    else if (/code|c[oó]digo|source|preformat|verbatim|listing/i.test(style.name))
      roles.set(id, { kind: "code" });
    else {
      const outline = inherited(id, "outlineLevel");
      if (outline !== undefined && outline < 6)
        roles.set(id, { kind: "heading", level: Math.min(outline + 1, 6) });
      else if (style.custom && inherited(id, "bold") && inherited(id, "keepNext"))
        handMadeHeadings.push({ id, size: inherited(id, "size") ?? 22 });
    }
  }
  // Hand-made heading styles are ranked by size: the largest is level 1.
  const sizes = [...new Set(handMadeHeadings.map(({ size }) => size))].sort((a, b) => b - a);
  for (const { id, size } of handMadeHeadings)
    roles.set(id, { kind: "heading", level: Math.min(sizes.indexOf(size) + 1, 3) });
  return roles;
};

const MONOSPACE_FONT =
  /mono|courier|consolas|menlo|monaco|inconsolata|lucida console|source code|fira code|cascadia/i;

type MammothElement = {
  children?: MammothElement[];
  font?: string | null;
  highlight?: string | null;
  styleId?: string | null;
  styleName?: string | null;
  type: string;
  value?: string;
};

const runsOf = (element: MammothElement): MammothElement[] =>
  (element.children ?? []).flatMap((item) => (item.type === "run" ? [item] : runsOf(item)));

/** Gives paragraphs and runs the style names the style map below turns into HTML. */
export const transformDocxDocument =
  (roles: DocxStyleRoles) =>
  (element: MammothElement): MammothElement => {
    const children = element.children?.map(transformDocxDocument(roles));
    let result = children ? { ...element, children } : element;
    if (result.type === "run" && result.font && MONOSPACE_FONT.test(result.font))
      result = { ...result, styleId: "LazuliCode", styleName: "Lazuli Code" };
    if (result.type !== "paragraph") return result;
    const role = result.styleId ? roles.get(result.styleId) : undefined;
    if (role?.kind === "heading")
      return { ...result, styleId: `Heading${role.level}`, styleName: `heading ${role.level}` };
    if (role?.kind === "quote") return { ...result, styleName: "Lazuli Quote" };
    const runs = runsOf(result);
    const textRuns = runs.filter((run) =>
      (run.children ?? []).some((item) => item.type === "text"),
    );
    if (
      role?.kind === "code" ||
      (textRuns.length > 0 && textRuns.every((run) => run.font && MONOSPACE_FONT.test(run.font)))
    )
      return { ...result, styleName: "Lazuli Code Block" };
    return result;
  };

/** Word's highlight colors, as the editor's background colors. */
const HIGHLIGHT_COLORS: Record<string, string> = {
  yellow: "yellow",
  darkYellow: "orange",
  green: "green",
  darkGreen: "green",
  cyan: "blue",
  darkCyan: "blue",
  blue: "blue",
  darkBlue: "blue",
  magenta: "pink",
  darkMagenta: "purple",
  red: "red",
  darkRed: "red",
  lightGray: "gray",
  darkGray: "gray",
};

export const docxStyleMap = [
  "u => u",
  "strike => s",
  "p[style-name='Lazuli Quote'] => blockquote > p:fresh",
  "p[style-name='Lazuli Code Block'] => pre:separator('\\n')",
  "r[style-name='Lazuli Code'] => code",
  ...Object.entries(HIGHLIGHT_COLORS).map(
    ([word, editor]) => `highlight[color='${word}'] => mark.lazuli-hl-${editor}`,
  ),
  "highlight => mark.lazuli-hl-yellow",
];

/**
 * mammoth's HTML, adjusted to what the editor's HTML reader keeps:
 * - superscripts and subscripts as characters (footnote marks included), the "↑" back links gone;
 * - highlights as the editor's background color;
 * - an image inside a paragraph moved out to its own block (the reader drops inline images);
 * - several paragraphs in one table cell kept apart by a line break instead of run together.
 */
/**
 * A paragraph's content with each image moved out to block level. Formatting open at the image
 * (<strong>, <a>…) is closed before it and reopened after, so the text around keeps its look.
 */
const splitParagraphAtImages = (inner: string) => {
  const open: Array<{ name: string; tag: string }> = [];
  let html = "<p>";
  for (const token of inner.split(/(<[^>]+>)/)) {
    const tag = /^<(\/?)([a-z0-9]+)\b[^>]*?(\/?)>$/i.exec(token);
    if (!tag) html += token;
    else if (tag[2]!.toLowerCase() === "img") {
      const reopen = open.map((item) => item.tag).join("");
      const close = [...open]
        .reverse()
        .map((item) => `</${item.name}>`)
        .join("");
      html += `${close}</p>${token}<p>${reopen}`;
    } else {
      if (tag[1]) {
        const index = open.map((item) => item.name).lastIndexOf(tag[2]!.toLowerCase());
        if (index >= 0) open.splice(index, 1);
      } else if (!tag[3] && tag[2]!.toLowerCase() !== "br")
        open.push({ name: tag[2]!.toLowerCase(), tag: token });
      html += token;
    }
  }
  // Empty paragraphs (only reopened formatting) left at the edges are dropped.
  return `${html}</p>`.replace(/<p>(?:\s|<(?!img|br)[a-z0-9]+\b[^>]*>|<\/[a-z0-9]+>)*<\/p>/gi, "");
};

export const adjustDocxHtml = (html: string) =>
  html
    .replace(/\s*<a href="#(?:footnote|endnote)-ref-[^"]*">↑<\/a>/g, "")
    // Each text piece is raised on its own, so markup inside (a link, a strike) stays around it.
    .replace(/<(sup|sub)>([\s\S]*?)<\/\1>/g, (_match, tag: "sup" | "sub", inner: string) => {
      const pieces = inner.split(/(<[^>]+>)/);
      const texts = pieces.filter((piece, index) => index % 2 === 0 && piece.trim());
      // A footnote mark arrives as "[1]": the brackets are mammoth's, not the document's.
      const scripted = texts.map((piece) =>
        toScript(unescapeXml(piece).replace(/^\[(.*)\]$/, "$1"), tag),
      );
      if (scripted.some((piece) => piece === null)) return inner;
      let next = 0;
      return pieces
        .map((piece, index) =>
          index % 2 === 0 && piece.trim() ? escapeXml(scripted[next++]!) : piece,
        )
        .join("");
    })
    .replace(
      /<mark class="lazuli-hl-(\w+)">([\s\S]*?)<\/mark>/g,
      '<span data-style-type="backgroundColor" data-value="$1">$2</span>',
    )
    .replace(
      /<p>((?:(?!<\/p>)[\s\S])*?<img\b(?:(?!<\/p>)[\s\S])*?)<\/p>/g,
      (_match, inner: string) => splitParagraphAtImages(inner),
    )
    .replace(
      /<(td|th)\b([^>]*)>([\s\S]*?)<\/\1>/g,
      (_match, tag: string, attributes: string, inner: string) =>
        `<${tag}${attributes}>${inner.replace(/<\/p>\s*<p>/g, "<br>")}</${tag}>`,
    );

export const rewriteDocx = async (bytes: Uint8Array) => {
  const zip = await JSZip.loadAsync(bytes);
  const body = zip.file("word/document.xml");
  const stylesXml = await zip.file("word/styles.xml")?.async("string");
  if (body) zip.file("word/document.xml", rewriteDocxBody(await body.async("string")));
  for (const part of ["word/footnotes.xml", "word/endnotes.xml"]) {
    const file = zip.file(part);
    if (file) zip.file(part, rewriteDocxBody(await file.async("string")));
  }
  return {
    buffer: await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" }),
    roles: docxStyleRoles(stylesXml),
  };
};
