import { describe, expect, it, vi } from "vitest";

import {
  applyPdfLinks,
  applyStructureRoles,
  convertPdfTextLines,
  editorColor,
  findRepeatedEdges,
  pdfFontStyle,
  extractStructuredPdfTables,
  isSoftMaskLayer,
  normalizePdfText,
  resolvePdfImageObject,
} from "./pdf-document-converter.ts";

const textItem = (str: string, x: number, y: number, height = 11, fontName = "regular") => ({
  str,
  width: Math.max(str.length * 6, 2),
  height,
  fontName,
  transform: [height, 0, 0, height, x, y],
});

describe("PDF document converter", () => {
  const styled = (
    item: ReturnType<typeof textItem>,
    fontStyle: { bold?: boolean; italic?: boolean; mono?: boolean },
  ) => ({ ...item, fontStyle: { bold: false, italic: false, mono: false, ...fontStyle } });
  const outlineOf = (elements: ReturnType<typeof convertPdfTextLines>) => {
    const walk = (block: (typeof elements)[number]["block"], depth: number): string[] => [
      `${"  ".repeat(depth)}${block.type}: ${(Array.isArray(block.content) ? block.content : [])
        .map((item) => {
          if (item.type === "link") return item.content.map((part) => part.text).join("");
          const styles = Object.keys(item.styles);
          return styles.length ? `{${styles.join(",")}:${item.text}}` : item.text;
        })
        .join("")}`,
      ...(block.children ?? []).flatMap((child) => walk(child, depth + 1)),
    ];
    return elements.flatMap(({ block }) => walk(block, 0));
  };

  it("reads bold, italic and code from the font's real name", () => {
    expect(pdfFontStyle("AAAAAA+Inter-SemiBold")).toEqual({
      bold: true,
      italic: false,
      mono: false,
    });
    expect(pdfFontStyle("BCDIEE+Calibri-Italic")).toEqual({
      bold: false,
      italic: true,
      mono: false,
    });
    expect(pdfFontStyle("FAAAAA+DejaVuSansMono")).toEqual({
      bold: false,
      italic: false,
      mono: true,
    });
    // An emoji font is neither bold nor anything else; anonymous names fall back to the heuristic.
    expect(pdfFontStyle("IAAAAA+NotoColorEmoji")).toEqual({
      bold: false,
      italic: false,
      mono: false,
    });
    expect(pdfFontStyle("F1")).toBeUndefined();

    const elements = convertPdfTextLines([
      textItem("Corpo do texto que define a fonte normal desta página de exemplo.", 72, 790),
      styled(textItem("itálico", 72, 776), { italic: true }),
      styled(textItem(" e ", 114, 776), {}),
      styled(textItem("chamada()", 132, 776), { mono: true }),
    ]);
    expect(outlineOf(elements)).toEqual([
      "paragraph: Corpo do texto que define a fonte normal desta página de exemplo. {italic:itálico} e {code:chamada()}",
    ]);
  });

  it("keeps lines set in a monospace font as one code block with their indentation", () => {
    const code = (text: string, x: number, y: number) =>
      styled({ ...textItem(text, x, y), width: text.length * 6 }, { mono: true });
    const elements = convertPdfTextLines([
      textItem("Um parágrafo de corpo antes do código, com a fonte normal do documento.", 72, 790),
      code("int main(void) {", 72, 760),
      code("return 0;", 96, 748),
      code("}", 72, 736),
    ]);
    expect(outlineOf(elements).at(-1)).toBe("codeBlock: int main(void) {\n    return 0;\n}");
  });

  it("joins superscripts to their line as raised characters", () => {
    const elements = convertPdfTextLines([
      textItem("f(x) = ax", 72, 700),
      { ...textItem("2", 126, 704, 7), width: 4 },
      textItem(" + b", 131, 700),
    ]);
    expect(outlineOf(elements)).toEqual(["paragraph: f(x) = ax² + b"]);
  });

  it("raises a script over a one-letter base, and links only the part of an item under a link", () => {
    expect(
      outlineOf(
        convertPdfTextLines([textItem("x", 72, 700), { ...textItem("2", 79, 704, 7), width: 4 }]),
      ),
    ).toEqual(["paragraph: x²"]);
    const [before, linked] = applyPdfLinks(
      [{ ...textItem("Site: https://a.com", 72, 600), width: 114 }],
      [{ href: "https://a.com", rect: [108, 597, 186, 612] }],
    ) as Array<{ str: string; href?: string }>;
    expect([before?.str, before?.href, linked?.str, linked?.href]).toEqual([
      "Site: ",
      undefined,
      "https://a.com",
      "https://a.com",
    ]);
  });

  it("keeps chapter titles that repeat in the top band apart from running headers", () => {
    const page = (number: number) => ({
      height: 842,
      lines: [{ text: `Capítulo ${number}`, y: 820 }],
    });
    const isEdge = findRepeatedEdges([page(1), page(2), page(3)]);
    expect(isEdge("Capítulo 2", 820, 842)).toBe(false);
  });

  it("keeps a title that wraps onto a second line as one heading", () => {
    const elements = convertPdfTextLines([
      textItem("Sistemas Operacionais — Gerência", 72, 760, 24, "bold"),
      textItem("de Memória", 72, 732, 24, "bold"),
      textItem("Texto do corpo que segue o título, com a fonte normal do documento.", 72, 690),
      textItem("Mais uma linha de corpo para que o texto regular seja a medida.", 72, 676),
      textItem("E uma terceira linha de corpo, como num documento de verdade.", 72, 662),
    ]);
    expect(outlineOf(elements)[0]).toBe(
      "heading: {bold:Sistemas Operacionais — Gerência}{bold: }{bold:de Memória}",
    );
  });

  it("follows a tagged PDF's lists (nested, markers removed) and keeps its columns apart", () => {
    const marked = (id: string, ...items: unknown[]) => [
      { type: "beginMarkedContentProps", id },
      ...items,
      { type: "endMarkedContent" },
    ];
    const structure = {
      role: "Root",
      children: [
        {
          role: "L",
          children: [
            {
              role: "LI",
              children: [
                { role: "Lbl", children: [{ type: "content", id: "m1" }] },
                { role: "LBody", children: [{ type: "content", id: "c1" }] },
                {
                  role: "L",
                  children: [
                    {
                      role: "LI",
                      children: [{ role: "LBody", children: [{ type: "content", id: "c2" }] }],
                    },
                  ],
                },
              ],
            },
          ],
        },
        { role: "P", children: [{ type: "content", id: "left" }] },
        { role: "P", children: [{ type: "content", id: "right" }] },
      ],
    };
    const items = applyStructureRoles(
      [
        ...marked("m1", textItem("•", 72, 760)),
        ...marked("c1", textItem("Item de cima", 84, 760)),
        ...marked("c2", textItem("Subitem", 100, 746)),
        ...marked("left", textItem("Coluna esquerda", 72, 700), textItem("continua aqui", 72, 686)),
        ...marked(
          "right",
          textItem("Coluna direita", 200, 700),
          textItem("também segue", 200, 686),
        ),
      ],
      structure,
    );
    expect(outlineOf(convertPdfTextLines(items))).toEqual([
      "bulletListItem: Item de cima",
      "  bulletListItem: Subitem",
      "paragraph: Coluna esquerda continua aqui",
      "paragraph: Coluna direita também segue",
    ]);
  });

  it("treats Symbol-font bullets as list markers", () => {
    const elements = convertPdfTextLines([
      textItem("Texto de corpo suficiente para definir a fonte normal da página.", 72, 790),
      textItem("\uF0B7 Primeiro ponto", 72, 760),
      textItem("\uF0B7 Segundo ponto", 72, 746),
    ]);
    expect(outlineOf(elements).slice(1)).toEqual([
      "bulletListItem: Primeiro ponto",
      "bulletListItem: Segundo ponto",
    ]);
  });

  it("leaves out running headers, footers and page numbers", () => {
    const page = (number: number) => ({
      height: 842,
      lines: [
        { text: "12/10/26, 12:38 PM Apostila", y: 820 },
        { text: `Conteúdo da página ${number}`, y: 500 },
        { text: `pág. ${number}/3`, y: 20 },
      ],
    });
    const isEdge = findRepeatedEdges([page(1), page(2), page(3)]);
    expect(isEdge("12/10/26, 12:38 PM Apostila", 820, 842)).toBe(true);
    expect(isEdge("pág. 2/3", 20, 842)).toBe(true);
    expect(isEdge("Conteúdo da página 2", 500, 842)).toBe(false);
    // A title that repeats only in the middle of pages is content.
    expect(isEdge("12/10/26, 12:38 PM Apostila", 400, 842)).toBe(false);
  });

  it("maps PDF colors onto the editor's palette, leaving near-black and gray uncolored", () => {
    expect(editorColor("#cc0000")).toBe("red");
    expect(editorColor("#2c3e6b")).toBe("blue");
    expect(editorColor("#1a2230")).toBeUndefined();
    expect(editorColor("#ababab")).toBeUndefined();
  });

  it("keeps the PDF's web links as links in the text", () => {
    const items = applyPdfLinks(
      [textItem("Repositório: ", 72, 618), textItem("https://example.com/plantai", 150, 618)],
      [{ href: "https://example.com/plantai", rect: [148, 615, 320, 630] }],
    );
    const [element] = convertPdfTextLines(items);
    expect(element?.block.content).toEqual([
      { type: "text", text: "Repositório: ", styles: {} },
      {
        type: "link",
        href: "https://example.com/plantai",
        content: [{ type: "text", text: "https://example.com/plantai", styles: {} }],
      },
    ]);
  });

  it("keeps bold sentences and bold list entries out of headings", () => {
    const elements = convertPdfTextLines([
      textItem(
        "Corpo do texto para definir a fonte normal do documento, que é a mais usada.",
        72,
        790,
      ),
      textItem(
        "Mais uma linha de corpo para que o texto regular predomine sobre o negrito.",
        72,
        776,
      ),
      textItem(
        "Terceira linha de corpo, como num documento de verdade com parágrafos longos.",
        72,
        762,
      ),
      textItem("Despesas com aquisição", 72, 720, 11, "bold"),
      textItem("• Existem dois tipos de despesas;", 72, 690, 11, "bold"),
      textItem("Uma frase inteira em negrito que termina com ponto.", 72, 660, 11, "bold"),
    ]);
    expect(elements.map(({ block }) => block.type)).toEqual([
      "paragraph",
      "heading",
      "bulletListItem",
      "paragraph",
    ]);
  });

  it("reads two side-by-side columns one after the other", () => {
    const elements = convertPdfTextLines([
      textItem("Cenário 1", 54, 320, 11, "bold"),
      textItem("Esquerda primeira", 54, 300),
      textItem("Esquerda segunda", 54, 286),
      textItem("Cenário 2", 315, 320, 11, "bold"),
      textItem("Direita primeira", 315, 300),
      textItem("Direita segunda", 315, 286),
      textItem("Texto em largura total depois das colunas, atravessando a página.", 54, 240),
    ]);
    const texts = elements.map(({ block }) =>
      (block.content as Array<{ text: string }>).map(({ text }) => text).join(""),
    );
    expect(texts).toEqual([
      "Cenário 1",
      "Esquerda primeira Esquerda segunda",
      "Cenário 2",
      "Direita primeira Direita segunda",
      "Texto em largura total depois das colunas, atravessando a página.",
    ]);
  });

  it("recognizes grayscale shadow masks and keeps real images", () => {
    const image = (paint: (x: number, y: number) => [number, number, number]) => {
      const width = 20,
        height = 12,
        data = new Uint8Array(width * height * 3);
      for (let y = 0; y < height; y++)
        for (let x = 0; x < width; x++) data.set(paint(x, y), (y * width + x) * 3);
      return { data, height, kind: 2, width };
    };
    const inside = (x: number, y: number) => x > 2 && x < 17 && y > 2 && y < 9;
    expect(isSoftMaskLayer(image((x, y) => (inside(x, y) ? [255, 255, 255] : [0, 0, 0])))).toBe(
      true,
    );
    // A photo-like image with color is content.
    expect(isSoftMaskLayer(image((x, y) => (inside(x, y) ? [250, 240, 200] : [0, 0, 0])))).toBe(
      false,
    );
    // A white-background diagram is content too.
    expect(isSoftMaskLayer(image(() => [255, 255, 255]))).toBe(false);
  });

  it("restores tracked titles and drops unmapped symbol glyphs", () => {
    expect(normalizePdfText("U N I V E R S I D A D E")).toBe("UNIVERSIDADE");
    expect(normalizePdfText("\uE08B")).toBe("");
    // Ordinary prose with short words keeps its spaces.
    expect(normalizePdfText("a e o")).toBe("a e o");
    expect(normalizePdfText("Avaliação Prática M2")).toBe("Avaliação Prática M2");

    const elements = convertPdfTextLines([
      textItem("U N I V E R S I D A D E", 72, 760),
      textItem(" ", 160, 760),
      textItem("D O", 168, 760),
      textItem("SisCOAP ", 72, 720),
      textItem("\uE08B", 125, 720),
      textItem(" Sistema", 135, 720),
    ]);
    const texts = elements.map(({ block }) =>
      (block.content as Array<{ text: string }>).map(({ text }) => text).join(""),
    );
    expect(texts[0]).toBe("UNIVERSIDADE DO");
    expect(texts[1]).toBe("SisCOAP Sistema");
  });

  it("resolves shared PDF images from the global object pool", async () => {
    const image = { width: 10, height: 10, data: new Uint8Array(300) };
    const localGet = vi.fn();
    const globalGet = vi.fn((_name: string, callback: (value: typeof image) => void) =>
      callback(image),
    );

    await expect(
      resolvePdfImageObject(
        { commonObjs: { get: globalGet }, objs: { get: localGet } },
        "g_d0_img_p1_1",
      ),
    ).resolves.toBe(image);
    expect(globalGet).toHaveBeenCalledOnce();
    expect(localGet).not.toHaveBeenCalled();
  });

  it("recovers headings, paragraphs, line wrapping, bold text and lists", () => {
    const elements = convertPdfTextLines([
      textItem("1. Título", 72, 760, 18),
      textItem("Primeira linha ", 72, 720),
      textItem("em negrito", 150, 720, 11, "bold"),
      textItem("continuação do parágrafo.", 72, 706),
      textItem("● ", 90, 670),
      textItem("Primeiro item", 108, 670),
      textItem("● ", 90, 656),
      textItem("Segundo item", 108, 656),
    ]);

    expect(elements.map(({ block }) => block.type)).toEqual([
      "heading",
      "paragraph",
      "bulletListItem",
      "bulletListItem",
    ]);
    expect(elements[1]?.block.content).toContainEqual({
      type: "text",
      text: "em negrito",
      styles: { bold: true },
    });
    const content = elements[1]?.block.content;
    expect(
      Array.isArray(content)
        ? content.map((item) => (item.type === "text" ? item.text : "")).join("")
        : "",
    ).toContain("continuação do parágrafo.");
  });

  it("preserves tagged PDF tables without duplicating their text in paragraphs", () => {
    const marked = (id: string, text: string, x: number, y: number) => [
      { type: "beginMarkedContentProps", id, tag: "P" },
      textItem(text, x, y),
      { type: "endMarkedContent" },
    ];
    const items = [
      ...marked("intro", "Resultados", 72, 760),
      ...marked("head-a", "Experimento", 72, 720),
      ...marked("head-b", "Resultado", 240, 720),
      ...marked("cell-a", "Conta bancária", 72, 690),
      ...marked("cell-b", "Nenhuma perda", 240, 690),
    ];
    const content = (id: string) => ({ type: "content", id });
    const cell = (role: "TH" | "TD", id: string) => ({
      role,
      children: [{ role: "P", children: [content(id)] }],
    });
    const structure = {
      role: "Root",
      children: [
        {
          role: "Document",
          children: [
            { role: "P", children: [content("intro")] },
            {
              role: "Table",
              children: [
                { role: "TR", children: [cell("TH", "head-a"), cell("TH", "head-b")] },
                { role: "TR", children: [cell("TD", "cell-a"), cell("TD", "cell-b")] },
              ],
            },
          ],
        },
      ],
    };

    const result = extractStructuredPdfTables(items, structure);
    expect(result.elements).toHaveLength(1);
    expect(result.elements[0]?.block).toMatchObject({
      type: "table",
      content: {
        headerRows: 1,
        rows: [
          {
            cells: [
              { content: [{ text: "Experimento", styles: { bold: true } }] },
              { content: [{ text: "Resultado", styles: { bold: true } }] },
            ],
          },
          {
            cells: [
              { content: [{ text: "Conta bancária" }] },
              { content: [{ text: "Nenhuma perda" }] },
            ],
          },
        ],
      },
    });
    expect(convertPdfTextLines(result.remainingItems)).toHaveLength(1);
  });
});
