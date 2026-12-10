import { describe, expect, it } from "vitest";

import { isUniqueViolation } from "./app.ts";

describe("isUniqueViolation", () => {
  it("finds Postgres 23505 directly or behind a drizzle query error", () => {
    const pg = Object.assign(new Error("duplicate key"), { code: "23505" });
    expect(isUniqueViolation(pg)).toBe(true);
    expect(isUniqueViolation(new Error("Failed query", { cause: pg }))).toBe(true);
  });

  it("leaves every other failure alone", () => {
    expect(isUniqueViolation(Object.assign(new Error("fk"), { code: "23503" }))).toBe(false);
    expect(isUniqueViolation(new Error("boom"))).toBe(false);
    expect(isUniqueViolation(undefined)).toBe(false);
  });
});
