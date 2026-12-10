import { describe, expect, it } from "vitest";

import { detectImportMime } from "./document-import-routes.ts";

const docx = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

describe("detectImportMime", () => {
  it("accepts a DOCX detected as DOCX (as Word saves it) or as a plain zip", () => {
    expect(detectImportMime(docx, docx, "Aula.docx")).toBe(docx);
    expect(detectImportMime("application/zip", docx, "aula.DOCX")).toBe(docx);
  });

  it("refuses a DOCX whose bytes or name say otherwise", () => {
    expect(detectImportMime("application/pdf", docx, "aula.docx")).toBeNull();
    expect(detectImportMime(docx, docx, "aula.zip")).toBeNull();
  });
});
