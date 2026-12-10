import {
  DOCUMENT_IMPORT_BINARY_MAX_BYTES,
  DOCUMENT_IMPORT_MAX_PDF_PAGES,
  IMAGE_MAX_BYTES,
  getDocumentBlockText,
  type DocumentBlock,
  type DocumentInlineContent,
} from "@lazuli/shared";
import { getDocument, ImageKind, OPS } from "pdfjs-dist/legacy/build/pdf.mjs";
import { createHash } from "node:crypto";
import sharp from "sharp";

import { ImportConversionError } from "./import-errors.ts";
import { toScript } from "./markdown-preprocessing.ts";

/** A font's look, read from its real name ("Inter-SemiBold", "Calibri-Italic", "DejaVuSansMono"). */
type FontStyle = { bold: boolean; italic: boolean; mono: boolean };
/** Where a text item sits in a tagged PDF's structure (headings, list items, paragraphs). */
type StructureRole = {
  block?: string;
  code?: boolean;
  heading?: number;
  label?: boolean;
  listDepth?: number;
  listItem?: string;
};

type PdfRun = {
  color?: string;
  fontName: string;
  fontStyle?: FontStyle;
  height: number;
  href?: string;
  role?: StructureRole;
  script?: "sub" | "sup";
  text: string;
  tracked?: boolean;
  width: number;
  x: number;
  y: number;
};

type PdfLine = {
  height: number;
  runs: PdfRun[];
  x: number;
  y: number;
};

type PdfImage = {
  data?: Uint8Array | Uint8ClampedArray;
  height: number;
  kind?: number;
  width: number;
};

type PdfAsset = { id: string; mimeType: string; bytes: Uint8Array };
type PdfElement = { block: DocumentBlock; y: number };
type PdfStructureNode = {
  children?: PdfStructureNode[];
  id?: string;
  role?: string;
  type?: string;
};
type Matrix = [number, number, number, number, number, number];
type PdfObjectPool = { get: (name: string, callback: (image: PdfImage) => void) => void };
type TextContent = Extract<DocumentInlineContent, { type: "text" }>;
type LinkedText = TextContent & { href?: string };

const PDF_IMAGE_RESOLUTION_TIMEOUT_MS = 3_000;
const PDF_MAX_EXTRACTED_IMAGES = 50;
/** The largest page image decoded, in pixels (20 MP: a 5000×4000 scan). */
const PDF_MAX_IMAGE_PIXELS = 20_000_000;

const multiplyMatrices = (left: Matrix, right: Matrix): Matrix => [
  left[0] * right[0] + left[2] * right[1],
  left[1] * right[0] + left[3] * right[1],
  left[0] * right[2] + left[2] * right[3],
  left[1] * right[2] + left[3] * right[3],
  left[0] * right[4] + left[2] * right[5] + left[4],
  left[1] * right[4] + left[3] * right[5] + left[5],
];

const median = (values: number[]) => {
  const ordered = [...values].sort((left, right) => left - right);
  return ordered[Math.floor(ordered.length / 2)] ?? 12;
};

/**
 * Text as the PDF stores it is not always text as it reads:
 * - tracked (letter-spaced) titles arrive as "U N I V E R S I D A D E", word breaks in separate items;
 * - symbol fonts without a Unicode map arrive as private-use code points, which render as empty boxes.
 */
const TRACKED_WORD = /^(?:\S ){3,}\S$/u;
/** Kerning pairs survive tracking as two letters: "F O R M AT O", "VA L O R". */
const TRACKED_CAPITALS = /^(?:\p{Lu}{1,2} ){2,}\p{Lu}{1,2}$/u;
const SPACED_LETTERS = /^(?:\S )+\S$/u;
const PRIVATE_USE = /[\uE000-\uF8FF]/gu;
/**
 * Bullets drawn with Symbol/Wingdings arrive as private-use code points (Word's "•" is U+F0B7):
 * they are list markers, not noise, so they become the character they show.
 */
const SYMBOL_BULLETS: Record<string, string> = {
  "\uF0B7": "•",
  "\uF0A7": "▪",
  "\uF06E": "■",
  "\uF0A8": "□",
  "\uF076": "❖",
  "\uF0D8": "➢",
  "\uF0E0": "➢",
  "\uF0FC": "✓",
  "\uF02D": "-",
};
const isTracked = (text: string) => {
  if (TRACKED_WORD.test(text)) return true;
  if (!TRACKED_CAPITALS.test(text)) return false;
  const tokens = text.split(" ");
  return (
    tokens.length >= 4 && tokens.filter((token) => token.length === 1).length >= tokens.length * 0.6
  );
};
export const normalizePdfText = (text: string) => {
  const visible = text.replace(PRIVATE_USE, (character) => SYMBOL_BULLETS[character] ?? "");
  return isTracked(visible) ? visible.replaceAll(" ", "") : visible;
};

const BOLD_FONT = /bold|black|heavy|semibold|demibold|extrabold|ultrabold/i;
const ITALIC_FONT = /italic|oblique|-it$|-ital/i;
const MONO_FONT =
  /mono|courier|consolas|menlo|monaco|inconsolata|lucida ?console|source ?code|fira ?code|cascadia|jetbrains/i;
const SYMBOL_FONT = /emoji|symbol|dingbat|wingding/i;
/** Undefined when the name says nothing (anonymous "F1", "T1_0"): the old heuristic applies. */
export const pdfFontStyle = (name: string | undefined): FontStyle | undefined => {
  const family = name?.replace(/^[A-Z]{6}\+/, "") ?? "";
  if (family.length < 4 || /^(?:g_d\d|f\d|t\d|tt\d)/i.test(family)) return undefined;
  if (SYMBOL_FONT.test(family)) return { bold: false, italic: false, mono: false };
  return {
    bold: BOLD_FONT.test(family),
    italic: ITALIC_FONT.test(family),
    mono: MONO_FONT.test(family),
  };
};
/**
 * The editor colors text from a fixed palette by name. A PDF color maps to the nearest one by hue;
 * near-black and grays (most "black" text is #1a2230 or #333) stay uncolored.
 */
export const editorColor = (hex: string | undefined) => {
  const match = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex ?? "");
  if (!match) return undefined;
  const [red, green, blue] = match.slice(1).map((part) => parseInt(part, 16) / 255) as [
    number,
    number,
    number,
  ];
  const max = Math.max(red, green, blue);
  const min = Math.min(red, green, blue);
  const lightness = (max + min) / 2;
  const saturation = max === min ? 0 : (max - min) / (lightness > 0.5 ? 2 - max - min : max + min);
  if (saturation < 0.3 || lightness < 0.18 || lightness > 0.9) return undefined;
  const hue =
    max === red
      ? (((green - blue) / (max - min)) * 60 + 360) % 360
      : max === green
        ? ((blue - red) / (max - min)) * 60 + 120
        : ((red - green) / (max - min)) * 60 + 240;
  if (hue < 15 || hue >= 345) return "red";
  if (hue < 45) return lightness < 0.35 ? "brown" : "orange";
  if (hue < 70) return "yellow";
  if (hue < 170) return "green";
  if (hue < 255) return "blue";
  if (hue < 290) return "purple";
  return "pink";
};

const isBoldRun = (run: PdfRun, normalFont: string) =>
  run.fontStyle ? run.fontStyle.bold : run.fontName !== normalFont;
