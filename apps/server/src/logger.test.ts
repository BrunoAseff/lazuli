import Fastify, { LogController } from "fastify";
import pino from "pino";
import { Writable } from "node:stream";
import { describe, expect, it } from "vitest";

import { logRequest, serializeError } from "./logger.ts";

describe("request log", () => {
  it("logs the route pattern and never the URL with its token", async () => {
    const lines: string[] = [];
    const sink = new Writable({
      write(chunk, _encoding, done) {
        lines.push(String(chunk));
        done();
      },
    });
    const app = Fastify({
      logController: new LogController({ disableRequestLogging: true }),
      loggerInstance: pino({}, sink),
    });
    app.addHook("onResponse", logRequest);
    app.get("/api/auth/*", async () => ({ ok: true }));

    await app.inject({ method: "GET", url: "/api/auth/reset-password/SECRET-TOKEN?callbackURL=x" });
    await app.inject({ method: "GET", url: "/api/auth/verify-email?token=SECRET-JWT" });
    await app.close();

    const log = lines.join("");
    expect(log).not.toContain("SECRET");
    expect(log).toContain('"route":"/api/auth/*"');
    expect(log).toContain('"statusCode":200');
  });
});

describe("error serializer", () => {
  it("drops a failed query's parameters and keeps its SQL", () => {
    const cause = new Error("duplicate key");
    const error = Object.assign(
      new Error('Failed query: select * from "user" where email = $1\nparams: ana@example.com'),
      { params: ["ana@example.com"], query: 'select * from "user" where email = $1', cause },
    );
    const wrapped = Object.assign(new Error("outer"), { cause: error });

    const text = JSON.stringify([serializeError(error), serializeError(wrapped)]);
    expect(text).not.toContain("ana@example.com");
    expect(text).toContain("where email = $1");
    expect(text).toContain("params: [redacted]");
  });

  it("drops parameters that span several lines from the stack", () => {
    const error = new Error(
      "Failed query: update document set content = $1\nparams: first line,\nsegredo do documento",
    );
    const serialized = serializeError(error) as { stack: string };
    expect(serialized.stack).not.toContain("segredo do documento");
    expect(serialized.stack).toContain("params: [redacted]");
    expect(serialized.stack).toMatch(/\n\s+at /);
  });
});
