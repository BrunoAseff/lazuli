import { ServerBlockNoteEditor } from "@blocknote/server-util";
import {
  DOCUMENT_IMPORT_BINARY_MAX_BYTES,
  DOCUMENT_MAX_BLOCKS,
  DOCUMENT_MAX_CONTENT_BYTES,
  DOCUMENT_MAX_DEPTH,
  IMAGE_MAX_BYTES,
  documentContentSchema,
  type DocumentBlock,
} from "@lazuli/shared";
import { fileTypeFromBuffer } from "file-type";
import mammoth from "mammoth";
import sanitizeHtml from "sanitize-html";
import yauzl from "yauzl";

import {
  adjustDocxHtml,
  docxStyleMap,
  rewriteDocx,
  transformDocxDocument,
} from "./docx-preprocessing.ts";
import { cleanImportedText, normalizeInlineContent } from "./import-content-normalization.ts";
import { ESCAPED_PIPE, preprocessMarkdown } from "./markdown-preprocessing.ts";
import { ImportConversionError } from "./import-errors.ts";
import { convertPdfDocument } from "./pdf-document-converter.ts";

export { ImportConversionError };

const editor = ServerBlockNoteEditor.create();
const DOCX_MAX_ENTRIES = 1_000;
const DOCX_MAX_ENTRY_BYTES = 25 * 1024 * 1024;
const DOCX_MAX_UNCOMPRESSED_BYTES = 100 * 1024 * 1024;
const DOCX_MAX_COMPRESSION_RATIO = 200;

/**
 * Reads every entry of the DOCX for real before mammoth sees it. The sizes in a zip's directory are
 * whatever its author wrote: a small declared size can hide gigabytes of deflate (a zip bomb), and
 * mammoth would inflate all of it into memory outside the worker's heap limit. Each entry is
 * streamed here and counted, so the archive is refused as soon as any entry yields more than it
 * declared or than the caps; afterwards mammoth's own inflate is bounded by those same sizes.
 */
export const validateDocxArchive = (bytes: Uint8Array) =>
  new Promise<void>((resolve, reject) => {
    yauzl.fromBuffer(
      Buffer.from(bytes),
      { lazyEntries: true, validateEntrySizes: true },
      (openError, archive) => {
        if (openError || !archive) {
          reject(new ImportConversionError("INVALID_DOCX_ARCHIVE", ""));
          return;
        }
        let settled = false;
        let entries = 0;
        let uncompressedBytes = 0;
        let documentEntryFound = false;
        const fail = (code = "UNSAFE_DOCX_ARCHIVE") => {
          if (settled) return;
          settled = true;
          archive.close();
          reject(new ImportConversionError(code, ""));
        };
        archive.on("entry", (entry) => {
          if (settled) return;
          entries += 1;
          uncompressedBytes += entry.uncompressedSize;
          if (entry.fileName === "word/document.xml") documentEntryFound = true;
          const ratio = entry.uncompressedSize / Math.max(1, entry.compressedSize);
          if (
            entries > DOCX_MAX_ENTRIES ||
            entry.uncompressedSize > DOCX_MAX_ENTRY_BYTES ||
            uncompressedBytes > DOCX_MAX_UNCOMPRESSED_BYTES ||
            ratio > DOCX_MAX_COMPRESSION_RATIO ||
            (entry.generalPurposeBitFlag & 0x1) !== 0
          ) {
            fail();
            return;
          }
          if (entry.fileName.endsWith("/")) {
            archive.readEntry();
            return;
          }
          archive.openReadStream(entry, (streamError, stream) => {
            if (streamError || !stream) {
              fail("INVALID_DOCX_ARCHIVE");
              return;
            }
            let read = 0;
            stream.on("data", (chunk: Buffer) => {
              read += chunk.length;
              if (read > entry.uncompressedSize || read > DOCX_MAX_ENTRY_BYTES) {
                stream.destroy();
                fail();
              }
            });
            // yauzl's validateEntrySizes raises here when the data ends short of or past the size.
            stream.once("error", () => fail());
            stream.once("end", () => {
              if (!settled) archive.readEntry();
            });
          });
        });
        archive.once("end", () => {
          if (settled) return;
          settled = true;
          archive.close();
          if (!documentEntryFound) reject(new ImportConversionError("INVALID_DOCX_ARCHIVE", ""));
          else resolve();
        });
        archive.once("error", () => fail("INVALID_DOCX_ARCHIVE"));
        archive.readEntry();
      },
    );
  });