/** On a tracked line, short words ("D O") are tracked too, even below the single-item threshold. */
const untrackLine = (line: PdfLine) => {
  if (!line.runs.some((run) => run.tracked)) return;
  for (const run of line.runs)
    if (SPACED_LETTERS.test(run.text)) run.text = run.text.replaceAll(" ", "");
};

const lineEnd = (line: PdfLine) => Math.max(...line.runs.map((run) => run.x + run.width), line.x);

/** Inserts positioned elements (tables, images) into text that is already in reading order. */
export const placeByPosition = (text: PdfElement[], placed: PdfElement[]) => {
  const result = [...text];
  for (const element of [...placed].sort((left, right) => right.y - left.y)) {
    const index = result.findIndex((candidate) => candidate.y < element.y);
    result.splice(index < 0 ? result.length : index, 0, element);
  }
  return result;
};

/**
 * Two-column pages read column by column. The gutter is where at least two rows hold two wide
 * lines side by side (narrow pairs are form fields or table-like rows, which keep their order).
 * Between lines that cross the gutter (titles, full-width figures captions), the left column is
 * read first, then the right.
 */
export const orderColumns = (lines: PdfLine[]) => {
  if (lines.length < 4) return lines;
  const left = Math.min(...lines.map((line) => line.x));
  const extent = Math.max(...lines.map(lineEnd)) - left;
  const wide = (line: PdfLine) => lineEnd(line) - line.x >= extent * 0.2;
  const sameRow = (a: PdfLine, b: PdfLine) =>
    Math.abs(a.y - b.y) <= Math.max(1.5, Math.max(a.height, b.height) * 0.12);
  const gutters: number[] = [];
  for (const line of lines) {
    if (!wide(line)) continue;
    const partner = lines.find(
      (other) =>
        other !== line && wide(other) && sameRow(line, other) && other.x > lineEnd(line) + 6,
    );
    if (partner) gutters.push(partner.x);
  }
  if (!gutters.length) return lines;
  const gutter = median(gutters);
  // One aligned row is enough when wide lines keep to both sides of the gutter elsewhere too (a
  // sustained column); a lone pair of form fields is not.
  if (gutters.length < 2) {
    const leftSide = lines.filter((line) => wide(line) && lineEnd(line) <= gutter - 1).length;
    const rightSide = lines.filter((line) => wide(line) && line.x >= gutter - 1).length;
    if (leftSide < 3 || rightSide < 3) return lines;
  }
  const ordered: PdfLine[] = [];
  let band: PdfLine[] = [];
  const flush = () => {
    ordered.push(
      ...band.filter((line) => line.x < gutter - 1),
      ...band.filter((line) => line.x >= gutter - 1),
    );
    band = [];
  };
  for (const line of lines) {
    const crosses = line.x < gutter - 1 && lineEnd(line) > gutter + 1;
    if (crosses) {
      flush();
      ordered.push(line);
    } else band.push(line);
  }
  flush();
  return ordered;
};

/**
 * Superscripts and subscripts are set smaller and off the baseline, so they first land on lines of
 * their own ("x" then "2"). A short small line sitting just above or below a larger line's
 * baseline, next to it, joins that line as a raised or lowered run.
 */
const attachScripts = (lines: PdfLine[]) => {
  const absorbed = new Set<PdfLine>();
  // Smallest first: a script joins its base before the base (a lone "x") could join anything.
  for (const line of [...lines].sort((left, right) => left.height - right.height)) {
    const text = line.runs
      .map((run) => run.text)
      .join("")
      .trim();
    // A script is a mark ("2", "n+1", "(a)"), not a word: "Pista" under an emoji is a caption.
    const short = text.length <= 3 || (text.length <= 6 && toScript(text, "sup") !== null);
    const host = short
      ? lines.find((candidate) => {
          if (candidate === line || absorbed.has(candidate)) return false;
          if (line.height >= candidate.height * 0.85) return false;
          const rise = line.y - candidate.y;
          const nearby =
            line.x >= candidate.x - candidate.height &&
            line.x <= lineEnd(candidate) + candidate.height;
          return (
            nearby &&
            ((rise >= candidate.height * 0.2 && rise <= candidate.height * 0.65) ||
              (-rise >= candidate.height * 0.05 && -rise <= candidate.height * 0.4))
          );
        })
      : undefined;
    if (!host) continue;
    absorbed.add(line);
    for (const run of line.runs)
      host.runs.push({ ...run, script: line.y > host.y ? "sup" : "sub", y: host.y });
  }
  return lines.filter((line) => !absorbed.has(line));
};

const groupTextLines = (items: unknown[]): PdfLine[] => {
  const lines: PdfLine[] = [];
  for (const candidate of items) {
    if (!candidate || typeof candidate !== "object" || !("str" in candidate)) continue;
    const item = candidate as {
      fontName: string;
      fontStyle?: FontStyle;
      height: number;
      href?: string;
      role?: StructureRole;
      str: string;
      textColor?: string;
      transform: number[];
      width: number;
    };
    const text = normalizePdfText(item.str);
    if (!text) continue;
    const run: PdfRun = {
      tracked: isTracked(item.str.replace(PRIVATE_USE, "")),
      color: item.textColor,
      fontName: item.fontName,
      // Without an italic face, renderers slant the regular one: the text matrix carries the skew.
      fontStyle:
        Math.abs(item.transform[2] ?? 0) > 0.05 * Math.abs(item.transform[3] ?? 1) &&
        Math.abs(item.transform[1] ?? 0) < 0.01
          ? {
              bold: item.fontStyle?.bold ?? false,
              mono: item.fontStyle?.mono ?? false,
              italic: true,
            }
          : item.fontStyle,
      height: Math.abs(item.height || item.transform[3] || 0),
      href: item.href,
      role: item.role,
      text,
      width: item.width,
      x: item.transform[4] ?? 0,
      y: item.transform[5] ?? 0,
    };
    // Same baseline is not enough: a run far to the right of the line's end belongs to another
    // column (two-column layouts would otherwise read across both columns at once).
    // In a tagged PDF, text from two different paragraphs is never one line (side-by-side columns
    // can sit closer than the gap allowed between words).
    let line = lines.find(
      (current) =>
        Math.abs(current.y - run.y) <= Math.max(1.5, run.height * 0.12) &&
        run.x - lineEnd(current) <= Math.max(24, run.height * 4) &&
        !(
          run.role?.block &&
          run.x - lineEnd(current) > run.height * 1.2 &&
          current.runs.some((other) => other.role?.block && other.role.block !== run.role!.block)
        ),
    );
    if (!line) {
      line = { height: run.height, runs: [], x: run.x, y: run.y };
      lines.push(line);
    }
    line.runs.push(run);
    line.height = Math.max(line.height, run.height);
    line.x = Math.min(line.x, run.x);
  }
  const joined = attachScripts(lines);
  for (const line of joined) {
    line.runs.sort((left, right) => left.x - right.x);
    untrackLine(line);
  }
  return orderColumns(joined.sort((left, right) => right.y - left.y || left.x - right.x));
};

const lineText = (line: PdfLine) =>
  line.runs
    .map((run) => run.text)
    .join("")
    .replace(/\s+/g, " ")
    .trim();

