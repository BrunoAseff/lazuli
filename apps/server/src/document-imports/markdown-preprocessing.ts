/**
 * BlockNote's Markdown parser is deliberately minimal. What it skips is common in notes exported
 * from Obsidian, Notion, Typora or GitHub, and arrived broken: YAML front matter became a divider
 * and a heading, `<https://…>` kept its brackets, `[texto][1]` and footnotes stayed as raw syntax,
 * and an image beside text vanished without a warning. This pass rewrites those into the syntax
 * the parser understands, leaving code (fenced blocks and `inline code`) untouched.
 */

/** Stands in for an escaped "\|" inside a table row, which the parser would split as a cell. */
export const ESCAPED_PIPE = "";

const SUPERSCRIPT: Record<string, string> = {
  "0": "⁰",
  "1": "¹",
  "2": "²",
  "3": "³",
  "4": "⁴",
  "5": "⁵",
  "6": "⁶",
  "7": "⁷",
  "8": "⁸",
  "9": "⁹",
  "+": "⁺",
  "-": "⁻",
  "−": "⁻",
  "=": "⁼",
  "(": "⁽",
  ")": "⁾",
  n: "ⁿ",
  i: "ⁱ",
};
const SUBSCRIPT: Record<string, string> = {
  "0": "₀",
  "1": "₁",
  "2": "₂",
  "3": "₃",
  "4": "₄",
  "5": "₅",
  "6": "₆",
  "7": "₇",
  "8": "₈",
  "9": "₉",
  "+": "₊",
  "-": "₋",
  "−": "₋",
  "=": "₌",
  "(": "₍",
  ")": "₎",
};

/**
 * "x²" and "H₂O" as characters: the editor has no superscript style, and "x2" or "H2O" change the
 * meaning. Returns null when some character has no raised/lowered form (the caller keeps it plain).
 */
export const toScript = (text: string, kind: "sub" | "sup") => {
  const table = kind === "sup" ? SUPERSCRIPT : SUBSCRIPT;
  const trimmed = text.trim();
  if (!trimmed) return null;
  let result = "";
  for (const character of trimmed) {
    const mapped = table[character];
    if (!mapped) return null;
    result += mapped;
  }
  return result;
};

const FRONT_MATTER = /^(?:﻿)?---[ \t]*\n[\s\S]*?\n(?:---|\.\.\.)[ \t]*(?:\n|$)/;
const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const REFERENCE_DEFINITION =
  /^ {0,3}\[([^\]^][^\]]*)\]:\s*<?(\S+?)>?(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\s*$/;
const FOOTNOTE_DEFINITION = /^ {0,3}\[\^([^\]]+)\]:\s?(.*)$/;

const normalizeLabel = (label: string) => label.trim().replace(/\s+/g, " ").toLowerCase();

/**
 * Applies `rewrite` to the parts of a line outside `inline code` spans. A span closes on a run of
 * as many backticks as opened it, so ``a `b` c`` stays one span with its inner backticks.
 */
