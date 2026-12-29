import {
  QUIZ_IMPORT_MAX_BYTES,
  QUIZ_IMPORT_MAX_ROWS,
  quizImportPreviewSchema,
  quizImportRowSchema,
  type QuizImportPreview,
  type QuizImportRow,
} from "@lazuli/shared";

import {
  decodeUtf8,
  inferDelimiter,
  nonEmptyRows,
  normalizeHeader,
  parseDelimited,
} from "../study-collections/delimited-text.ts";

export class QuizImportError extends Error {
  constructor(
    public readonly code: "INVALID_FILE" | "TOO_LARGE" | "TOO_MANY_ROWS" | "NO_VALID_ROWS",
  ) {
    super(code);
  }
}

/** A question as read from a file, before it is checked: alternatives may still be blank. */
type RawQuestion = { question: string; options: string[]; correct: number | null };

const LETTERS = "abcdef";

const questionHeaders = new Set(["pergunta", "questao", "question", "enunciado", "prompt"]);
const correctHeaders = new Set([
  "correta",
  "resposta",
  "resposta correta",
  "alternativa correta",
  "gabarito",
  "answer",
  "correct",
  "correct answer",
]);
const optionHeader =
  /^(?:alternativa|alt|opcao|option|choice|resposta)\s*[\s._-]?\s*([a-f]|[1-6])$|^([a-f])$/;

/**
 * Which alternative a value names: a letter (A to F, "B)" too), a position from 1, or the text of
 * an alternative. The index counts the alternatives as given, blank ones included.
 */
export const resolveCorrect = (value: string, options: string[]) => {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const letter = /^\(?([a-f])\)?[).:]?$/i.exec(trimmed);
  if (letter) return LETTERS.indexOf(letter[1]!.toLowerCase());
  if (/^[1-6]$/.test(trimmed)) return Number(trimmed) - 1;
  const wanted = trimmed.toLocaleLowerCase("pt-BR");
  const index = options.findIndex((option) => option.trim().toLocaleLowerCase("pt-BR") === wanted);
  return index >= 0 ? index : null;
};

/** Drops blank alternatives and keeps the right one pointing at the same text. */
const finish = ({ correct, options, question }: RawQuestion) => {
  if (correct === null || !options[correct]?.trim()) return null;
  const kept = options
    .map((text, index) => ({ index, text: text.trim() }))
    .filter(({ text }) => text);
  const row = {
    question: question.trim(),
    options: kept.map(({ text }) => text),
    correctIndex: kept.findIndex(({ index }) => index === correct),
  };
  const parsed = quizImportRowSchema.safeParse(row);
  return parsed.success ? parsed.data : null;
};

const fromDelimited = (raw: string[][]): RawQuestion[] => {
  const rows = nonEmptyRows(raw);
  if (!rows.length) return [];
  const header = rows[0]!.map(normalizeHeader);
  const questionIndex = header.findIndex((value) => questionHeaders.has(value));
  const correctIndex = header.findIndex((value) => correctHeaders.has(value));
  const optionIndexes = header
    .map((value, index) => ({ index, match: optionHeader.test(value) }))
    .filter(({ index, match }) => match && index !== questionIndex && index !== correctIndex)
    .map(({ index }) => index);
  const hasHeader = questionIndex >= 0 && correctIndex >= 0 && optionIndexes.length >= 2;
  return (hasHeader ? rows.slice(1) : rows).map((row) => {
    if (hasHeader) {
      const options = optionIndexes.map((index) => row[index] ?? "");
      return {
        question: row[questionIndex] ?? "",
        options,
        correct: resolveCorrect(row[correctIndex] ?? "", options),
      };
    }
    // Without a header: the question, the alternatives, and the right one in the last column.
    const cells = [...row];
    while (cells.length && !cells.at(-1)!.trim()) cells.pop();
    const options = cells.slice(1, -1);
    return {
      question: cells[0] ?? "",
      options,
      correct: resolveCorrect(cells.at(-1) ?? "", options),
    };
  });
};

const optionLine = /^(\*)?\s*\(?([a-f])\s*[).:-]\s+(.+)$/i;
const checkboxLine = /^[-*+]\s*\[( |x)\]\s+(.+)$/i;
const answerLine =
  /^(?:answer|resposta(?: correta)?|gabarito|correta|alternativa correta)\s*[:=-]\s*(.+)$/i;
const correctMark = /\s*(?:\(correta\)|\(correct\)|\*)$/i;

/**
 * Plain text, one question per block separated by a blank line (the Aiken format, and the ways
 * people write it by hand):
 *
 *   Qual é a capital da França?
 *   A) Londres
 *   B) Paris
 *   Resposta: B
 *
 * The right alternative may instead be marked with a leading or trailing *, "(correta)" or a
 * Markdown checkbox ("- [x] Paris").
 */