const EDITOR_BLOCK_TYPES = new Set([
  "paragraph",
  "heading",
  "bulletListItem",
  "numberedListItem",
  "checkListItem",
  "quote",
  "codeBlock",
  "divider",
  "table",
  "toggleListItem",
  "image",
]);

/** Text and links of a block (or of each table cell) in the shape the schema accepts. */
const normalizeBlockContent = (block: Record<string, unknown>) => {
  const content = block.content;
  if (Array.isArray(content))
    return { ...block, content: normalizeInlineContent(content, block.type === "codeBlock") };
  if (!content || typeof content !== "object" || !("rows" in content)) return block;
  const table = content as { rows?: unknown };
  if (!Array.isArray(table.rows)) return block;
  return {
    ...block,
    content: {
      ...content,
      rows: table.rows.map((row: unknown) => {
        if (!row || typeof row !== "object" || !Array.isArray((row as { cells?: unknown }).cells))
          return row;
        return {
          ...row,
          cells: (row as { cells: unknown[] }).cells.map((cell) =>
            Array.isArray(cell)
              ? normalizeInlineContent(cell)
              : cell && typeof cell === "object" && "content" in cell
                ? { ...cell, content: normalizeInlineContent(cell.content) }
                : cell,
          ),
        };
      }),
    },
  };
};

/**
 * Nesting deeper than the editor allows (a list indented 40 levels) is flattened at the deepest
 * level instead of failing the whole import: every item keeps its text and order.
 */
const flattenDeepNesting = (blocks: unknown[], depth = 1): unknown[] =>
  blocks.flatMap((candidate) => {
    if (!candidate || typeof candidate !== "object") return [candidate];
    const block = candidate as Record<string, unknown>;
    if (!Array.isArray(block.children) || !block.children.length) return [block];
    const children = flattenDeepNesting(block.children, depth + 1);
    return depth >= DOCUMENT_MAX_DEPTH - 1
      ? [{ ...block, children: [] }, ...children]
      : [{ ...block, children }];
  });

const sanitizeImportedBlocks = (input: unknown, warnings: string[]): unknown => {
  if (!Array.isArray(input)) return input;
  const value = flattenDeepNesting(input);
  const result: unknown[] = [];
  const pending: Array<{ source: unknown[]; target: unknown[]; depth: number }> = [
    { source: value, target: result, depth: 1 },
  ];
  let blockCount = 0;
  while (pending.length) {
    const current = pending.pop()!;
    blockCount += current.source.length;
    // More blocks than the editor holds: the document is too large, not malformed.
    if (blockCount > DOCUMENT_MAX_BLOCKS)
      throw new ImportConversionError("CONVERTED_DOCUMENT_TOO_LARGE", "");
    for (const candidate of current.source) {
      if (!candidate || typeof candidate !== "object") {
        current.target.push(candidate);
        continue;
      }
      let block = candidate as Record<string, unknown>;
      // A block the editor has no place for keeps its text as a paragraph (or is dropped if empty).
      if (typeof block.type !== "string" || !EDITOR_BLOCK_TYPES.has(block.type)) {
        if (!Array.isArray(block.content) || !block.content.length) {
          warnings.push("Alguns elementos sem equivalente no editor foram removidos.");
          continue;
        }
        block = { ...block, type: "paragraph", props: {} };
      }
      block = normalizeBlockContent(block);
      if (block.type === "image") {
        const props = block.props;
        const url =
          props && typeof props === "object" && "url" in props
            ? (props as Record<string, unknown>).url
            : undefined;
        if (typeof url !== "string" || !/^\/api\/assets\/[0-9a-f-]{36}\/content$/i.test(url)) {
          warnings.push("Uma imagem externa não pôde ser importada e foi removida.");
          continue;
        }
      }
      if (Array.isArray(block.children)) {
        const children: unknown[] = [];
        current.target.push({ ...block, children });
        pending.push({ source: block.children, target: children, depth: current.depth + 1 });
      } else {
        current.target.push({ ...block });
      }
    }
  }
  return result;
};

