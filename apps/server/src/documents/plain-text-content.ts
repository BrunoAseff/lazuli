/** Rich content (BlockNote blocks) made from plain text: one paragraph per line. */
export const plainTextContent = (text: string) =>
  text.split(/\r?\n/).map((line) => ({
    id: crypto.randomUUID(),
    type: "paragraph" as const,
    content: line ? [{ type: "text" as const, text: line, styles: {} }] : [],
  }));

type Inline = { type?: unknown; text?: unknown; content?: unknown };
type Block = {
  type?: unknown;
  props?: Record<string, unknown>;
  content?: unknown;
  children?: unknown;
};

const inlineText = (content: unknown): string => {
  if (!Array.isArray(content)) return "";
  return (content as Inline[])
    .map((item) => {
      if (typeof item.text === "string") return item.text;
      return inlineText(item.content);
    })
    .join("");
};

const prefixes: Record<string, string> = {
  bulletListItem: "- ",
  checkListItem: "- [ ] ",
  numberedListItem: "1. ",
  quote: "> ",
};

/**
 * Plain text of rich content, one line per block, lists and nesting kept as Markdown would show
 * them; an image becomes "[imagem]". The reverse of plainTextContent for text written as lines.
 */
export const richContentToPlainText = (content: unknown, depth = 0): string => {
  if (!Array.isArray(content)) return "";
  const lines: string[] = [];
  for (const block of content as Block[]) {
    const indent = "  ".repeat(depth);
    const type = typeof block.type === "string" ? block.type : "paragraph";
    if (type === "image") lines.push(`${indent}[imagem]`);
    else if (type === "table") lines.push(`${indent}[tabela]`);
    else {
      let prefix = prefixes[type] ?? "";
      if (type === "checkListItem" && block.props?.checked === true) prefix = "- [x] ";
      if (type === "heading") prefix = `${"#".repeat(Number(block.props?.level) || 1)} `;
      if (type === "codeBlock") lines.push(`${indent}\`\`\`\n${inlineText(block.content)}\n\`\`\``);
      else lines.push(`${indent}${prefix}${inlineText(block.content)}`);
    }
    const children = richContentToPlainText(block.children, depth + 1);
    if (children) lines.push(children);
  }
  return lines
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trimEnd();
};