/** Consecutive runs under the same link become one link node; everything else stays text. */
const groupLinks = (parts: LinkedText[]): DocumentInlineContent[] => {
  const content: DocumentInlineContent[] = [];
  for (const { href, ...text } of parts) {
    const previous = content.at(-1);
    if (!href) content.push(text);
    else if (previous?.type === "link" && previous.href === href) previous.content.push(text);
    else content.push({ type: "link", href, content: [text] });
  }
  return content;
};

const lineContent = (
  line: PdfLine,
  normalFont: string,
  { code = false } = {},
): DocumentInlineContent[] => {
  const content: LinkedText[] = [];
  let previousEnd: number | null = null;
  for (const run of line.runs) {
    // A tagged list's marker ("•", "1.") is the list item itself, not its text.
    if (run.role?.label) continue;
    let text = run.text.replace(/\s+/g, " ");
    if (run.script) text = toScript(text, run.script) ?? text;
    if (content.at(-1)?.text.endsWith(" ")) text = text.trimStart();
    if (!text) continue;
    if (
      previousEnd !== null &&
      run.x - previousEnd > Math.max(1.5, line.height * 0.15) &&
      !run.script &&
      !text.startsWith(" ") &&
      !content.at(-1)?.text.endsWith(" ")
    )
      text = ` ${text}`;
    const styles: TextContent["styles"] = {};
    if (isBoldRun(run, normalFont)) styles.bold = true;
    if (run.fontStyle?.italic) styles.italic = true;
    if (run.fontStyle?.mono && !code && text.trim()) styles.code = true;
    const color = editorColor(run.color);
    if (color) styles.textColor = color;
    // The gap before a link is not part of it: the underline starts at the first letter.
    if (run.href && text.startsWith(" ")) {
      const previous = content.at(-1);
      if (previous && !previous.href) previous.text += " ";
      else content.push({ type: "text", text: " ", styles: {} });
      text = text.slice(1);
    }
    const previous = content.at(-1);
    if (
      previous &&
      previous.href === run.href &&
      JSON.stringify(previous.styles) === JSON.stringify(styles)
    )
      previous.text += text;
    else content.push({ type: "text", text, styles, ...(run.href ? { href: run.href } : {}) });
    previousEnd = run.x + run.width;
  }
  if (content[0]) content[0].text = content[0].text.trimStart();
  if (content.at(-1)) content.at(-1)!.text = content.at(-1)!.text.trimEnd();
  return groupLinks(content.filter((item) => item.text.length > 0));
};

const contentIds = (node: PdfStructureNode): string[] => [
  ...(node.type === "content" && node.id ? [node.id] : []),
  ...(node.children?.flatMap(contentIds) ?? []),
];

const nodesWithRole = (node: PdfStructureNode, role: string): PdfStructureNode[] => [
  ...(node.role === role ? [node] : []),
  ...(node.children?.flatMap((child) => nodesWithRole(child, role)) ?? []),
];

const markedTextItems = (items: unknown[]) => {
  const byId = new Map<string, unknown[]>();
  const stack: string[] = [];
  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    if ("type" in item && item.type === "beginMarkedContentProps") {
      const id = "id" in item && typeof item.id === "string" ? item.id : "";
      stack.push(id);
      continue;
    }
    if ("type" in item && item.type === "endMarkedContent") {
      stack.pop();
      continue;
    }
    if (!("str" in item)) continue;
    for (const id of stack) {
      if (!id) continue;
      const grouped = byId.get(id) ?? [];
      grouped.push(item);
      byId.set(id, grouped);
    }
  }
  return byId;
};

const inlineContentForItems = (items: unknown[], forceBold = false) => {
  const lines = groupTextLines(items).filter((line) => lineText(line));
  if (!lines.length) return [];
  const fontUsage = new Map<string, number>();
  for (const line of lines)
    for (const run of line.runs)
      fontUsage.set(run.fontName, (fontUsage.get(run.fontName) ?? 0) + run.text.length);
  const normalFont =
    [...fontUsage].sort((left, right) => right[1] - left[1])[0]?.[0] ?? lines[0]!.runs[0]!.fontName;
  const bold = (text: TextContent): TextContent => ({
    ...text,
    styles: { ...text.styles, bold: true },
  });
  const content: DocumentInlineContent[] = [];
  for (const line of lines) {
    if (content.length) content.push({ type: "text", text: "\n", styles: {} });
    for (const item of lineContent(line, normalFont)) {
      if (!forceBold) content.push(item);
      else if (item.type === "link") content.push({ ...item, content: item.content.map(bold) });
      else content.push(bold(item));
    }
  }
  return content;
};

export const extractStructuredPdfTables = (
  items: unknown[],
  structure: PdfStructureNode | null,
): { elements: PdfElement[]; remainingItems: unknown[] } => {
  if (!structure) return { elements: [], remainingItems: items };
  const groupedItems = markedTextItems(items);
  const usedIds = new Set<string>();
  const elements: PdfElement[] = [];

  for (const table of nodesWithRole(structure, "Table")) {
    const tableIds = new Set<string>();
    const rows = nodesWithRole(table, "TR").map((row) => {
      const cells = (row.children ?? []).filter((child) => ["TH", "TD"].includes(child.role ?? ""));
      return cells.map((cell) => {
        const ids = contentIds(cell);
        ids.forEach((id) => tableIds.add(id));
        const cellItems = ids.flatMap((id) => groupedItems.get(id) ?? []);
        return {
          content: inlineContentForItems(cellItems, cell.role === "TH"),
          items: cellItems,
          type: cell.role,
        };
      });
    });
    const columnCount = Math.max(0, ...rows.map((row) => row.length));
    if (rows.length === 0 || columnCount < 2) continue;
    tableIds.forEach((id) => usedIds.add(id));
    const headerRows = rows.filter(
      (row) => row.length > 0 && row.every((cell) => cell.type === "TH"),
    );
    const y = Math.max(
      0,
      ...rows.flatMap((row) =>
        row.flatMap((cell) =>
          cell.items.flatMap((item) =>
            item && typeof item === "object" && "transform" in item
              ? [Number((item as { transform: number[] }).transform[5] ?? 0)]
              : [],
          ),
        ),
      ),
    );
    elements.push({
      y,
      block: {
        id: crypto.randomUUID(),
        type: "table",
        props: {},
        content: {
          type: "tableContent",
          columnWidths: Array.from({ length: columnCount }, () => null),
          ...(headerRows.length ? { headerRows: headerRows.length } : {}),
          rows: rows.map((row) => ({
            cells: Array.from({ length: columnCount }, (_, index) => ({
              type: "tableCell" as const,
              props: {},
              content: row[index]?.content ?? [],
            })),
          })),
        },
        children: [],
      },
    });
  }

  const remainingItems: unknown[] = [];
  const stack: string[] = [];
  for (const item of items) {
    if (item && typeof item === "object" && "type" in item) {
      if (item.type === "beginMarkedContentProps") {
        stack.push("id" in item && typeof item.id === "string" ? item.id : "");
        continue;
      }
      if (item.type === "endMarkedContent") {
        stack.pop();
        continue;
      }
    }
    if (!stack.some((id) => usedIds.has(id))) remainingItems.push(item);
  }
  return { elements, remainingItems };
};

const stripListMarker = (content: DocumentInlineContent[], pattern: RegExp) => {
  for (const item of content) {
    if (item.type !== "text" || !item.text) continue;
    item.text = item.text.replace(pattern, "");
    break;
  }
  return content.filter((item) => item.type !== "text" || item.text.length > 0);
};