const validateBlocks = (value: unknown, warnings: string[]): DocumentBlock[] => {
  const sanitizedValue = sanitizeImportedBlocks(value, warnings);
  const sanitized =
    Array.isArray(sanitizedValue) && sanitizedValue.length ? sanitizedValue : [paragraph("")];
  const json = JSON.stringify(sanitized);
  if (Buffer.byteLength(json) > DOCUMENT_MAX_CONTENT_BYTES)
    throw new ImportConversionError("CONVERTED_DOCUMENT_TOO_LARGE", "");
  const parsed = documentContentSchema.safeParse(sanitized);
  if (!parsed.success)
    throw new ImportConversionError("UNSUPPORTED_DOCUMENT_STRUCTURE", "", false, {
      cause: parsed.error,
    });
  return parsed.data;
};

const paragraph = (text: string): DocumentBlock => ({
  id: crypto.randomUUID(),
  type: "paragraph",
  props: {},
  content: text ? [{ type: "text", text, styles: {} }] : [],
  children: [],
});

const decode = (encoding: string, bytes: Uint8Array) =>
  new TextDecoder(encoding, { fatal: true }).decode(bytes);

/**
 * Windows-1252 differs from Latin-1 only in 0x80–0x9F (curly quotes, dashes, €, …). Decoded here
 * from the table: some Node versions' TextDecoder treat the label as Latin-1 and turn those bytes
 * into invisible control characters. Unassigned bytes keep their Latin-1 code point, as WHATWG does.
 */
const WINDOWS_1252_HIGH = [
  0x20ac, 0x81, 0x201a, 0x192, 0x201e, 0x2026, 0x2020, 0x2021, 0x2c6, 0x2030, 0x160, 0x2039, 0x152,
  0x8d, 0x17d, 0x8f, 0x90, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014, 0x2dc, 0x2122,
  0x161, 0x203a, 0x153, 0x9d, 0x17e, 0x178,
];
const decodeWindows1252 = (bytes: Uint8Array) => {
  let text = "";
  for (let start = 0; start < bytes.length; start += 8_192) {
    const chunk = Array.from(bytes.subarray(start, start + 8_192), (byte) =>
      byte >= 0x80 && byte <= 0x9f ? WINDOWS_1252_HIGH[byte - 0x80]! : byte,
    );
    text += String.fromCharCode(...chunk);
  }
  return text;
};

/**
 * Text files as people actually save them: UTF-8 (with or without BOM), UTF-16 from Windows
 * Notepad (always with a BOM), and Windows-1252/Latin-1 from older editors, which is how "ação"
 * arrives from many Brazilian machines. Anything with NUL bytes or full of control characters is
 * not text, whatever its extension says.
 */
export const decodeImportedText = (bytes: Uint8Array) => {
  let text: string;
  try {
    if (bytes[0] === 0xff && bytes[1] === 0xfe) text = decode("utf-16le", bytes);
    else if (bytes[0] === 0xfe && bytes[1] === 0xff) text = decode("utf-16be", bytes);
    else {
      try {
        text = decode("utf-8", bytes);
      } catch {
        text = decodeWindows1252(bytes);
      }
    }
  } catch (error) {
    throw new ImportConversionError(
      "INVALID_TEXT_ENCODING",
      "O arquivo não contém texto válido.",
      false,
      { cause: error },
    );
  }
  let controls = 0;
  for (const character of text) {
    const code = character.charCodeAt(0);
    if (code === 0) controls = Number.POSITIVE_INFINITY;
    // Tab, line breaks, form feed and ESC (colored terminal logs) are normal in text files.
    else if (code < 32 && ![9, 10, 11, 12, 13, 27].includes(code)) controls += 1;
  }
  if (controls > Math.max(8, text.length * 0.05))
    throw new ImportConversionError("INVALID_TEXT_ENCODING", "O arquivo não contém texto válido.");
  return text;
};

