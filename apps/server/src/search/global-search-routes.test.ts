import { describe, it, expect } from "vitest";
import { buildSearchTerms } from "./global-search-routes.ts";

describe("global search terms", () => {
  it("normalizes accents and prevents user text from injecting tsquery operators", () => {
    expect(buildSearchTerms("Coordenação & memória: !' OR <script>")).toEqual([
      "coordenacao",
      "memoria",
      "or",
      "script",
    ]);
    expect(buildSearchTerms("---")).toEqual([]);
    expect(buildSearchTerms("中文 revisão")).toEqual(["中文", "revisao"]);
    // Letters that unaccent turns into punctuation stay plain words here; the SQL quotes them.
    expect(buildSearchTerms("ʼ ː ⑴")).toEqual(["ʼ", "ː", "⑴"]);
  });
});