/** The last text of a block, to decide how the next line joins it. */
const lastText = (content: DocumentInlineContent[]) => {
  const last = content.at(-1);
  if (!last) return "";
  return last.type === "text" ? last.text : (last.content.at(-1)?.text ?? "");
};

const appendLine = (block: DocumentBlock, line: PdfLine, normalFont: string) => {
  const next = lineContent(line, normalFont);
  if (!next.length) return;
  const content = Array.isArray(block.content) ? block.content : [];
  // "pala-" + "vra": a word split at the line end joins without a space (the hyphen stays: it may
  // be part of the word, as in "guarda-chuva").
  const first = next[0];
  const firstText = first?.type === "text" ? first.text : (first?.content[0]?.text ?? "");
  const hyphenated = /\p{L}-$/u.test(lastText(content)) && /^\p{Ll}/u.test(firstText);
  // The joining space takes the style around it, so a bold title over two lines stays one run.
  const last = content.at(-1);
  const around = last?.type === "text" && first?.type === "text" ? last.styles : {};
  const shared = Object.fromEntries(
    Object.entries(around).filter(
      ([key, value]) => first?.type === "text" && first.styles[key] === value,
    ),
  );
  if (content.length && !hyphenated) content.push({ type: "text", text: " ", styles: shared });
  content.push(...next);
  block.content = content;
};

/** List markers at the start of an untagged line. ASCII ones need a space after them. */
const BULLET = /^(?:[●•▪◦○■□➢►▸‣⁃∙❖✓✔]\s*|[-–*]\s+)/u;
const NUMBERED = /^\d{1,3}[.)]\s+/;
/** "a) ...", "b. ...", "iv) ...": always a new line of its own, never the continuation of another. */
const LETTERED = /^(?:[a-z]|[ivxlc]{1,6})[.)]\s+/i;
const SENTENCE_END = /[.!?:;)"”»]$/;

const blockText = (block: DocumentBlock) =>
  Array.isArray(block.content)
    ? block.content
        .map((item) =>
          item.type === "text" ? item.text : item.content.map((part) => part.text).join(""),
        )
        .join("")
    : "";

/** Lines entirely in a monospace font are code; their indentation is kept in spaces. */
const codeLineText = (line: PdfLine, left: number) => {
  const widths = line.runs
    .filter((run) => run.text.trim())
    .map((run) => run.width / Math.max(1, Array.from(run.text).length));
  const character = median(widths) || line.height * 0.6;
  let text = " ".repeat(Math.max(0, Math.round((line.x - left) / character)));
  let previousEnd: number | null = null;
  for (const run of line.runs) {
    if (previousEnd !== null && run.x - previousEnd > character * 0.5 && !text.endsWith(" "))
      text += " ".repeat(Math.max(1, Math.round((run.x - previousEnd) / character)));
    text += run.text;
    previousEnd = run.x + run.width;
  }
  return text.trimEnd();
};

/**
 * Color is kept where it marks a few words in uncolored text (a term in red). A heading or a whole
 * paragraph in one color is the PDF's design (brand blue titles, gray captions): it is dropped,
 * since it would only fight the editor's own look.
 */
const keepEmphasisColors = (block: DocumentBlock) => {
  for (const child of block.children ?? []) keepEmphasisColors(child);
  if (!Array.isArray(block.content)) return;
  // A link's own color (blue, underlined) is how links look, not emphasis.
  for (const item of block.content)
    if (item.type === "link") for (const text of item.content) delete text.styles.textColor;
  const texts = block.content.flatMap((item) => (item.type === "text" ? [item] : item.content));
  // Only the block's own text counts as uncolored: a link has had its color removed above.
  const plain = block.content.some(
    (item) => item.type === "text" && item.text.trim() && !item.styles.textColor,
  );
  if (block.type !== "heading" && plain) return;
  for (const item of texts) delete item.styles.textColor;
};