/**
 * After BlockNote's Markdown parser: escaped table pipes come back, and a soft line break keeps
 * the break without the indentation the parser leaves after it ("linha\n segunda").
 */
const tidyMarkdownText = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(tidyMarkdownText);
  if (!value || typeof value !== "object") return value;
  const record = value as Record<string, unknown>;
  if (record.type === "codeBlock") return record;
  const result: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(record))
    result[key] =
      key === "text" && typeof child === "string"
        ? child.replaceAll(ESCAPED_PIPE, "|").replace(/ *\n[ \t]+/g, "\n")
        : tidyMarkdownText(child);
  return result;
};

const LIST_LINE = /^(\s*)(?:([-*+•–])|(\d{1,3})[.)])\s+(.*)$/u;

/**
 * Plain text is taken as written: no Markdown, so "__init__", "2 * 3 * 4", "# comentário" and
 * "<tag>" stay as typed. Blank lines separate paragraphs, line breaks inside one are kept, and
 * lines starting with a list marker ("-", "*", "•", "1.", "1)") become list items, nested by
 * indentation.
 */
export const plainTextToBlocks = (text: string): DocumentBlock[] => {
  const blocks: DocumentBlock[] = [];
  const listStack: Array<{ block: DocumentBlock; indent: number }> = [];
  let paragraphLines: string[] = [];
  let last: DocumentBlock | null = null;
  const flushParagraph = () => {
    if (!paragraphLines.length) return;
    blocks.push(paragraph(paragraphLines.join("\n")));
    paragraphLines = [];
  };
  const appendLine = (block: DocumentBlock, line: string) => {
    const content = block.content as Array<{ type: "text"; text: string; styles: object }>;
    const tail = content.at(-1);
    if (tail) tail.text += `\n${line}`;
    else content.push({ type: "text", text: line, styles: {} });
  };
  for (const rawLine of text.split("\n")) {
    const line = rawLine.trimEnd();
    if (!line.trim()) {
      flushParagraph();
      listStack.length = 0;
      last = null;
      continue;
    }
    const list = LIST_LINE.exec(line);
    if (list) {
      flushParagraph();
      const indent = list[1]!.replace(/\t/g, "    ").length;
      const item: DocumentBlock = {
        id: crypto.randomUUID(),
        type: list[2] ? "bulletListItem" : "numberedListItem",
        props: {},
        content: [{ type: "text", text: list[4]!, styles: {} }],
        children: [],
      };
      while (listStack.length && listStack.at(-1)!.indent >= indent) listStack.pop();
      const parent = listStack.at(-1)?.block;
      // Always under its real parent: flattenDeepNesting caps the depth for every format.
      if (parent) parent.children!.push(item);
      else blocks.push(item);
      listStack.push({ block: item, indent });
      last = item;
      continue;
    }
    // A line right under a list item continues that item; anywhere else it belongs to a paragraph.
    if (last && !paragraphLines.length && /^\s/.test(line)) appendLine(last, line.trim());
    else {
      listStack.length = 0;
      last = null;
      paragraphLines.push(line);
    }
  }
  flushParagraph();
  return blocks;
};

type ConversionProgress = (current: number, total: number) => Promise<void>;

