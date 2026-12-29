import {
  FLASHCARD_IMPORT_MAX_BYTES,
  FLASHCARD_IMPORT_MAX_ROWS,
  FLASHCARD_IMPORT_TEXT_MAX_LENGTH,
  flashcardImportPreviewSchema,
  type FlashcardImportPreview,
} from "@lazuli/shared";

import {
  decodeUtf8,
  inferDelimiter,
  nonEmptyRows,
  normalizeHeader,
  parseDelimited,
} from "../study-collections/delimited-text.ts";
import { plainTextContent } from "../documents/plain-text-content.ts";

export class FlashcardImportError extends Error {
  constructor(
    public readonly code: "INVALID_FILE" | "TOO_LARGE" | "TOO_MANY_ROWS" | "NO_VALID_ROWS",
  ) {
    super(code);
  }
}

const questionHeaders = new Set(["pergunta", "question", "front", "frente"]);
const answerHeaders = new Set(["resposta", "answer", "back", "verso"]);

const extractRows = (raw: string[][]) => {
  const rows = nonEmptyRows(raw);
  if (!rows.length) return [];
  const header = rows[0]!.map(normalizeHeader);
  const questionIndex = header.findIndex((value) => questionHeaders.has(value));
  const answerIndex = header.findIndex((value) => answerHeaders.has(value));
  const hasHeader = questionIndex >= 0 && answerIndex >= 0;
  return (hasHeader ? rows.slice(1) : rows).map((row) => ({
    question: (row[hasHeader ? questionIndex : 0] ?? "").trim(),
    answer: (row[hasHeader ? answerIndex : 1] ?? "").trim(),
  }));
};

const parseTextBlocks = (text: string) =>
  text
    .split(/\n\s*\n/)
    .map((block) => block.split(/\r?\n/).map((line) => line.trim()))
    .map(([question = "", ...answer]) => ({ question, answer: answer.join("\n").trim() }));

export const parseFlashcardImport = (filename: string, buffer: Buffer): FlashcardImportPreview => {
  if (buffer.byteLength > FLASHCARD_IMPORT_MAX_BYTES) throw new FlashcardImportError("TOO_LARGE");
  const extension = filename.toLowerCase().split(".").pop();
  if (!extension || !["csv", "tsv", "txt"].includes(extension))
    throw new FlashcardImportError("INVALID_FILE");
  const text = decodeUtf8(buffer);
  if (text === null) throw new FlashcardImportError("INVALID_FILE");
  const format = extension as "csv" | "tsv" | "txt";
  const delimiter = inferDelimiter(text, format === "tsv" ? "\t" : undefined);
  if (format !== "txt" && !delimiter) throw new FlashcardImportError("INVALID_FILE");
  let parsed: Array<{ question: string; answer: string }>;
  if (delimiter) {
    const rows = parseDelimited(text, delimiter);
    if (!rows) throw new FlashcardImportError("INVALID_FILE");
    parsed = extractRows(rows);
  } else parsed = parseTextBlocks(text);
  if (parsed.length > FLASHCARD_IMPORT_MAX_ROWS) throw new FlashcardImportError("TOO_MANY_ROWS");
  const valid = parsed.filter(
    ({ answer, question }) =>
      question.length > 0 &&
      answer.length > 0 &&
      question.length <= FLASHCARD_IMPORT_TEXT_MAX_LENGTH &&
      answer.length <= FLASHCARD_IMPORT_TEXT_MAX_LENGTH,
  );
  if (!valid.length) throw new FlashcardImportError("NO_VALID_ROWS");
  return flashcardImportPreviewSchema.parse({
    format,
    rows: valid,
    skippedRows: parsed.length - valid.length,
  });
};

export const plainTextFlashcardContent = plainTextContent;