const fromText = (text: string): RawQuestion[] =>
  text
    .split(/\r?\n\s*\r?\n/)
    .map((block) => block.split(/\r?\n/).map((line) => line.trim()))
    .filter((lines) => lines.some(Boolean))
    .map((lines) => {
      const question: string[] = [];
      const options: string[] = [];
      let marked: number | null = null;
      let answer: string | null = null;
      for (const line of lines) {
        if (!line) continue;
        const answered = answerLine.exec(line);
        if (answered && options.length) {
          answer = answered[1]!;
          continue;
        }
        const checkbox = checkboxLine.exec(line);
        const option = checkbox ? null : optionLine.exec(line);
        if (checkbox || option) {
          let value = checkbox ? checkbox[2]! : option![3]!;
          const starred = checkbox ? checkbox[1]!.toLowerCase() === "x" : Boolean(option![1]);
          const trailing = !checkbox && correctMark.test(value);
          if (trailing) value = value.replace(correctMark, "");
          if (starred || trailing) marked = options.length;
          options.push(value);
          continue;
        }
        if (options.length) options[options.length - 1] += ` ${line}`;
        else question.push(line);
      }
      return {
        question: question.join("\n"),
        options,
        correct: answer === null ? marked : resolveCorrect(answer, options),
      };
    });

const textOf = (value: unknown) =>
  typeof value === "string" ? value : typeof value === "number" ? String(value) : "";

const pick = (item: Record<string, unknown>, keys: string[]) => {
  for (const key of keys) if (item[key] !== undefined) return item[key];
  return undefined;
};

/**
 * JSON: a list of questions, or { "questions": [...] }. Each one has a question and its
 * alternatives, as text or as { "text", "correct": true }; the right one is "correctIndex" (from
 * 0) or "answer" (a letter, a position from 1 or the text).
 */
const fromJson = (text: string): RawQuestion[] => {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new QuizImportError("INVALID_FILE");
  }
  const list = Array.isArray(data)
    ? data
    : data && typeof data === "object"
      ? pick(data as Record<string, unknown>, ["questions", "questoes", "perguntas", "items"])
      : undefined;
  if (!Array.isArray(list)) throw new QuizImportError("INVALID_FILE");
  return list.map((entry) => {
    if (!entry || typeof entry !== "object") return { question: "", options: [], correct: null };
    const item = entry as Record<string, unknown>;
    const rawOptions = pick(item, ["options", "alternatives", "alternativas", "opcoes", "choices"]);
    const optionList = Array.isArray(rawOptions) ? rawOptions : [];
    let marked: number | null = null;
    const options = optionList.map((option, index) => {
      if (option && typeof option === "object") {
        const value = option as Record<string, unknown>;
        if (pick(value, ["correct", "isCorrect", "correta"]) === true) marked = index;
        return textOf(pick(value, ["text", "texto", "label"]));
      }
      return textOf(option);
    });
    const index = pick(item, ["correctIndex"]);
    const answer = pick(item, ["answer", "correct", "correta", "resposta", "gabarito"]);
    const correct =
      typeof index === "number" && Number.isInteger(index)
        ? index
        : answer !== undefined
          ? resolveCorrect(textOf(answer), options)
          : marked;
    return {
      question: textOf(pick(item, ["question", "pergunta", "enunciado", "prompt"])),
      options,
      correct,
    };
  });
};

export const parseQuizImport = (filename: string, buffer: Buffer): QuizImportPreview => {
  if (buffer.byteLength > QUIZ_IMPORT_MAX_BYTES) throw new QuizImportError("TOO_LARGE");
  const extension = filename.toLowerCase().split(".").pop();
  if (!extension || !["csv", "tsv", "txt", "json"].includes(extension))
    throw new QuizImportError("INVALID_FILE");
  const text = decodeUtf8(buffer);
  if (text === null) throw new QuizImportError("INVALID_FILE");
  const format = extension as QuizImportPreview["format"];
  let parsed: RawQuestion[];
  if (format === "json") parsed = fromJson(text);
  else if (format === "txt") parsed = fromText(text);
  else {
    const delimiter = inferDelimiter(text, format === "tsv" ? "\t" : undefined);
    const rows = delimiter ? parseDelimited(text, delimiter) : null;
    if (!rows) throw new QuizImportError("INVALID_FILE");
    parsed = fromDelimited(rows);
  }
  if (parsed.length > QUIZ_IMPORT_MAX_ROWS) throw new QuizImportError("TOO_MANY_ROWS");
  const valid = parsed.map(finish).filter((row): row is QuizImportRow => row !== null);
  if (!valid.length) throw new QuizImportError("NO_VALID_ROWS");
  return quizImportPreviewSchema.parse({
    format,
    rows: valid,
    skippedRows: parsed.length - valid.length,
  });
};
