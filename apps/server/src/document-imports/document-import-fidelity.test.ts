import JSZip from "jszip";
import { describe, expect, it } from "vitest";

import type { DocumentBlock } from "@lazuli/shared";

import { convertDocument } from "./document-converters.ts";

/**
 * Each case here is a gap found by importing real and hand-made files: content that was lost,
 * restyled, or that failed the whole import.
 */

const noProgress = async () => undefined;
const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

const convertText = (mimeType: string, text: string) =>
  convertDocument(mimeType, new TextEncoder().encode(text), noProgress);

/** Every block, nested ones included, as "type: text" lines with [link](href) and {style:text}. */
const outline = (blocks: DocumentBlock[], depth = 0): string[] =>
  blocks.flatMap((block) => {
    const content = Array.isArray(block.content) ? block.content : [];
    const text = content
      .map((item) => {
        if (item.type === "link")
          return `[${item.content.map((part) => part.text).join("")}](${item.href})`;
        const styles = Object.entries(item.styles)
          .filter(([key]) => key !== "sourceAnchor")
          .map(([key, value]) => (value === true ? key : `${key}=${String(value)}`));
        return styles.length ? `{${styles.join(",")}:${item.text}}` : item.text;
      })
      .join("");
    return [
      `${"  ".repeat(depth)}${block.type}: ${text}`,
      ...outline(block.children ?? [], depth + 1),
    ];
  });

const W =
  'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"';
/** A one-pixel PNG. */
const PNG = Uint8Array.from(
  atob(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  ),
  (character) => character.charCodeAt(0),
);