export const convertDocument = async (
  mimeType: string,
  bytes: Uint8Array,
  onProgress: ConversionProgress,
) => {
  const warnings: string[] = [];
  if (mimeType === "text/markdown" || mimeType === "text/plain") {
    const text = cleanImportedText(decodeImportedText(bytes));
    await onProgress(1, 1);
    let blocks: unknown;
    if (mimeType === "text/plain") blocks = plainTextToBlocks(text);
    else {
      const prepared = preprocessMarkdown(text);
      warnings.push(...prepared.warnings);
      blocks = tidyMarkdownText(await editor.tryParseMarkdownToBlocks(prepared.markdown));
    }
    return {
      blocks: validateBlocks(blocks, warnings),
      warnings: [...new Set(warnings)],
      assets: [],
    };
  }

  if (mimeType === "application/vnd.openxmlformats-officedocument.wordprocessingml.document") {
    await onProgress(0, 1);
    await validateDocxArchive(bytes);
    const docx = await rewriteDocx(bytes);
    const assets: Array<{ id: string; mimeType: string; bytes: Uint8Array }> = [];
    let embeddedImageBytes = 0;
    const result = await mammoth.convertToHtml(
      { buffer: docx.buffer },
      {
        externalFileAccess: false,
        styleMap: docxStyleMap,
        transformDocument: transformDocxDocument(docx.roles),
        ignoreEmptyParagraphs: false,
        convertImage: mammoth.images.imgElement(async (image) => {
          const buffer = await image.read();
          const id = crypto.randomUUID();
          const detected = await fileTypeFromBuffer(buffer);
          if (
            buffer.byteLength > IMAGE_MAX_BYTES ||
            embeddedImageBytes + buffer.byteLength > DOCUMENT_IMPORT_BINARY_MAX_BYTES ||
            !detected ||
            !["image/jpeg", "image/png", "image/gif", "image/webp"].includes(detected.mime)
          ) {
            warnings.push("Uma imagem incorporada não pôde ser importada e foi removida.");
            return { src: "" };
          }
          embeddedImageBytes += buffer.byteLength;
          assets.push({ id, mimeType: detected.mime, bytes: new Uint8Array(buffer) });
          return { src: `/api/assets/${id}/content` };
        }),
      },
    );
    // Unknown styles fall back to plain paragraphs and lose nothing; an ignored element does.
    if (result.messages.some((message) => /unrecognised element/i.test(message.message)))
      warnings.push("Alguns elementos do DOCX foram simplificados durante a conversão.");
    const html = sanitizeHtml(adjustDocxHtml(result.value), {
      allowedTags: [
        "p",
        "br",
        "strong",
        "b",
        "em",
        "i",
        "u",
        "s",
        "h1",
        "h2",
        "h3",
        "h4",
        "h5",
        "h6",
        "ul",
        "ol",
        "li",
        "blockquote",
        "pre",
        "code",
        "a",
        "span",
        "img",
        "table",
        "thead",
        "tbody",
        "tfoot",
        "tr",
        "th",
        "td",
      ],
      allowedAttributes: {
        a: ["href"],
        img: ["src", "alt"],
        span: ["data-style-type", "data-value"],
        th: ["colspan", "rowspan"],
        td: ["colspan", "rowspan"],
      },
      allowedSchemes: ["http", "https", "mailto"],
      allowedClasses: {},
      exclusiveFilter: ({ attribs, tag }) => tag === "img" && !attribs.src,
      // Only the editor's background colors pass as span styles.
      transformTags: {
        span: (tagName, attribs) =>
          attribs["data-style-type"] === "backgroundColor" &&
          /^(?:gray|brown|red|orange|yellow|green|blue|purple|pink)$/.test(
            attribs["data-value"] ?? "",
          )
            ? { tagName, attribs }
            : { tagName, attribs: {} },
      },
    });
    await onProgress(1, 1);
    const blocks = await editor.tryParseHTMLToBlocks(html);
    return { blocks: validateBlocks(blocks, warnings), warnings: [...new Set(warnings)], assets };
  }

  if (mimeType === "application/pdf") {
    const result = await convertPdfDocument(bytes, onProgress);
    return {
      ...result,
      blocks: validateBlocks(result.blocks, result.warnings),
      warnings: [...new Set(result.warnings)],
    };
  }

  throw new ImportConversionError("UNSUPPORTED_FILE_TYPE", "");
};

export const exportDocumentToMarkdown = (blocks: DocumentBlock[]) =>
  editor.blocksToMarkdownLossy(blocks as Parameters<typeof editor.blocksToMarkdownLossy>[0]);
