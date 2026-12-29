/**
 * Reading the text files people import into a collection: UTF-8 only, rows of a CSV, TSV or
 * tab-separated TXT with quoted fields, and headers compared without case or accents.
 */

export const normalizeHeader = (value: string) =>
  value
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .trim()
    .toLowerCase();

/** The text of a file, or null when it is not valid UTF-8. A leading BOM is dropped. */
export const decodeUtf8 = (buffer: Buffer) => {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(buffer).replace(/^﻿/, "");
  } catch {
    return null;
  }
};

/** Rows and fields of delimited text, or null when a quote is left open. */
export const parseDelimited = (text: string, delimiter: string) => {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index]!;
    if (character === '"') {
      if (quoted && text[index + 1] === '"') {
        field += '"';
        index += 1;
      } else quoted = !quoted;
    } else if (character === delimiter && !quoted) {
      row.push(field);
      field = "";
    } else if ((character === "\n" || character === "\r") && !quoted) {
      if (character === "\r" && text[index + 1] === "\n") index += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += character;
  }
  if (quoted) return null;
  if (field || row.length) rows.push([...row, field]);
  return rows;
};

const delimiterScore = (text: string, delimiter: string) => {
  const sample = text.split(/\r?\n/).slice(0, 10).join("\n");
  const rows = parseDelimited(sample, delimiter)?.filter((row) => row.some(Boolean)) ?? [];
  return rows.filter((row) => row.length >= 2).length;
};

/** The delimiter that splits the first lines into the most rows of two or more fields. */
export const inferDelimiter = (text: string, preferred?: string) => {
  if (preferred && delimiterScore(text, preferred)) return preferred;
  const delimiter = ["\t", ",", ";"].sort(
    (left, right) => delimiterScore(text, right) - delimiterScore(text, left),
  )[0]!;
  return delimiterScore(text, delimiter) ? delimiter : null;
};

/** Rows with at least one filled field. */
export const nonEmptyRows = (rows: string[][]) =>
  rows.filter((row) => row.some((value) => value.trim()));