const docx = async (body: string, { styles = "", relationships = "" } = {}) => {
  const archive = new JSZip();
  archive.file(
    "[Content_Types].xml",
    '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
  );
  archive.file(
    "_rels/.rels",
    '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
  );
  archive.file(
    "word/_rels/document.xml.rels",
    `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="rIdImage" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/a.png"/>${relationships}</Relationships>`,
  );
  archive.file("word/styles.xml", `<?xml version="1.0"?><w:styles ${W}>${styles}</w:styles>`);
  archive.file("word/media/a.png", PNG);
  archive.file(
    "word/document.xml",
    `<?xml version="1.0"?><w:document ${W}><w:body>${body}<w:sectPr/></w:body></w:document>`,
  );
  return convertDocument(DOCX, await archive.generateAsync({ type: "uint8array" }), noProgress);
};
const run = (text: string, properties = "") =>
  `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
const paragraph = (inner: string, style = "") =>
  `<w:p><w:pPr>${style ? `<w:pStyle w:val="${style}"/>` : ""}</w:pPr>${inner}</w:p>`;

describe("plain text imports", () => {
  it("keeps text as typed: no Markdown headings, emphasis or swallowed tags", async () => {
    const result = await convertText(
      "text/plain",
      "# comentário\n__init__ e <tag> e 2 * 3 * 4\n\n* item\n  continuação\nlinha depois da lista",
    );
    expect(outline(result.blocks)).toEqual([
      "paragraph: # comentário\n__init__ e <tag> e 2 * 3 * 4",
      "bulletListItem: item\ncontinuação",
      "paragraph: linha depois da lista",
    ]);
  });

  it("reads Windows-1252 and UTF-16 files, which older editors and Notepad save", async () => {
    const latin = Uint8Array.from([0x61, 0xe7, 0xe3, 0x6f, 0x20, 0x93, 0x78, 0x94]);
    const utf16 = Uint8Array.from([0xff, 0xfe, 0x61, 0x00, 0xe7, 0x00, 0x3c, 0xd8, 0x93, 0xdf]);
    expect(outline((await convertDocument("text/plain", latin, noProgress)).blocks)).toEqual([
      "paragraph: ação “x”",
    ]);
    expect(outline((await convertDocument("text/markdown", utf16, noProgress)).blocks)).toEqual([
      "paragraph: aç🎓",
    ]);
  });

  it("nests list items under their own parent at every depth", async () => {
    const result = await convertText("text/plain", "- a\n  - b\n    - c\n      - d\n- e");
    expect(outline(result.blocks)).toEqual([
      "bulletListItem: a",
      "  bulletListItem: b",
      "    bulletListItem: c",
      "      bulletListItem: d",
      "bulletListItem: e",
    ]);
  });

  it("turns Windows line endings into plain line breaks", async () => {
    const result = await convertText("text/plain", "linha 1\r\nlinha 2\r\n\r\noutro");
    expect(outline(result.blocks)).toEqual(["paragraph: linha 1\nlinha 2", "paragraph: outro"]);
  });
});

describe("Markdown imports", () => {
  it("keeps reference images, mid-paragraph brackets and long code spans as written", async () => {
    const result = await convertText(
      "text/markdown",
      [
        "![diagrama][img] e `` `https://a.com` `` em código.",
        "Linha de parágrafo",
        "[x]: não é definição",
        "",
        "[img]: https://img.com/d.png",
      ].join("\n"),
    );
    expect(result.warnings).toContain("Imagens de endereços externos foram mantidas como links.");
    expect(JSON.stringify(result.blocks)).toContain('"href":"https://img.com/d.png"');
    expect(JSON.stringify(result.blocks)).toContain("[x]: não é definição");
    expect(JSON.stringify(result.blocks)).toContain('"text":"`https://a.com`"');
  });

  it("does not fail the whole document over a link the editor cannot open", async () => {
    const result = await convertText(
      "text/markdown",
      "Veja [o outro](./outro.md) e [o topo](#topo).",
    );
    expect(outline(result.blocks)).toEqual(["paragraph: Veja o outro e o topo."]);
  });

  it("reads front matter, autolinks, reference links, footnotes and bare URLs", async () => {
    const result = await convertText(
      "text/markdown",
      [
        "---",
        "title: Aula",
        "---",
        "",
        "Fonte <https://a.com/x> e <prof@uni.br>, [livro][1] e https://b.com/y.",
        "Uma nota[^n] e H<sub>2</sub>O.",
        "",
        "[1]: https://livro.com",
        "[^n]: O texto da nota.",
      ].join("\n"),
    );
    expect(outline(result.blocks)).toEqual([
      "paragraph: Fonte [https://a.com/x](https://a.com/x) e [prof@uni.br](mailto:prof@uni.br), [livro](https://livro.com) e [https://b.com/y](https://b.com/y).\nUma nota¹ e H₂O.",
      "paragraph: ¹ O texto da nota.",
    ]);
  });

  it("keeps a pipe escaped inside a table cell in that cell", async () => {
    const result = await convertText("text/markdown", "| a | b |\n|---|---|\n| x \\| y | z |");
    expect(JSON.stringify(result.blocks)).toContain('"text":"x | y"');
  });

  it("flattens nesting deeper than the editor allows instead of failing", async () => {
    const markdown = Array.from(
      { length: 30 },
      (_, level) => `${"  ".repeat(level)}- nível ${level}`,
    ).join("\n");
    const result = await convertText("text/markdown", markdown);
    const text = JSON.stringify(result.blocks);
    for (let level = 0; level < 30; level += 1) expect(text).toContain(`nível ${level}"`);
  });

  it("reports a document with more blocks than the editor holds as too large", async () => {
    await expect(
      convertText(
        "text/plain",
        Array.from({ length: 12_000 }, (_, index) => `p${index}`).join("\n\n"),
      ),
    ).rejects.toMatchObject({ code: "CONVERTED_DOCUMENT_TOO_LARGE", retryable: false });
  });
});