const INLINE_CODE = /(?<!`)(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)/g;
const outsideInlineCode = (line: string, rewrite: (text: string) => string) => {
  let result = "";
  let cursor = 0;
  for (const match of line.matchAll(INLINE_CODE)) {
    result += rewrite(line.slice(cursor, match.index)) + match[0];
    cursor = match.index + match[0].length;
  }
  return result + rewrite(line.slice(cursor));
};

export const preprocessMarkdown = (source: string) => {
  const warnings: string[] = [];
  const lines = source.replace(FRONT_MATTER, "").split("\n");
  const references = new Map<string, string>();
  const footnoteNumbers = new Map<string, number>();
  const footnoteNumber = (id: string) => {
    const key = normalizeLabel(id);
    if (!footnoteNumbers.has(key)) footnoteNumbers.set(key, footnoteNumbers.size + 1);
    return footnoteNumbers.get(key)!;
  };

  // First pass: reference definitions are collected (and removed) wherever they appear.
  const inCode: boolean[] = [];
  let fence: string | null = null;
  for (const [index, line] of lines.entries()) {
    const marker = FENCE.exec(line)?.[1];
    if (marker && (!fence || (marker[0] === fence[0] && marker.length >= fence.length))) {
      inCode[index] = true;
      fence = fence ? null : marker;
      continue;
    }
    inCode[index] = fence !== null;
    if (fence) continue;
    // A definition cannot interrupt a paragraph: mid-paragraph, "[x]: y" is just text.
    const previous = index > 0 ? lines[index - 1]! : "";
    const startsBlock =
      index === 0 || !previous.trim() || previous === "\u0000" || /^ {0,3}#/.test(previous);
    const definition = startsBlock ? REFERENCE_DEFINITION.exec(line) : null;
    if (definition) {
      references.set(normalizeLabel(definition[1]!), definition[2]!);
      lines[index] = "\u0000";
    }
  }

  let droppedImages = 0;
  let linkedImages = 0;
  const rewrite = (text: string) =>
    text
      // <https://…> and <nome@dominio> autolinks.
      .replace(/<((?:https?:\/\/|mailto:)[^\s<>]+)>/gi, "[$1]($1)")
      .replace(/<([^\s<>@]+@[^\s<>@]+\.[^\s<>@]+)>/g, "[$1](mailto:$1)")
      // ![alt][id] first resolves to ![alt](url), so it follows the image rule below.
      .replace(/!\[([^\]]*)\]\[([^\]]*)\]/g, (match, alt: string, id: string) => {
        const url = references.get(normalizeLabel(id || alt));
        return url ? `![${alt}](${url})` : match;
      })
      // Images: an external one stays reachable as a link, an embedded (data:) one cannot be kept.
      .replace(
        /!\[([^\]]*)\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g,
        (_match, alt: string, url: string) => {
          if (/^https?:\/\//i.test(url)) {
            linkedImages += 1;
            return `[${alt.trim() || url}](${url})`;
          }
          droppedImages += 1;
          return alt.trim() ? `[${alt.trim()}]` : "";
        },
      )
      // [texto][id], [texto][] and [id] when id is defined.
      .replace(/\[([^\]]+)\]\[([^\]]*)\]/g, (match, label: string, id: string) => {
        const url = references.get(normalizeLabel(id || label));
        return url ? `[${label}](${url})` : match;
      })
      .replace(/\[([^\]^][^\]]*)\](?![(:[])/g, (match, label: string) => {
        const url = references.get(normalizeLabel(label));
        return url ? `[${label}](${url})` : match;
      })
      // Footnote references become superscript numbers, in order of first appearance.
      .replace(
        /\[\^([^\]]+)\]/g,
        (_match, id: string) => toScript(String(footnoteNumber(id)), "sup")!,
      )
      .replace(/<sup>([^<]*)<\/sup>/gi, (match, text: string) => toScript(text, "sup") ?? text)
      .replace(/<sub>([^<]*)<\/sub>/gi, (match, text: string) => toScript(text, "sub") ?? text);

  const output: string[] = [];
  for (const [index, line] of lines.entries()) {
    if (line === "\u0000") continue;
    if (inCode[index]) {
      output.push(line);
      continue;
    }
    const footnote = FOOTNOTE_DEFINITION.exec(line);
    if (footnote) {
      const number = toScript(String(footnoteNumber(footnote[1]!)), "sup");
      output.push(outsideInlineCode(`${number} ${footnote[2]}`, rewrite));
      continue;
    }
    let rewritten = outsideInlineCode(line, rewrite);
    if (/^\s*\|/.test(rewritten)) rewritten = rewritten.replace(/\\\|/g, ESCAPED_PIPE);
    output.push(rewritten);
  }
  if (linkedImages) warnings.push("Imagens de endereços externos foram mantidas como links.");
  if (droppedImages) warnings.push("Imagens incorporadas ao Markdown não puderam ser importadas.");
  return { markdown: output.join("\n"), warnings };
};
