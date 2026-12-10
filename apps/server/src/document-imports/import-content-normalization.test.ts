import { describe, expect, it } from "vitest";

import { cleanImportedText, normalizeInlineContent } from "./import-content-normalization.ts";

const text = (value: string, styles: Record<string, unknown> = {}) => ({
  type: "text",
  text: value,
  styles,
});
const link = (href: string, value: string) => ({ type: "link", href, content: [text(value)] });

describe("imported content normalization", () => {
  it("keeps the words of links the editor cannot open instead of failing the document", () => {
    expect(
      normalizeInlineContent([
        link("./outro.md", "relativo"),
        text(" e "),
        link("#secao", "âncora"),
        text(" e "),
        link("javascript:alert(1)", "script"),
      ]),
    ).toEqual([text("relativo e âncora e script")]);
  });

  it("joins a link that wrapped across lines back into one link", () => {
    expect(
      normalizeInlineContent([
        link("https://example.com/longo", "um link que"),
        text(" "),
        link("https://example.com/longo", "quebrou de linha"),
      ]),
    ).toEqual([
      {
        type: "link",
        href: "https://example.com/longo",
        content: [text("um link que quebrou de linha")],
      },
    ]);
  });

  it("links web addresses written as plain text, leaving the sentence's punctuation out", () => {
    expect(
      normalizeInlineContent([text("Veja (https://lazuli.app/a?b=1). E www.exemplo.com.br, ok")]),
    ).toEqual([
      text("Veja ("),
      link("https://lazuli.app/a?b=1", "https://lazuli.app/a?b=1"),
      text("). E "),
      link("https://www.exemplo.com.br", "www.exemplo.com.br"),
      text(", ok"),
    ]);
    expect(normalizeInlineContent([text("ver https://pt.wikipedia.org/wiki/Foo_(bar)_")])).toEqual([
      text("ver "),
      link("https://pt.wikipedia.org/wiki/Foo_(bar)_", "https://pt.wikipedia.org/wiki/Foo_(bar)_"),
    ]);
    // Inside code, an address is part of the code.
    expect(normalizeInlineContent([text("curl https://api.x.com", { code: true })])).toEqual([
      text("curl https://api.x.com", { code: true }),
    ]);
    expect(normalizeInlineContent([text("fetch('https://api.x.com')")], true)).toEqual([
      text("fetch('https://api.x.com')"),
    ]);
  });

  it("drops control characters and terminal color codes, and unifies line endings", () => {
    const escape = String.fromCharCode(27);
    const rightToLeftOverride = String.fromCharCode(0x202e);
    expect(
      cleanImportedText(
        `a\r\nb\rc\u0007d${escape}[31mvermelho${escape}[0m${rightToLeftOverride}aqui\tfim`,
      ),
    ).toBe("a\nb\ncdvermelhoaqui\tfim");
  });
});