describe("DOCX imports", () => {
  it("reads hand-made heading styles, quotes and monospace paragraphs by their definition", async () => {
    const result = await docx(
      [
        paragraph(run("Prática 1"), "TituloSecao"),
        paragraph(run("Hipótese"), "SecaoPequena"),
        paragraph(run("Texto comum.")),
        paragraph(run("Uma citação."), "Quote"),
        paragraph(run("int x = 1;", '<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas"/>')),
      ].join(""),
      {
        styles:
          '<w:style w:type="paragraph" w:customStyle="1" w:styleId="TituloSecao"><w:name w:val="Titulo Secao"/><w:pPr><w:keepNext/></w:pPr><w:rPr><w:b/><w:sz w:val="42"/></w:rPr></w:style>' +
          '<w:style w:type="paragraph" w:customStyle="1" w:styleId="SecaoPequena"><w:name w:val="Secao Pequena"/><w:pPr><w:keepNext/></w:pPr><w:rPr><w:b/><w:sz w:val="24"/></w:rPr></w:style>' +
          '<w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/></w:style>',
      },
    );
    expect(outline(result.blocks)).toEqual([
      "heading: Prática 1",
      "heading: Hipótese",
      "paragraph: Texto comum.",
      "quote: Uma citação.",
      "codeBlock: int x = 1;",
    ]);
    expect(result.blocks.slice(0, 2).map((block) => block.props?.level)).toEqual([1, 2]);
  });

  it("keeps underline, highlight, superscript and inline code", async () => {
    const result = await docx(
      paragraph(
        run("sub", '<w:u w:val="single"/>') +
          run(" e ") +
          run("marca", '<w:highlight w:val="yellow"/>') +
          run(" x") +
          run("2", '<w:vertAlign w:val="superscript"/>') +
          run(" ") +
          run("malloc()", '<w:rFonts w:ascii="Courier New" w:hAnsi="Courier New"/>') +
          run(" fim"),
      ),
    );
    expect(outline(result.blocks)).toEqual([
      "paragraph: {underline:sub} e {backgroundColor=yellow:marca} x² {code:malloc()} fim",
    ]);
  });

  it("keeps the text of simple fields, drops hidden text, and writes equations as text", async () => {
    const result = await docx(
      paragraph(
        run("Veja ") +
          '<w:fldSimple w:instr=" HYPERLINK &quot;https://campo.com&quot; ">' +
          run("o site") +
          "</w:fldSimple>" +
          run(" segredo", "<w:vanish/>") +
          run(": ") +
          "<m:oMath><m:r><m:t>E=m</m:t></m:r><m:sSup><m:e><m:r><m:t>c</m:t></m:r></m:e><m:sup><m:r><m:t>2</m:t></m:r></m:sup></m:sSup></m:oMath>" +
          "<m:oMath><m:f><m:num><m:r><m:t>a+b</m:t></m:r></m:num><m:den><m:r><m:t>2</m:t></m:r></m:den></m:f></m:oMath>",
      ),
    );
    expect(outline(result.blocks)).toEqual([
      "paragraph: Veja [o site](https://campo.com): E=mc²(a+b)/2",
    ]);
  });

  it("raises compound bases as a whole and keeps declared delimiters", async () => {
    const result = await docx(
      paragraph(
        "<m:oMath><m:sSup><m:e><m:f><m:num><m:r><m:t>a</m:t></m:r></m:num><m:den><m:r><m:t>b</m:t></m:r></m:den></m:f></m:e><m:sup><m:r><m:t>2</m:t></m:r></m:sup></m:sSup></m:oMath>" +
          run(" e ") +
          '<m:oMath><m:d><m:dPr><m:begChr m:val="|"/><m:endChr m:val="|"/></m:dPr><m:e><m:r><m:t>x</m:t></m:r></m:e></m:d></m:oMath>',
      ),
    );
    expect(outline(result.blocks)).toEqual(["paragraph: (a/b)² e |x|"]);
  });

  it("keeps the formatting around an image that splits a bold sentence", async () => {
    const image =
      '<w:r><w:drawing><wp:inline><wp:extent cx="9525" cy="9525"/><wp:docPr id="1" name="a"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="0" name="a"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rIdImage"/></pic:blipFill><pic:spPr/></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>';
    const bold = "<w:b/>";
    const result = await docx(
      paragraph(
        run("antes ", bold) +
          image.replace("<w:r>", `<w:r><w:rPr>${bold}</w:rPr>`) +
          run(" depois", bold),
      ),
    );
    expect(outline(result.blocks)).toEqual([
      "paragraph: {bold:antes }",
      "image: ",
      "paragraph: {bold: depois}",
    ]);
  });

  it("imports an image that sits inside a paragraph with text", async () => {
    const image =
      '<w:r><w:drawing><wp:inline><wp:extent cx="9525" cy="9525"/><wp:docPr id="1" name="a"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="0" name="a"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rIdImage"/></pic:blipFill><pic:spPr/></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>';
    const result = await docx(paragraph(run("Figura: ") + image + run(" depois")));
    expect(result.blocks.map((block) => block.type)).toEqual(["paragraph", "image", "paragraph"]);
    expect(result.assets).toHaveLength(1);
  });

  it("keeps the paragraphs of a table cell apart", async () => {
    const result = await docx(
      `<w:tbl><w:tr><w:tc>${paragraph(run("um"))}${paragraph(run("dois"))}</w:tc><w:tc>${paragraph(run("x"))}</w:tc></w:tr></w:tbl>`,
    );
    expect(JSON.stringify(result.blocks)).toContain('"text":"um\\ndois"');
  });
});

describe("PDF import failures", () => {
  it("reports a damaged PDF as such, without offering a retry that cannot work", async () => {
    await expect(
      convertDocument("application/pdf", new TextEncoder().encode("%PDF-1.4\n%%EOF"), noProgress),
    ).rejects.toMatchObject({
      code: "INVALID_PDF",
      name: "ImportConversionError",
      retryable: false,
    });
  });
});