export const convertPdfTextLines = (
  items: unknown[],
  { dropLine }: { dropLine?: (text: string, y: number) => boolean } = {},
): PdfElement[] => {
  // A tagged heading is content even in a page's top band ("Capítulo 2" on each chapter's page).
  const lines = groupTextLines(items).filter(
    (line) =>
      lineText(line) &&
      (line.runs.some((run) => run.role?.heading) || !dropLine?.(lineText(line), line.y)),
  );
  if (!lines.length) return [];
  const bodyHeight = median(lines.map((line) => line.height).filter((height) => height > 0));
  const fontUsage = new Map<string, number>();
  for (const line of lines)
    for (const run of line.runs)
      if (run.height <= bodyHeight * 1.3)
        fontUsage.set(run.fontName, (fontUsage.get(run.fontName) ?? 0) + run.text.length);
  const normalFont =
    [...fontUsage].sort((left, right) => right[1] - left[1])[0]?.[0] ?? lines[0]!.runs[0]!.fontName;
  // The usual distance between lines of body text: paragraphs set at 1.5 spacing continue past
  // the fixed threshold that suits single spacing.
  const bodyGaps = lines
    .slice(1)
    .map((line, index) => ({ gap: lines[index]!.y - line.y, height: line.height }))
    .filter(({ gap, height }) => gap > 0 && Math.abs(height - bodyHeight) <= bodyHeight * 0.15)
    .map(({ gap }) => gap);
  const linePitch = bodyGaps.length >= 3 ? median(bodyGaps) : bodyHeight * 1.2;
  const continuesWithin = Math.max(bodyHeight * 1.65, Math.min(linePitch * 1.2, bodyHeight * 2.6));

  const elements: PdfElement[] = [];
  /** Open list items by depth (tagged) or indentation (untagged), for nesting. */
  const listStack: Array<{ block: DocumentBlock; depth: number }> = [];
  const code = new Map<DocumentBlock, PdfLine[]>();
  let previousLine: PdfLine | undefined;
  let previousRole: StructureRole | undefined;
  let current: DocumentBlock | undefined;

  const place = (block: DocumentBlock, line: PdfLine, depth?: number) => {
    if (block.type === "bulletListItem" || block.type === "numberedListItem") {
      const level = depth ?? line.x;
      while (listStack.length && listStack.at(-1)!.depth >= level - (depth === undefined ? 6 : 0))
        listStack.pop();
      const parent = listStack.at(-1)?.block;
      listStack.push({ block, depth: level });
      if (parent && listStack.length <= 3) {
        parent.children = [...(parent.children ?? []), block];
        current = block;
        return;
      }
    } else listStack.length = 0;
    elements.push({ block, y: line.y });
    current = block;
  };

  for (const line of lines) {
    const text = lineText(line);
    const role = line.runs.find((run) => run.role && !run.role.label)?.role ?? line.runs[0]?.role;
    const label = line.runs
      .filter((run) => run.role?.label)
      .map((run) => run.text)
      .join("")
      .trim();
    // Going back up the page (the top of the next column) starts a new context, like a page top.
    const rawGap = previousLine ? previousLine.y - line.y : Number.POSITIVE_INFINITY;
    const gap = rawGap > 0 ? rawGap : Number.POSITIVE_INFINITY;
    const sameBlock = role?.block !== undefined && role.block === previousRole?.block;
    // A tagged heading or list item stays one, even when set in a monospace font.
    const isCode =
      role?.code ||
      (!role?.heading &&
        !role?.listItem &&
        line.runs.filter((run) => run.text.trim()).every((run) => run.fontStyle?.mono));

    if (isCode) {
      const open = current && code.has(current) && gap <= line.height * 2.4;
      if (open) code.get(current!)!.push(line);
      else {
        const block: DocumentBlock = {
          id: crypto.randomUUID(),
          type: "codeBlock",
          props: {},
          content: [],
          children: [],
        };
        code.set(block, [line]);
        place(block, line);
      }
      previousLine = line;
      previousRole = role;
      continue;
    }

    // Tagged PDFs say what each line is; their tags win over every guess below.
    if (role?.listItem) {
      if (sameBlock && current) appendLine(current, line, normalFont);
      else
        place(
          {
            id: crypto.randomUUID(),
            type: /\d/.test(label) ? "numberedListItem" : "bulletListItem",
            props: {},
            // "a.", "iv)" have no place in the editor's numbering: the item keeps them as text.
            content: LETTERED.test(`${label} `)
              ? [{ type: "text", text: `${label} `, styles: {} }, ...lineContent(line, normalFont)]
              : stripListMarker(lineContent(line, normalFont), BULLET),
            children: [],
          },
          line,
          role.listDepth ?? 1,
        );
      previousLine = line;
      previousRole = role;
      continue;
    }
    if (role?.heading || role?.block) {
      // Some exporters (PowerPoint) tag every line "P": a much larger size still reads as a title.
      const ratio = line.height / bodyHeight;
      const level = role.heading ?? (ratio >= 2 ? 1 : ratio >= 1.5 ? 2 : ratio >= 1.35 ? 3 : 0);
      if (sameBlock && current) appendLine(current, line, normalFont);
      else
        place(
          {
            id: crypto.randomUUID(),
            type: level ? "heading" : "paragraph",
            props: level ? { level } : {},
            content: lineContent(line, normalFont),
            children: [],
          },
          line,
        );
      previousLine = line;
      previousRole = role;
      continue;
    }

    const headingRatio = line.height / bodyHeight;
    const bullet = BULLET.test(text);
    const numbered = NUMBERED.test(text) && headingRatio < 1.3;
    const lettered = LETTERED.test(text);
    const allBold = line.runs
      .filter((run) => run.text.trim())
      .every((run) => isBoldRun(run, normalFont));
    // A bold line reads as a heading only when it is short and does not close like a sentence or
    // a list entry (";", "." or ","); list markers always win over boldness.
    const standaloneBold =
      allBold && !bullet && text.length <= 80 && !/[.;,]$/.test(text) && gap > bodyHeight * 1.65;
    if (headingRatio >= 1.35 || standaloneBold) {
      const level = headingRatio >= 2 ? 1 : headingRatio >= 1.5 ? 2 : 3;
      // A title that wraps continues on the next line: same size, no paragraph gap between.
      if (
        current?.type === "heading" &&
        current.props?.level === level &&
        previousLine &&
        Math.abs(previousLine.height - line.height) <= line.height * 0.1 &&
        gap <= line.height * 1.7
      )
        appendLine(current, line, normalFont);
      else
        place(
          {
            id: crypto.randomUUID(),
            type: "heading",
            props: { level },
            content: lineContent(line, normalFont),
            children: [],
          },
          line,
        );
    } else if (bullet || numbered) {
      place(
        {
          id: crypto.randomUUID(),
          type: bullet ? "bulletListItem" : "numberedListItem",
          props: {},
          content: stripListMarker(lineContent(line, normalFont), bullet ? BULLET : NUMBERED),
          children: [],
        },
        line,
      );
    } else {
      const continuesPrevious =
        previousLine &&
        !lettered &&
        gap <= continuesWithin &&
        current &&
        ["paragraph", "bulletListItem", "numberedListItem"].includes(current.type) &&
        // A paragraph that ended a sentence closes when the next line starts further in (an indent).
        !(
          current.type === "paragraph" &&
          SENTENCE_END.test(blockText(current)) &&
          line.x > previousLine.x + bodyHeight
        );
      if (continuesPrevious) appendLine(current!, line, normalFont);
      else
        place(
          {
            id: crypto.randomUUID(),
            type: "paragraph",
            props: {},
            content: lineContent(line, normalFont),
            children: [],
          },
          line,
        );
    }
    previousLine = line;
    previousRole = role;
  }
  for (const [block, codeLines] of code) {
    const left = Math.min(...codeLines.map((line) => line.x));
    const text = codeLines.map((line) => codeLineText(line, left)).join("\n");
    // One short line without code punctuation is a label in a monospace font (a diagram box,
    // a term): inline code in a paragraph, not a code block of its own.
    if (codeLines.length === 1 && text.trim().length <= 30 && !/[{}();=<>[\]]/.test(text)) {
      block.type = "paragraph";
      block.props = {};
      block.content = [{ type: "text", text: text.trim(), styles: { code: true } }];
    } else block.content = [{ type: "text", text, styles: {} }];
  }
  for (const { block } of elements) keepEmphasisColors(block);
  return elements;
};

/**
 * Some PDFs (diagram tools, slide exports) draw shadows and soft edges as a separate grayscale
 * layer meant to be a transparency mask. Without that mask applied it reads as a black box with a
 * blurred white shape, and it carries no content: the shapes and text are vectors and text.
 * Pattern: every pixel gray, the four corners black, the center white.
 */
export const isSoftMaskLayer = (image: PdfImage) => {
  if (!image.data || image.width < 8 || image.height < 8) return false;
  const channels =
    image.kind === ImageKind.RGBA_32BPP ? 4 : image.kind === ImageKind.RGB_24BPP ? 3 : 0;
  if (!channels) return false;
  const data = image.data;
  const luminance = (x: number, y: number) => {
    const offset = (y * image.width + x) * channels;
    return (data[offset]! + data[offset + 1]! + data[offset + 2]!) / 3;
  };
  const corners = [
    luminance(0, 0),
    luminance(image.width - 1, 0),
    luminance(0, image.height - 1),
    luminance(image.width - 1, image.height - 1),
  ];
  if (corners.some((value) => value > 16)) return false;
  if (luminance(image.width >> 1, image.height >> 1) < 240) return false;
  const pixels = image.width * image.height;
  const step = Math.max(1, Math.floor(pixels / 4_000));
  for (let index = 0; index < pixels; index += step) {
    const offset = index * channels;
    const [red, green, blue] = [data[offset]!, data[offset + 1]!, data[offset + 2]!];
    if (Math.abs(red - green) > 6 || Math.abs(green - blue) > 6) return false;
  }
  return true;
};

/**
 * A PDF image as a file the editor can show. Photos are usually JPEG inside the PDF: kept as JPEG
 * they stay small, while a PNG of the same photo is several times larger and a document full of
 * them hit the import's size limit (images were then dropped). Flat images (diagrams, text) keep
 * PNG when it is not much larger, so they stay sharp; transparency always keeps PNG.
 */
const encodePdfImage = async (
  image: PdfImage,
): Promise<{ bytes: Uint8Array; mimeType: string } | null> => {
  if (!image.data || image.width <= 0 || image.height <= 0) return null;
  if (![ImageKind.RGB_24BPP, ImageKind.RGBA_32BPP].includes(image.kind ?? -1)) return null;
  const pixelCount = image.width * image.height;
  if (pixelCount > PDF_MAX_IMAGE_PIXELS) return null;
  const channels = image.kind === ImageKind.RGBA_32BPP ? 4 : 3;
  if (image.data.length < pixelCount * channels) return null;
  const raw = sharp(Buffer.from(image.data.buffer, image.data.byteOffset, pixelCount * channels), {
    raw: { channels, height: image.height, width: image.width },
  });
  const png = await raw.clone().png({ compressionLevel: 9 }).toBuffer();
  if (channels === 4) return { bytes: new Uint8Array(png), mimeType: "image/png" };
  const jpeg = await raw.clone().jpeg({ mozjpeg: true, quality: 85 }).toBuffer();
  return png.byteLength <= jpeg.byteLength * 1.25
    ? { bytes: new Uint8Array(png), mimeType: "image/png" }
    : { bytes: new Uint8Array(jpeg), mimeType: "image/jpeg" };
};

const imageTop = (matrix: Matrix) =>
  Math.max(
    matrix[5],
    matrix[1] + matrix[5],
    matrix[3] + matrix[5],
    matrix[1] + matrix[3] + matrix[5],
  );

export const resolvePdfImageObject = (
  page: { commonObjs: PdfObjectPool; objs: PdfObjectPool },
  name: string,
) =>
  new Promise<PdfImage | null>((resolve) => {
    let settled = false;
    const finish = (image: PdfImage | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      resolve(image);
    };
    const timeout = setTimeout(() => finish(null), PDF_IMAGE_RESOLUTION_TIMEOUT_MS);
    try {
      const pool = name.startsWith("g_") ? page.commonObjs : page.objs;
      pool.get(name, finish);
    } catch {
      finish(null);
    }
  });

const extractPageVisuals = async (
  page: {
    getOperatorList: () => Promise<{ argsArray: unknown[][]; fnArray: number[] }>;
    commonObjs: PdfObjectPool;
    objs: PdfObjectPool;
  },
  imageLimit: number,
) => {
  const operators = await page.getOperatorList();
  const elements: Array<{ name: string; y: number }> = [];
  const textColors: string[] = [];
  let operatorText = "";
  let fillColor = "#000000";
  const stack: Matrix[] = [];
  let matrix: Matrix = [1, 0, 0, 1, 0, 0];
  for (let index = 0; index < operators.fnArray.length; index += 1) {
    const operation = operators.fnArray[index];
    const args = operators.argsArray[index];
    if (operation === OPS.save) stack.push([...matrix]);
    else if (operation === OPS.restore) matrix = stack.pop() ?? [1, 0, 0, 1, 0, 0];
    else if (operation === OPS.transform && args?.length === 6)
      matrix = multiplyMatrices(matrix, args.map(Number) as Matrix);
    else if (operation === OPS.setFillRGBColor && typeof args?.[0] === "string")
      fillColor = args[0];
    else if (operation === OPS.showText && Array.isArray(args?.[0])) {
      const text = (args[0] as Array<number | { unicode?: string }>)
        .map((glyph) => (typeof glyph === "number" ? "" : (glyph.unicode ?? "")))
        .join("");
      operatorText += text;
      textColors.push(...Array.from(text, () => fillColor));
    } else if (operation === OPS.paintImageXObject && typeof args?.[0] === "string")
      elements.push({ name: args[0], y: imageTop(matrix) });
  }
  const limitedElements = elements.slice(0, imageLimit);
  const imageByName = new Map<string, Promise<PdfImage | null>>();
  for (const { name } of limitedElements) {
    if (imageByName.has(name)) continue;
    imageByName.set(name, resolvePdfImageObject(page, name));
  }
  const images = await Promise.all(
    limitedElements.map(async ({ name, y }) => ({
      image: await imageByName.get(name)!,
      global: name.startsWith("g_"),
      name,
      y,
    })),
  );
  return {
    images,
    operatorText,
    skippedImages: Math.max(0, elements.length - limitedElements.length),
    textColors,
  };
};

const applyTextColors = (items: unknown[], operatorText: string, colors: string[]) => {
  const extractedText = items
    .map((item) => (item && typeof item === "object" && "str" in item ? String(item.str) : ""))
    .join("");
  if (colors.length !== Array.from(operatorText).length) return items;
  // Extracted text adds spaces the content stream draws as gaps: compare without whitespace.
  const visible = (text: string) => Array.from(text).filter((character) => character.trim());
  const operatorColors = Array.from(operatorText).flatMap((character, index) =>
    character.trim() ? [colors[index]!] : [],
  );
  if (extractedText !== operatorText) {
    if (visible(extractedText).join("") !== visible(operatorText).join("")) return items;
    let offset = 0;
    return items.map((item) => {
      if (!item || typeof item !== "object" || !("str" in item)) return item;
      const length = visible(String(item.str)).length;
      const itemColors = operatorColors.slice(offset, offset + length);
      offset += length;
      const usage = new Map<string, number>();
      for (const color of itemColors) usage.set(color, (usage.get(color) ?? 0) + 1);
      const textColor = [...usage].sort((left, right) => right[1] - left[1])[0]?.[0];
      return textColor ? { ...item, textColor } : item;
    });
  }
  let offset = 0;
  return items.map((item) => {
    if (!item || typeof item !== "object" || !("str" in item)) return item;
    const text = String(item.str);
    const length = Array.from(text).length;
    const itemColors = colors.slice(offset, offset + length);
    offset += length;
    const usage = new Map<string, number>();
    for (const color of itemColors) usage.set(color, (usage.get(color) ?? 0) + 1);
    const textColor = [...usage].sort((left, right) => right[1] - left[1])[0]?.[0];
    return textColor ? { ...item, textColor } : item;
  });
};

/**
 * What a tagged PDF says about each text item: heading level, list item (and its marker), code,
 * or the paragraph it belongs to. Exporters that tag (Word, Google Docs, browsers) know the
 * structure; guessing it from font sizes is the fallback for PDFs without tags.
 */
export const applyStructureRoles = (items: unknown[], structure: PdfStructureNode | null) => {
  if (!structure) return items;
  const roles = new Map<string, StructureRole>();
  let blocks = 0;
  const walk = (node: PdfStructureNode, context: StructureRole) => {
    let next = context;
    const role = node.role ?? "";
    const heading = /^H([1-6])$/.exec(role);
    if (heading) next = { ...next, block: `b${(blocks += 1)}`, heading: Number(heading[1]) };
    else if (role === "L") next = { ...next, listDepth: (next.listDepth ?? 0) + 1 };
    else if (role === "LI") next = { ...next, block: `b${(blocks += 1)}`, listItem: `b${blocks}` };
    else if (role === "Lbl") next = { ...next, label: true };
    else if (role === "Code") next = { ...next, code: true };
    // A paragraph inside a list item continues that item; elsewhere it is a block of its own.
    else if (role === "P" && !next.listItem) next = { ...next, block: `b${(blocks += 1)}` };
    if (node.type === "content" && node.id) roles.set(node.id, next);
    for (const child of node.children ?? []) walk(child, next);
  };
  walk(structure, {});
  if (!roles.size) return items;
  const stack: string[] = [];
  return items.map((item) => {
    if (!item || typeof item !== "object") return item;
    if ("type" in item && item.type === "beginMarkedContentProps") {
      stack.push("id" in item && typeof item.id === "string" ? item.id : "");
      return item;
    }
    if ("type" in item && item.type === "endMarkedContent") {
      stack.pop();
      return item;
    }
    if (!("str" in item)) return item;
    for (let index = stack.length - 1; index >= 0; index -= 1) {
      const role = roles.get(stack[index]!);
      if (role) return { ...item, role };
    }
    return item;
  });
};

/** Attaches each item's font look, once the page's fonts are loaded (after its operator list). */
const applyFontStyles = (items: unknown[], fontName: (name: string) => string | undefined) => {
  const styles = new Map<string, FontStyle | undefined>();
  return items.map((item) => {
    if (!item || typeof item !== "object" || !("fontName" in item)) return item;
    const name = String(item.fontName);
    if (!styles.has(name)) styles.set(name, pdfFontStyle(fontName(name)));
    const fontStyle = styles.get(name);
    return fontStyle ? { ...item, fontStyle } : item;
  });
};

const EDGE_ZONE = 0.08;
const PAGE_NUMBER = /^(?:p[áa]g(?:ina)?\.?\s*|page\s*)?#(?:\s*(?:\/|de|of)\s*#)?$/i;
/** Numbers that change from page to page in a running line: page counts, dates, times. */
const VARYING_NUMBERS =
  /\b(?:p[áa]g(?:ina)?|page|p\.)\s*\d+|\d+\s*(?:\/|de|of)\s*\d+|\d{1,2}[:/.]\d{1,2}(?:[:/.]\d{2,4})?/i;
/**
 * The line as it repeats across pages. Numbers are ignored only where they are page numbers or
 * dates; elsewhere they are what tells lines apart ("Capítulo 1" and "Capítulo 2").
 */
const edgeSignature = (text: string) => {
  const lower = text.toLowerCase().replace(/\s+/g, " ").trim();
  return /^\d+$/.test(lower) || VARYING_NUMBERS.test(lower) ? lower.replace(/\d+/g, "#") : lower;
};

/**
 * Running headers and footers (a title, the date and URL a browser prints, "pág. 2/3") repeat on
 * every page and interrupt the text each time. A line in the top or bottom band that repeats on
 * several pages (numbers ignored), or that is only a page number, is left out.
 */
export const findRepeatedEdges = (
  pages: Array<{ height: number; lines: Array<{ text: string; y: number }> }>,
) => {
  const counts = new Map<string, number>();
  for (const page of pages) {
    const seen = new Set<string>();
    for (const line of page.lines)
      if (line.y >= page.height * (1 - EDGE_ZONE) || line.y <= page.height * EDGE_ZONE)
        seen.add(edgeSignature(line.text));
    for (const signature of seen) counts.set(signature, (counts.get(signature) ?? 0) + 1);
  }
  const needed = Math.max(2, Math.ceil(pages.length * 0.4));
  const repeated = new Set([...counts].filter(([, count]) => count >= needed).map(([key]) => key));
  return (text: string, y: number, height: number) => {
    if (y < height * (1 - EDGE_ZONE) && y > height * EDGE_ZONE) return false;
    const signature = edgeSignature(text);
    return PAGE_NUMBER.test(signature) || (pages.length > 1 && repeated.has(signature));
  };
};

type PdfLinkArea = { href: string; rect: [number, number, number, number] };

/** Only links the editor accepts: web and e-mail. Jumps inside the PDF have nowhere to go. */
const linkAreas = (annotations: unknown[]): PdfLinkArea[] =>
  annotations.flatMap((annotation) => {
    if (!annotation || typeof annotation !== "object") return [];
    const { rect, subtype, url } = annotation as {
      rect?: number[];
      subtype?: string;
      url?: unknown;
    };
    if (subtype !== "Link" || typeof url !== "string" || rect?.length !== 4) return [];
    if (
      url.length > 2_048 ||
      !/^(?:https?:\/\/|mailto:)/i.test(url) ||
      Array.from(url).some((character) => character.charCodeAt(0) < 32)
    )
      return [];
    const [x1, y1, x2, y2] = rect.map(Number) as [number, number, number, number];
    return [
      {
        href: url,
        rect: [Math.min(x1, x2), Math.min(y1, y2), Math.max(x1, x2), Math.max(y1, y2)],
      },
    ];
  });

/**
 * Text under a link's clickable area becomes that link. An item the area covers only in part
 * ("Repositório: https://…" drawn as one piece) is split where the area starts and ends, using the
 * item's width shared evenly among its characters.
 */
export const applyPdfLinks = (items: unknown[], links: PdfLinkArea[]) => {
  if (!links.length) return items;
  return items.flatMap((item) => {
    if (!item || typeof item !== "object" || !("str" in item) || !("transform" in item))
      return [item];
    const { height, str, transform, width } = item as {
      height?: number;
      str: string;
      transform: number[];
      width?: number;
    };
    const left = transform[4] ?? 0;
    const itemWidth = width ?? 0;
    const middle = (transform[5] ?? 0) + Math.abs(height ?? 0) / 2;
    const link = links.find(
      ({ rect }) =>
        middle >= rect[1] && middle <= rect[3] && rect[0] < left + itemWidth && rect[2] > left,
    );
    if (!link) return [item];
    const characters = Array.from(str);
    const step = characters.length ? itemWidth / characters.length : 0;
    const start = step ? Math.max(0, Math.round((link.rect[0] - left) / step)) : 0;
    const end = step
      ? Math.min(characters.length, Math.round((link.rect[2] - left) / step))
      : characters.length;
    if (end <= start) return [item];
    if (start === 0 && end === characters.length) return [{ ...item, href: link.href }];
    const piece = (from: number, to: number, href?: string) => ({
      ...item,
      str: characters.slice(from, to).join(""),
      width: (to - from) * step,
      transform: [...transform.slice(0, 4), left + from * step, ...transform.slice(5)],
      ...(href ? { href } : {}),
    });
    return [
      ...(start > 0 ? [piece(0, start)] : []),
      piece(start, end, link.href),
      ...(end < characters.length ? [piece(end, characters.length)] : []),
    ];
  });
};

export const convertPdfDocument = async (
  bytes: Uint8Array,
  onProgress: (current: number, total: number) => Promise<void>,
) => {
  const loadingTask = getDocument({
    data: bytes,
    disableFontFace: true,
    // pdf.js decodes images into buffers outside the worker's heap limit: a page image declaring
    // huge dimensions is refused before decoding instead of after (same cap as below).
    maxImageSize: PDF_MAX_IMAGE_PIXELS,
    useSystemFonts: false,
  });
  // A password-protected or damaged file fails the same way every time: not worth a retry.
  const pdf = await loadingTask.promise.catch(async (error: unknown) => {
    // Teardown first; its own failure must not replace the reason the file was refused.
    await loadingTask.destroy().catch(() => undefined);
    const name = error instanceof Error ? error.name : "";
    throw new ImportConversionError(
      name === "PasswordException" ? "PDF_ENCRYPTED" : "INVALID_PDF",
      "",
      false,
      { cause: error },
    );
  });
  if (pdf.numPages > DOCUMENT_IMPORT_MAX_PDF_PAGES)
    throw new ImportConversionError("PDF_PAGE_LIMIT_EXCEEDED");
  const blocks: DocumentBlock[] = [];
  const assets: PdfAsset[] = [];
  const warnings: string[] = [];
  let assetBytes = 0;
  let skippedImages = 0;
  let observedImages = 0;
  const importedImages = new Map<string, string | null>();
  const assetByDigest = new Map<string, string>();
  /** Where each image appears: a logo or slide background repeats in one place on most pages. */
  const imagePlacements = new Map<string, Array<{ page: number; y: number }>>();
  /** Each page's blocks, joined into one document once decoration is known. */
  const pages: DocumentBlock[][] = [];
  let lastPageKept = -1;
  try {
    // First pass, text only: which header and footer lines repeat across pages.
    const pageTexts: Array<{
      bottom: number;
      height: number;
      items: unknown[];
      structure: PdfStructureNode | null;
    }> = [];
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
      const page = await pdf.getPage(pageNumber);
      const content = await page.getTextContent({ includeMarkedContent: true });
      const structure = (await page.getStructTree()) as PdfStructureNode | null;
      const [, bottom = 0, , top = 0] = page.view;
      // Roles now, so the lines counted here are cut exactly like the lines removed later.
      pageTexts.push({
        bottom,
        height: top - bottom,
        items: applyStructureRoles(content.items, structure),
        structure,
      });
      page.cleanup();
    }
    const isRepeatedEdge = findRepeatedEdges(
      pageTexts.map(({ bottom, height, items }) => ({
        height,
        lines: groupTextLines(items)
          .filter((line) => !line.runs.some((run) => run.role?.heading))
          .map((line) => ({ text: lineText(line), y: line.y - bottom })),
      })),
    );
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
      const page = await pdf.getPage(pageNumber);
      const pageText = pageTexts[pageNumber - 1]!;
      const structure = pageText.structure;
      const visuals = await extractPageVisuals(
        page as never,
        Math.max(0, PDF_MAX_EXTRACTED_IMAGES - observedImages),
      );
      observedImages += visuals.images.length;
      skippedImages += visuals.skippedImages;
      const fonts = page.commonObjs as unknown as {
        get: (name: string) => { name?: string } | undefined;
        has: (name: string) => boolean;
      };
      const styledItems = applyFontStyles(pageText.items, (name) => {
        try {
          return fonts.has(name) ? fonts.get(name)?.name : undefined;
        } catch {
          return undefined;
        }
      });
      const coloredItems = applyPdfLinks(
        applyTextColors(styledItems, visuals.operatorText, visuals.textColors),
        linkAreas(await page.getAnnotations().catch(() => [])),
      );
      const structured = extractStructuredPdfTables(coloredItems, structure);
      // Text keeps its reading order (columns included); tables and images are placed into it by height.
      const textElements = convertPdfTextLines(structured.remainingItems, {
        dropLine: (text, y) => isRepeatedEdge(text, y - pageText.bottom, pageText.height),
      });
      const elements: PdfElement[] = [...structured.elements];
      for (const { global, image, name, y } of visuals.images) {
        const imageKey = global ? `global:${name}` : `page:${pageNumber}:${name}`;
        let id = importedImages.get(imageKey);
        if (id === undefined) {
          // Decorative mask layers are dropped silently: they are not content the user lost.
          if (image && isSoftMaskLayer(image)) {
            importedImages.set(imageKey, null);
            continue;
          }
          const encoded = image ? await encodePdfImage(image).catch(() => null) : null;
          if (!encoded || encoded.bytes.byteLength > IMAGE_MAX_BYTES) {
            importedImages.set(imageKey, null);
            skippedImages += 1;
            continue;
          }
          // The same picture under another name (each slide re-embeds the template) is one asset,
          // and reusing it costs nothing from the import's byte budget.
          const digest = createHash("sha256").update(encoded.bytes).digest("hex");
          id = assetByDigest.get(digest);
          if (!id) {
            if (assetBytes + encoded.bytes.byteLength > DOCUMENT_IMPORT_BINARY_MAX_BYTES) {
              importedImages.set(imageKey, null);
              skippedImages += 1;
              continue;
            }
            id = crypto.randomUUID();
            assetByDigest.set(digest, id);
            assetBytes += encoded.bytes.byteLength;
            assets.push({ id, mimeType: encoded.mimeType, bytes: encoded.bytes });
          }
          importedImages.set(imageKey, id);
        }
        if (!id) continue;
        const placements = imagePlacements.get(id) ?? [];
        placements.push({ page: pageNumber, y });
        imagePlacements.set(id, placements);
        elements.push({
          y,
          block: {
            id: crypto.randomUUID(),
            type: "image",
            props: { url: `/api/assets/${id}/content`, name: "Imagem importada do PDF" },
            children: [],
          },
        });
      }
      pages.push(placeByPosition(textElements, elements).map(({ block }) => block));
      await onProgress(pageNumber, pdf.numPages);
      page.cleanup();
    }
  } finally {
    await loadingTask.destroy();
  }
  // Template images (a logo, a slide background) sit in the same place on most pages: decoration.
  // The same picture in different places (a diagram shown again) is content.
  const decorative = new Set(
    [...imagePlacements]
      .filter(([, placements]) => {
        const onPages = new Set(placements.map(({ page }) => page)).size;
        const heights = placements.map(({ y }) => y);
        return (
          onPages >= 3 &&
          onPages >= pdf.numPages * 0.4 &&
          Math.max(...heights) - Math.min(...heights) <= 5
        );
      })
      .map(([id]) => id),
  );
  const assetOf = (block: DocumentBlock) =>
    /\/api\/assets\/([^/]+)\/content/.exec(String(block.props?.url))?.[1] ?? "";
  for (const [index, page] of pages.entries()) {
    const kept = page.filter((block) => block.type !== "image" || !decorative.has(assetOf(block)));
    // A page with nothing left (blank, or only decoration) separates nothing and joins nothing.
    if (!kept.length) continue;
    const previous = blocks.at(-1);
    const first = kept[0]!;
    // A paragraph cut by the page break ("...a memória" / "física é...") continues as one.
    if (
      // Only across one page break: a blank page in between ends the paragraph.
      index > 0 &&
      lastPageKept === index - 1 &&
      previous?.type === "paragraph" &&
      first.type === "paragraph" &&
      // An address at the break is a line of its own, not a sentence that goes on.
      Array.isArray(previous.content) &&
      previous.content.at(-1)?.type !== "link" &&
      Array.isArray(previous.content) &&
      Array.isArray(first.content) &&
      !SENTENCE_END.test(blockText(previous).trim()) &&
      /^\p{Ll}/u.test(blockText(first).trim())
    ) {
      previous.content.push({ type: "text", text: " ", styles: {} }, ...first.content);
      kept.shift();
    } else if (blocks.length)
      blocks.push({ id: crypto.randomUUID(), type: "divider", props: {}, children: [] });
    blocks.push(...kept);
    lastPageKept = index;
  }
  const referenced = new Set(blocks.filter((block) => block.type === "image").map(assetOf));
  assets.splice(0, assets.length, ...assets.filter((asset) => referenced.has(asset.id)));
  if (skippedImages)
    warnings.push(
      `${skippedImages} imagem${skippedImages > 1 ? "s" : ""} do PDF não puderam ser importadas.`,
    );
  const pending = [...blocks];
  let hasText = false;
  while (pending.length && !hasText) {
    const block = pending.pop()!;
    if (block.type !== "image" && getDocumentBlockText(block).trim()) hasText = true;
    if (block.children) pending.push(...block.children);
  }
  if (!hasText) throw new ImportConversionError("PDF_WITHOUT_TEXT");
  return { blocks, assets, warnings };
};
